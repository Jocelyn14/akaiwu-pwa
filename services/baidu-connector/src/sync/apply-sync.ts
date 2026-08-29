import type {
  AssetGroup,
  PhotoAsset,
  SyncRun,
} from '@frame-index/baidu-contracts'
import type { ExistingPhoto } from './plan-sync.js'

export type ApplyPhoto = ExistingPhoto

export interface NewPhoto {
  userId: string
  rollId: string
  frameNumber: string
  originalFilename: string
  position: number
  createdAt: string
}

export interface AssetUpsert {
  userId: string
  rollId: string
  photoId: string
  file: AssetGroup['assets'][number]
  updatedAt: string
}

export interface ApplySyncTransaction {
  lockRun(runId: string, userId: string, rollId: string): Promise<SyncRun | null>
  beginApply(runId: string, userId: string, rollId: string): Promise<boolean>
  loadState(userId: string, rollId: string): Promise<{
    photos: ApplyPhoto[]
    assets: PhotoAsset[]
  }>
  insertPhoto(input: NewPhoto): Promise<ApplyPhoto>
  upsertAsset(input: AssetUpsert): Promise<void>
  markMissing(
    userId: string,
    rollId: string,
    providerFileIds: string[],
    missingAt: string,
  ): Promise<void>
  completeRun(runId: string, userId: string, completedAt: string): Promise<SyncRun>
  expireRun(runId: string, userId: string): Promise<void>
}

export interface ApplySyncRepository {
  transaction<T>(work: (transaction: ApplySyncTransaction) => Promise<T>): Promise<T>
  failRun(runId: string, userId: string, rollId: string): Promise<void>
}

export type SyncApplyErrorCode =
  | 'SYNC_RUN_NOT_FOUND'
  | 'SYNC_PLAN_EXPIRED'
  | 'SYNC_PLAN_NOT_APPLICABLE'

export class SyncApplyError extends Error {
  constructor(readonly code: SyncApplyErrorCode) {
    super(code)
    this.name = 'SyncApplyError'
  }
}

interface ApplySyncDependencies {
  repository: ApplySyncRepository
  rollId: string
  now(): Date
}

type TransactionResult =
  | { outcome: 'completed'; run: SyncRun }
  | { outcome: 'expired' }

function groupsInApplyOrder(run: SyncRun): AssetGroup[] {
  return [
    ...run.diff.added,
    ...run.diff.updated,
    ...run.diff.restored,
    ...run.diff.conflicts,
  ]
}

export async function applySync(
  runId: string,
  userId: string,
  dependencies: ApplySyncDependencies,
): Promise<SyncRun> {
  const appliedAt = dependencies.now().toISOString()
  let result: TransactionResult
  try {
    result = await dependencies.repository.transaction<TransactionResult>(async (transaction) => {
      const run = await transaction.lockRun(runId, userId, dependencies.rollId)
      if (!run || run.ownerId !== userId || run.rollId !== dependencies.rollId) {
        throw new SyncApplyError('SYNC_RUN_NOT_FOUND')
      }
      if (run.status !== 'planned') {
        throw new SyncApplyError('SYNC_PLAN_NOT_APPLICABLE')
      }
      if (new Date(run.expiresAt).getTime() <= new Date(appliedAt).getTime()) {
        await transaction.expireRun(runId, userId)
        return { outcome: 'expired' }
      }
      if (!await transaction.beginApply(runId, userId, run.rollId)) {
        throw new SyncApplyError('SYNC_PLAN_NOT_APPLICABLE')
      }

      const state = await transaction.loadState(userId, run.rollId)
      const photosById = new Map(state.photos.map((photo) => [photo.id, photo]))
      const photosByFrame = new Map(
        state.photos.map((photo) => [photo.frameNumber.normalize('NFC').toLowerCase(), photo]),
      )
      const assetsByProviderId = new Map(
        state.assets.map((asset) => [asset.providerFileId, asset]),
      )
      let nextPosition = Math.max(0, ...state.photos.map((photo) => photo.position)) + 1

      for (const group of groupsInApplyOrder(run)) {
        const firstExistingAsset = group.assets
          .map((file) => assetsByProviderId.get(file.id))
          .find((asset) => asset !== undefined)
        let targetPhoto = firstExistingAsset
          ? photosById.get(firstExistingAsset.photoId)
          : undefined
        if (!targetPhoto && !group.conflict) {
          targetPhoto = photosByFrame.get(group.displayName.normalize('NFC').toLowerCase())
        }
        if (!targetPhoto) {
          const firstFile = group.assets[0]
          if (!firstFile) continue
          targetPhoto = await transaction.insertPhoto({
            userId,
            rollId: run.rollId,
            frameNumber: group.displayName,
            originalFilename: group.conflict ? firstFile.path : firstFile.name,
            position: nextPosition++,
            createdAt: appliedAt,
          })
          photosById.set(targetPhoto.id, targetPhoto)
          if (!group.conflict) {
            photosByFrame.set(group.displayName.normalize('NFC').toLowerCase(), targetPhoto)
          }
        }

        for (const file of group.assets) {
          const existingAsset = assetsByProviderId.get(file.id)
          await transaction.upsertAsset({
            userId,
            rollId: run.rollId,
            photoId: existingAsset?.photoId ?? targetPhoto.id,
            file,
            updatedAt: appliedAt,
          })
        }
      }

      await transaction.markMissing(userId, run.rollId, run.diff.missingAssetIds, appliedAt)
      return {
        outcome: 'completed',
        run: await transaction.completeRun(runId, userId, appliedAt),
      }
    })
  } catch (error) {
    if (!(error instanceof SyncApplyError)) {
      try {
        await dependencies.repository.failRun(
          runId,
          userId,
          dependencies.rollId,
        )
      } catch {
        // Preserve the original apply failure; the route's error boundary keeps it private.
      }
    }
    throw error
  }

  if (result.outcome === 'expired') throw new SyncApplyError('SYNC_PLAN_EXPIRED')
  return result.run
}
