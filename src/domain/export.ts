import type { ArchiveSnapshot } from './types'

const assetRoleOrder = { preview: 0, master: 1, raw: 2 } as const
const sourceLabels = { baidu: '百度网盘' } as const
const sourceOrder = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

function compareStableText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function csvCell(value: string | number): string {
  const text = String(value)
  if (!/[",\r\n，“”]/.test(text)) return text
  return `"${text.replaceAll('"', '""')}"`
}

export function exportCollectionCsv(snapshot: ArchiveSnapshot, collectionId: string): string {
  const collection = snapshot.collections.find((item) => item.id === collectionId)
  if (!collection) throw new Error('未找到收藏夹。')

  const photos = new Map(snapshot.photos.map((photo) => [photo.id, photo]))
  const rolls = new Map(snapshot.rolls.map((roll) => [roll.id, roll]))
  const connections = new Map(snapshot.cloudConnections.map((connection) => [connection.id, connection]))
  const sources = new Map(snapshot.rollSources.map((source) => [source.rollId, source]))
  const assetsByPhoto = new Map<string, typeof snapshot.photoAssets>()
  for (const asset of snapshot.photoAssets) {
    if (asset.sourceStatus !== 'active') continue
    assetsByPhoto.set(asset.photoId, [...(assetsByPhoto.get(asset.photoId) ?? []), asset])
  }
  const rows = collection.photoIds.flatMap((photoId, index) => {
    const photo = photos.get(photoId)
    const roll = photo ? rolls.get(photo.rollId) : undefined
    if (!photo || !roll || photo.deletedAt || roll.deletedAt) return []
    const primaryAsset = [...(assetsByPhoto.get(photo.id) ?? [])].sort((left, right) =>
      assetRoleOrder[left.assetRole] - assetRoleOrder[right.assetRole]
      || sourceOrder.compare(left.relativePath.normalize('NFC'), right.relativePath.normalize('NFC'))
      || sourceOrder.compare(left.providerFileId, right.providerFileId)
      || compareStableText(left.connectionId, right.connectionId)
      || compareStableText(left.id, right.id)
    )[0]
    const provider = primaryAsset
      ? connections.get(primaryAsset.connectionId)?.provider ?? sources.get(roll.id)?.provider
      : sources.get(roll.id)?.provider
    return [[
      index + 1,
      photo.frameNumber,
      photo.originalFilename,
      roll.code,
      roll.title,
      roll.filmStock,
      photo.caption,
      provider ? sourceLabels[provider] : '本地',
      primaryAsset?.webUrl?.trim() || primaryAsset?.relativePath || ''
    ].map(csvCell).join(',')]
  })

  return `\uFEFF顺序,帧号,文件名,胶卷编号,卷名,胶片,说明,来源,网盘位置\r\n${rows.join('\r\n')}`
}

function portableSyncAsset(asset: ArchiveSnapshot['syncRuns'][number]['diff']['added'][number]['assets'][number]) {
  return {
    id: asset.id,
    name: asset.name,
    path: asset.path,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    modifiedAt: asset.modifiedAt,
    revision: asset.revision,
    webUrl: asset.webUrl,
    role: asset.role
  }
}

function portableSyncGroups(groups: ArchiveSnapshot['syncRuns'][number]['diff']['added']) {
  return groups.map((group) => ({
    key: group.key,
    displayName: group.displayName,
    conflict: group.conflict,
    assets: group.assets.map(portableSyncAsset)
  }))
}

function portableArchive(snapshot: ArchiveSnapshot) {
  return {
    rolls: snapshot.rolls.map((roll) => ({
      id: roll.id,
      ownerId: roll.ownerId,
      code: roll.code,
      title: roll.title,
      filmStock: roll.filmStock,
      format: roll.format,
      iso: roll.iso,
      shotFrom: roll.shotFrom,
      shotTo: roll.shotTo,
      location: roll.location,
      camera: roll.camera,
      lens: roll.lens,
      developmentDate: roll.developmentDate,
      developmentProcess: roll.developmentProcess,
      scanDate: roll.scanDate,
      scanMethod: roll.scanMethod,
      lab: roll.lab,
      sourceLocation: roll.sourceLocation,
      notes: roll.notes,
      importStatus: roll.importStatus,
      createdAt: roll.createdAt,
      updatedAt: roll.updatedAt,
      deletedAt: roll.deletedAt
    })),
    photos: snapshot.photos.map((photo) => ({
      id: photo.id,
      ownerId: photo.ownerId,
      rollId: photo.rollId,
      frameNumber: photo.frameNumber,
      originalFilename: photo.originalFilename,
      favorite: photo.favorite,
      caption: photo.caption,
      notes: photo.notes,
      position: photo.position,
      tagIds: [...photo.tagIds],
      createdAt: photo.createdAt,
      updatedAt: photo.updatedAt,
      deletedAt: photo.deletedAt
    })),
    tags: snapshot.tags.map((tag) => ({
      id: tag.id,
      ownerId: tag.ownerId,
      name: tag.name,
      color: tag.color
    })),
    collections: snapshot.collections.map((collection) => ({
      id: collection.id,
      ownerId: collection.ownerId,
      name: collection.name,
      notes: collection.notes,
      photoIds: [...collection.photoIds],
      createdAt: collection.createdAt,
      updatedAt: collection.updatedAt
    })),
    cloudConnections: snapshot.cloudConnections.map((connection) => ({
      id: connection.id,
      ownerId: connection.ownerId,
      provider: connection.provider,
      accountLabel: connection.accountLabel,
      status: connection.status,
      grantedScopes: [...connection.grantedScopes],
      lastSyncedAt: connection.lastSyncedAt,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt
    })),
    rollSources: snapshot.rollSources.map((source) => ({
      rollId: source.rollId,
      ownerId: source.ownerId,
      connectionId: source.connectionId,
      provider: source.provider,
      folderId: source.folderId,
      folderPath: source.folderPath,
      folderWebUrl: source.folderWebUrl,
      recursive: source.recursive,
      syncStatus: source.syncStatus,
      lastSyncedAt: source.lastSyncedAt
    })),
    photoAssets: snapshot.photoAssets.map((asset) => ({
      id: asset.id,
      ownerId: asset.ownerId,
      photoId: asset.photoId,
      connectionId: asset.connectionId,
      providerFileId: asset.providerFileId,
      filename: asset.filename,
      relativePath: asset.relativePath,
      extension: asset.extension,
      mimeType: asset.mimeType,
      assetRole: asset.assetRole,
      sizeBytes: asset.sizeBytes,
      remoteModifiedAt: asset.remoteModifiedAt,
      remoteRevision: asset.remoteRevision,
      webUrl: asset.webUrl,
      sourceStatus: asset.sourceStatus,
      previewStatus: asset.previewStatus,
      previewError: asset.previewError,
      missingSince: asset.missingSince
    })),
    syncRuns: snapshot.syncRuns.map((run) => ({
      id: run.id,
      ownerId: run.ownerId,
      rollId: run.rollId,
      status: run.status,
      diff: {
        added: portableSyncGroups(run.diff.added),
        updated: portableSyncGroups(run.diff.updated),
        restored: portableSyncGroups(run.diff.restored),
        missingAssetIds: [...run.diff.missingAssetIds],
        conflicts: portableSyncGroups(run.diff.conflicts)
      },
      expiresAt: run.expiresAt,
      createdAt: run.createdAt,
      completedAt: run.completedAt
    }))
  }
}

export function exportArchiveJson(snapshot: ArchiveSnapshot, exportedAt: string): string {
  return JSON.stringify({
    format: 'frame-index',
    version: 1,
    exportedAt,
    archive: portableArchive(snapshot)
  }, null, 2)
}
