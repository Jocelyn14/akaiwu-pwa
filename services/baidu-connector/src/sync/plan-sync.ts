import {
  groupRemoteFiles,
  type AssetGroup,
  type PhotoAsset,
  type RemoteFile,
  type SyncDiff,
} from '@frame-index/baidu-contracts'
import type { BaiduProvider } from '../baidu/provider.js'

export interface ExistingPhoto {
  id: string
  ownerId: string
  rollId: string
  frameNumber: string
  originalFilename: string
  previewPath: string
  favorite: boolean
  caption: string
  notes: string
  position: number
  tagIds: string[]
  deletedAt: string | null
}

export interface ExistingSyncState {
  photos: ExistingPhoto[]
  assets: PhotoAsset[]
}

export interface RecursiveListInput {
  provider: BaiduProvider
  accessToken: string
  folderPath: string
  limits?: SyncSafetyLimits
}

export interface SyncSafetyLimits {
  maxFolders: number
  maxFiles: number
  maxPages: number
  maxMetadataBytes: number
  maxDiffItems: number
}

export const DEFAULT_SYNC_SAFETY_LIMITS: SyncSafetyLimits = Object.freeze({
  maxFolders: 10_000,
  maxFiles: 100_000,
  maxPages: 20_000,
  maxMetadataBytes: 64 * 1024 * 1024,
  maxDiffItems: 100_000,
})

export class SyncSafetyLimitError extends Error {
  readonly code = 'SYNC_LIMIT_EXCEEDED'

  constructor(readonly limit: keyof SyncSafetyLimits) {
    super('Remote sync exceeded a safety limit')
    this.name = 'SyncSafetyLimitError'
  }
}

const supportedExtensions = new Set([
  'jpg', 'jpeg', 'png', 'bmp', 'gif', 'tif', 'tiff', 'arw', 'dng', 'nef', 'cr2', 'cr3',
])

function isSupportedImage(file: RemoteFile): boolean {
  const extension = file.name.normalize('NFC').split('.').at(-1)?.toLowerCase() ?? ''
  return supportedExtensions.has(extension)
}

const sameInstant = (left: string, right: string) =>
  new Date(left).getTime() === new Date(right).getTime()

function assetChanged(asset: PhotoAsset, remote: AssetGroup['assets'][number]): boolean {
  return (
    asset.filename !== remote.name ||
    asset.relativePath !== remote.path ||
    asset.mimeType !== remote.mimeType ||
    asset.assetRole !== remote.role ||
    asset.sizeBytes !== remote.sizeBytes ||
    !sameInstant(asset.remoteModifiedAt, remote.modifiedAt) ||
    asset.remoteRevision !== remote.revision ||
    asset.webUrl !== remote.webUrl
  )
}

function normalizedFrameNumber(value: string): string {
  return value.normalize('NFC').toLowerCase()
}

