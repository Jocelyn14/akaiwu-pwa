import type { AssetGroup, PhotoAsset, SyncRun } from '@frame-index/baidu-contracts'
import { describe, expect, it } from 'vitest'
import {
  applySync,
  SyncApplyError,
  type ApplyPhoto,
  type ApplySyncRepository,
  type ApplySyncTransaction,
  type NewPhoto,
} from './apply-sync.js'

const now = '2026-08-26T02:00:00.000Z'

function group(id: string, displayName: string): AssetGroup {
  return {
    key: displayName,
    displayName,
    conflict: null,
    assets: [{
      id,
      name: `${displayName}.jpg`,
      path: `/Film/${displayName}.jpg`,
      mimeType: 'image/jpeg',
      sizeBytes: 100,
      modifiedAt: '2026-08-26T01:00:00.000Z',
      revision: `${id}-v1`,
      webUrl: null,
      role: 'preview',
    }],
  }
}

function run(overrides: Partial<SyncRun> = {}): SyncRun {
  return {
    id: 'run-1',
    ownerId: 'alice',
    rollId: 'roll-1',
    status: 'planned',
    diff: {
      added: [group('jpeg-003', '003')],
      updated: [],
      restored: [],
      missingAssetIds: ['raw-002'],
      conflicts: [],
    },
    expiresAt: '2026-08-27T01:59:59.000Z',
    createdAt: '2026-08-26T01:00:00.000Z',
    completedAt: null,
    ...overrides,
  }
}

class MemoryApplyRepository implements ApplySyncRepository, ApplySyncTransaction {
  committed = false
  rolledBack = false
  lockedRun: SyncRun | null = run()
  photos: ApplyPhoto[] = [{
    id: 'photo-002', ownerId: 'alice', rollId: 'roll-1', frameNumber: '002',
    originalFilename: '002.jpg', previewPath: 'cached/002.jpg', favorite: true,
    caption: 'selected', notes: 'do not overwrite', position: 12,
    tagIds: ['tag-1'], deletedAt: null,
  }]
  assets: PhotoAsset[] = [{
    id: 'asset-raw-002', ownerId: 'alice', photoId: 'photo-002',
    connectionId: 'connection-alice', providerFileId: 'raw-002', filename: '002.dng',
    relativePath: '/Film/002.dng', extension: 'dng', mimeType: 'image/x-adobe-dng',
    assetRole: 'raw', sizeBytes: 2000, remoteModifiedAt: '2026-08-25T00:00:00.000Z',
    remoteRevision: 'raw-002-v1', webUrl: null, sourceStatus: 'active',
    previewStatus: 'ready', previewError: '', missingSince: null,
  }]
  collectionPhotoIds = ['photo-002']
  nextPhoto = 3
  failedRun: { runId: string; userId: string; rollId: string } | null = null
  latestRunId = 'run-1'
  events: string[] = []

  async transaction<T>(work: (transaction: ApplySyncTransaction) => Promise<T>): Promise<T> {
    const before = structuredClone({ photos: this.photos, assets: this.assets, run: this.lockedRun })
    try {
      const result = await work(this)
      this.committed = true
      return result
    } catch (error) {
      this.photos = before.photos
      this.assets = before.assets
      this.lockedRun = before.run
      this.rolledBack = true
      throw error
    }
  }

  async lockRun(runId: string): Promise<SyncRun | null> {
    return this.lockedRun?.id === runId ? structuredClone(this.lockedRun) : null
  }

  async beginApply(runId: string): Promise<boolean> {
    this.events.push('begin-apply')
    if (!this.lockedRun || runId !== this.latestRunId) return false
    this.lockedRun = { ...this.lockedRun, status: 'applying' }
    return true
  }

  async loadState(): Promise<{ photos: ApplyPhoto[]; assets: PhotoAsset[] }> {
    return { photos: structuredClone(this.photos), assets: structuredClone(this.assets) }
  }

  async insertPhoto(input: NewPhoto): Promise<ApplyPhoto> {
    this.events.push('insert-photo')
    const created: ApplyPhoto = {
      id: `photo-${this.nextPhoto++}`,
      ownerId: input.userId,
      rollId: input.rollId,
      frameNumber: input.frameNumber,
      originalFilename: input.originalFilename,
      previewPath: '',
      favorite: false,
      caption: '',
      notes: '',
      position: input.position,
      tagIds: [],
      deletedAt: null,
    }
    this.photos.push(created)
    return structuredClone(created)
  }

  async upsertAsset(input: Parameters<ApplySyncTransaction['upsertAsset']>[0]): Promise<void> {
    const current = this.assets.find((candidate) => candidate.providerFileId === input.file.id)
    if (current) {
      Object.assign(current, {
        filename: input.file.name,
        relativePath: input.file.path,
        mimeType: input.file.mimeType,
        sizeBytes: input.file.sizeBytes,
        remoteModifiedAt: input.file.modifiedAt,
        remoteRevision: input.file.revision,
        webUrl: input.file.webUrl,
        assetRole: input.file.role,
        sourceStatus: 'active',
        missingSince: null,
      })
      return
    }
    this.assets.push({
      id: `asset-${input.file.id}`,
      ownerId: input.userId,
      photoId: input.photoId,
      connectionId: 'connection-alice',
      providerFileId: input.file.id,
      filename: input.file.name,
      relativePath: input.file.path,
      extension: input.file.name.split('.').at(-1)!.toLowerCase(),
      mimeType: input.file.mimeType,
      assetRole: input.file.role,
      sizeBytes: input.file.sizeBytes,
      remoteModifiedAt: input.file.modifiedAt,
      remoteRevision: input.file.revision,
      webUrl: input.file.webUrl,
      sourceStatus: 'active',
      previewStatus: 'pending',
      previewError: '',
      missingSince: null,
    })
  }

