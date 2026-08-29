import type { ArchiveSnapshot, Photo, SearchFilters } from './types'

function normalize(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('zh-CN')
}

function contains(value: string, query: string | undefined): boolean {
  return !query || normalize(value).includes(normalize(query))
}

function inRange(value: string, from: string | undefined, to: string | undefined): boolean {
  return (!from || value >= from) && (!to || value <= to)
}

export function searchPhotos(snapshot: ArchiveSnapshot, filters: SearchFilters): Photo[] {
  const rolls = new Map(snapshot.rolls.map((roll) => [roll.id, roll]))
  const tags = new Map(snapshot.tags.map((tag) => [tag.id, tag]))
  const assetsByPhoto = new Map<string, string[]>()
  for (const asset of snapshot.photoAssets) {
    assetsByPhoto.set(asset.photoId, [
      ...(assetsByPhoto.get(asset.photoId) ?? []),
      asset.filename,
      asset.relativePath
    ])
  }
  const collection = filters.collectionId
    ? snapshot.collections.find((item) => item.id === filters.collectionId)
    : undefined
  const collectionPhotoIds = collection ? new Set(collection.photoIds) : null
  const queryTokens = normalize(filters.query ?? '').split(/\s+/).filter(Boolean)

  return snapshot.photos
    .filter((photo) => {
      const roll = rolls.get(photo.rollId)
      if (!roll || roll.importStatus !== 'ready' || roll.deletedAt || photo.deletedAt) return false
      if (filters.favorite !== undefined && photo.favorite !== filters.favorite) return false
      if (filters.filmStocks?.length && !filters.filmStocks.includes(roll.filmStock)) return false
      if (filters.formats?.length && !filters.formats.includes(roll.format)) return false
      if (!inRange(roll.shotFrom, filters.shotFrom, filters.shotTo)) return false
      if (!contains(roll.location, filters.location)) return false
      if (!contains(roll.camera, filters.camera)) return false
      if (!contains(roll.lens, filters.lens)) return false
      if (filters.developmentProcesses?.length && !filters.developmentProcesses.includes(roll.developmentProcess)) return false
      if (filters.scanMethods?.length && !filters.scanMethods.includes(roll.scanMethod)) return false
      if (filters.tagIds?.length && !filters.tagIds.every((tagId) => photo.tagIds.includes(tagId))) return false
      if (collectionPhotoIds && !collectionPhotoIds.has(photo.id)) return false

      const tagNames = photo.tagIds.map((tagId) => tags.get(tagId)?.name ?? '')
      const searchable = normalize([
        photo.frameNumber,
        photo.originalFilename,
        photo.caption,
        photo.notes,
        roll.code,
        roll.title,
        roll.filmStock,
        roll.location,
        roll.camera,
        roll.lens,
        roll.developmentProcess,
        roll.scanMethod,
        roll.lab,
        roll.notes,
        ...tagNames,
        ...(assetsByPhoto.get(photo.id) ?? [])
      ].join(' '))

      return queryTokens.every((token) => searchable.includes(token))
    })
    .sort((left, right) => {
      const leftRoll = rolls.get(left.rollId)
      const rightRoll = rolls.get(right.rollId)
      const dateOrder = (rightRoll?.shotFrom ?? '').localeCompare(leftRoll?.shotFrom ?? '')
      return dateOrder || left.position - right.position
    })
}