export function planSync(input: {
  existing: ExistingSyncState
  remote: RemoteFile[]
  now: string
  limits?: SyncSafetyLimits
}): SyncDiff {
  // Validate once so callers cannot persist a plan with an unusable timestamp.
  if (!Number.isFinite(new Date(input.now).getTime())) throw new Error('Sync time is invalid')

  const assetsByProviderId = new Map(
    input.existing.assets.map((asset) => [asset.providerFileId, asset]),
  )
  const existingFrames = new Set(
    input.existing.photos.map((photo) => normalizedFrameNumber(photo.frameNumber)),
  )
  const remoteProviderIds = new Set(input.remote.map((file) => file.id))
  const limits = input.limits ?? DEFAULT_SYNC_SAFETY_LIMITS
  const diff: SyncDiff = {
    added: [],
    updated: [],
    restored: [],
    missingAssetIds: [],
    conflicts: [],
  }
  const ensureDiffCapacity = () => {
    const count = diff.added.length + diff.updated.length + diff.restored.length +
      diff.missingAssetIds.length + diff.conflicts.length
    if (count > limits.maxDiffItems) throw new SyncSafetyLimitError('maxDiffItems')
  }
  for (const asset of input.existing.assets) {
    if (asset.sourceStatus !== 'missing' && !remoteProviderIds.has(asset.providerFileId)) {
      diff.missingAssetIds.push(asset.providerFileId)
      ensureDiffCapacity()
    }
  }
  diff.missingAssetIds.sort()

  for (const group of groupRemoteFiles(input.remote)) {
    if (group.conflict) {
      diff.conflicts.push(group)
      ensureDiffCapacity()
      continue
    }

    const matched = group.assets
      .map((remote) => assetsByProviderId.get(remote.id))
      .filter((asset): asset is PhotoAsset => asset !== undefined)
    if (matched.some((asset) => asset.sourceStatus === 'missing')) {
      diff.restored.push(group)
      ensureDiffCapacity()
      continue
    }
    if (
      matched.length > 0 &&
      (matched.length !== group.assets.length ||
        group.assets.some((remote) => {
          const asset = assetsByProviderId.get(remote.id)
          return asset ? assetChanged(asset, remote) : true
        }))
    ) {
      diff.updated.push(group)
      ensureDiffCapacity()
      continue
    }
    if (matched.length > 0) continue

    if (existingFrames.has(normalizedFrameNumber(group.displayName))) {
      diff.updated.push(group)
    } else {
      diff.added.push(group)
    }
    ensureDiffCapacity()
  }

  return diff
}

export async function listRemoteFilesRecursively(input: RecursiveListInput): Promise<RemoteFile[]> {
  const limits = input.limits ?? DEFAULT_SYNC_SAFETY_LIMITS
  const files: RemoteFile[] = []
  const pendingFolders = [input.folderPath]
  const visitedFolders = new Set<string>()
  const discoveredFolders = new Set([input.folderPath])
  let fileCount = 0
  let pageCount = 0
  let metadataBytes = Buffer.byteLength(input.folderPath, 'utf8')

  const addMetadata = (values: Array<string | number | null>) => {
    metadataBytes += values.reduce<number>(
      (total, value) => total + Buffer.byteLength(String(value ?? ''), 'utf8'),
      0,
    )
    if (metadataBytes > limits.maxMetadataBytes) {
      throw new SyncSafetyLimitError('maxMetadataBytes')
    }
  }

  while (pendingFolders.length > 0) {
    const folderPath = pendingFolders.shift()!
    if (visitedFolders.has(folderPath)) continue
    visitedFolders.add(folderPath)

    let cursor: string | null = null
    const visitedCursors = new Set<string>()
    do {
      pageCount += 1
      if (pageCount > limits.maxPages) throw new SyncSafetyLimitError('maxPages')
      const cursorKey = cursor ?? '<first>'
      if (visitedCursors.has(cursorKey)) throw new Error('Remote file pagination did not progress')
      visitedCursors.add(cursorKey)

      const page = await input.provider.files(input.accessToken, folderPath, cursor)
      if (
        !Array.isArray(page.items) ||
        !Array.isArray(page.folders) ||
        !(page.nextCursor === null ||
          (typeof page.nextCursor === 'string' && page.nextCursor.length > 0))
      ) {
        throw new Error('Remote file page is incomplete')
      }
      fileCount += page.items.length
      if (fileCount > limits.maxFiles) throw new SyncSafetyLimitError('maxFiles')
      for (const file of page.items) {
        addMetadata([
          file.id, file.name, file.path, file.mimeType, file.sizeBytes,
          file.modifiedAt, file.revision, file.webUrl,
        ])
      }
      files.push(...page.items.filter(isSupportedImage))
      for (const folder of page.folders) {
        addMetadata([folder.id, folder.name, folder.path, folder.webUrl])
        if (!discoveredFolders.has(folder.path)) {
          discoveredFolders.add(folder.path)
          if (discoveredFolders.size > limits.maxFolders) {
            throw new SyncSafetyLimitError('maxFolders')
          }
          pendingFolders.push(folder.path)
        }
      }
      if (page.nextCursor !== null && page.nextCursor === cursor) {
        throw new Error('Remote file pagination did not progress')
      }
      cursor = page.nextCursor
    } while (cursor !== null)
  }

  return files
}