  async markMissing(_userId: string, _rollId: string, providerFileIds: string[], at: string) {
    for (const asset of this.assets) {
      if (providerFileIds.includes(asset.providerFileId)) {
        asset.sourceStatus = 'missing'
        asset.missingSince ??= at
      }
    }
  }

  async completeRun(_runId: string, _userId: string, completedAt: string): Promise<SyncRun> {
    if (!this.lockedRun) throw new Error('missing run')
    this.lockedRun = { ...this.lockedRun, status: 'completed', completedAt }
    return structuredClone(this.lockedRun)
  }

  async expireRun(): Promise<void> {
    if (this.lockedRun) this.lockedRun = { ...this.lockedRun, status: 'expired' }
  }

  async failRun(runId: string, userId: string, rollId: string): Promise<void> {
    this.failedRun = { runId, userId, rollId }
    if (
      this.lockedRun?.id === runId &&
      this.lockedRun.ownerId === userId &&
      this.lockedRun.rollId === rollId &&
      this.lockedRun.status === 'planned'
    ) {
      this.lockedRun = { ...this.lockedRun, status: 'failed' }
    }
  }
}

describe('applySync', () => {
  it('locks and transactionally applies only a stored plan while preserving archive fields', async () => {
    const repository = new MemoryApplyRepository()
    const before = structuredClone(repository.photos[0])

    const completed = await applySync('run-1', 'alice', {
      repository,
      rollId: 'roll-1',
      now: () => new Date(now),
    })

    expect(completed.status).toBe('completed')
    expect(repository.committed).toBe(true)
    expect(repository.photos[0]).toEqual(before)
    expect(repository.collectionPhotoIds).toEqual(['photo-002'])
    expect(repository.photos[1]).toMatchObject({
      frameNumber: '003', position: 13, favorite: false, caption: '', notes: '', tagIds: [],
    })
    expect(repository.assets.find((asset) => asset.providerFileId === 'raw-002')).toMatchObject({
      sourceStatus: 'missing', missingSince: now,
    })
    expect(repository.photos.find((candidate) => candidate.id === 'photo-002')).toBeDefined()
    expect(repository.events.slice(0, 2)).toEqual(['begin-apply', 'insert-photo'])
  })

  it('rejects an older stored plan after a newer plan exists for the same roll', async () => {
    const repository = new MemoryApplyRepository()
    repository.latestRunId = 'run-2'

    await expect(applySync('run-1', 'alice', {
      repository, rollId: 'roll-1', now: () => new Date(now),
    })).rejects.toMatchObject({ code: 'SYNC_PLAN_NOT_APPLICABLE' })

    expect(repository.photos).toHaveLength(1)
    expect(repository.assets[0]?.sourceStatus).toBe('active')
  })

  it.each([
    { name: 'another user', userId: 'mallory', rollId: 'roll-1', error: 'SYNC_RUN_NOT_FOUND' },
    { name: 'another roll', userId: 'alice', rollId: 'roll-2', error: 'SYNC_RUN_NOT_FOUND' },
  ])('rejects a stored plan owned by $name before mutation', async ({ userId, rollId, error }) => {
    const repository = new MemoryApplyRepository()

    await expect(applySync('run-1', userId, {
      repository, rollId, now: () => new Date(now),
    })).rejects.toMatchObject({ code: error })

    expect(repository.photos).toHaveLength(1)
    expect(repository.assets[0]?.sourceStatus).toBe('active')
  })

  it('rejects and expires a plan at the 24-hour boundary', async () => {
    const repository = new MemoryApplyRepository()
    repository.lockedRun = run({ expiresAt: now })

    await expect(applySync('run-1', 'alice', {
      repository, rollId: 'roll-1', now: () => new Date(now),
    })).rejects.toBeInstanceOf(SyncApplyError)

    expect(repository.lockedRun?.status).toBe('expired')
    expect(repository.photos).toHaveLength(1)
  })

  it('rolls back metadata and marks the retained plan failed outside the transaction', async () => {
    const repository = new MemoryApplyRepository()
    const originalUpsert = repository.upsertAsset.bind(repository)
    repository.upsertAsset = async (input) => {
      await originalUpsert(input)
      throw new Error('database write failed')
    }

    await expect(applySync('run-1', 'alice', {
      repository, rollId: 'roll-1', now: () => new Date(now),
    })).rejects.toThrow('database write failed')

    expect(repository.rolledBack).toBe(true)
    expect(repository.photos).toHaveLength(1)
    expect(repository.assets).toHaveLength(1)
    expect(repository.assets[0]?.sourceStatus).toBe('active')
    expect(repository.lockedRun?.status).toBe('failed')
    expect(repository.failedRun).toEqual({
      runId: 'run-1', userId: 'alice', rollId: 'roll-1',
    })
  })
})
