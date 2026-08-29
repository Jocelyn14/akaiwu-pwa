export type Provider = 'baidu'
export type ConnectionStatus = 'connected' | 'needs_reauth' | 'disconnected'
export type SourceStatus = 'active' | 'missing' | 'unreadable'
export type AssetRole = 'preview' | 'master' | 'raw'
export type PreviewStatus = 'pending' | 'ready' | 'failed'

export interface RemoteFile {
  id: string
  name: string
  path: string
  mimeType: string
  sizeBytes: number
  modifiedAt: string
  revision: string
  webUrl: string | null
}

export interface AssetGroup {
  key: string
  displayName: string
  conflict: 'duplicate-extension' | null
  assets: Array<RemoteFile & { role: AssetRole }>
}

export interface SyncDiff {
  added: AssetGroup[]
  updated: AssetGroup[]
  restored: AssetGroup[]
  missingAssetIds: string[]
  conflicts: AssetGroup[]
}

export interface CloudConnection {
  id: string
  ownerId: string
  provider: Provider
  accountLabel: string
  status: ConnectionStatus
  grantedScopes: string[]
  lastSyncedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface RemoteFolder {
  id: string
  name: string
  path: string
  webUrl: string | null
}

export interface RollSource {
  rollId: string
  ownerId: string
  connectionId: string
  provider: Provider
  folderId: string
  folderPath: string
  folderWebUrl: string | null
  recursive: true
  syncStatus: 'idle' | 'planning' | 'applying' | 'error'
  lastSyncedAt: string | null
}

export interface PhotoAsset {
  id: string
  ownerId: string
  photoId: string
  connectionId: string
  providerFileId: string
  filename: string
  relativePath: string
  extension: string
  mimeType: string
  assetRole: AssetRole
  sizeBytes: number
  remoteModifiedAt: string
  remoteRevision: string
  webUrl: string | null
  sourceStatus: SourceStatus
  previewStatus: PreviewStatus
  previewError: string
  missingSince: string | null
}

export interface SyncRun {
  id: string
  ownerId: string
  rollId: string
  status: 'planned' | 'applying' | 'completed' | 'failed' | 'expired'
  diff: SyncDiff
  expiresAt: string
  createdAt: string
  completedAt: string | null
}

export { groupRemoteFiles } from './group-assets.js'
