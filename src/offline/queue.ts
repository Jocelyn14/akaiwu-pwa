import type { Collection, Photo, QueuedMutation, Tag } from '../domain/types'

function mutationKey(mutation: QueuedMutation): string {
  if (mutation.type === 'favorite.set') return `favorite:${mutation.entityId}`
  if (mutation.type === 'photo.details.set') return `details:${mutation.entityId}`
  if (mutation.type === 'tag.upsert') return `tag-definition:${mutation.entityId}`
  if (mutation.type === 'collection.upsert') return `collection:${mutation.entityId}`
  return `tag:${mutation.entityId}:${mutation.tagId}`
}

export function compactQueuedMutations(mutations: readonly QueuedMutation[]): QueuedMutation[] {
  const finalIntent = new Map<string, QueuedMutation>()

  for (const mutation of [...mutations].sort((left, right) => left.createdAt - right.createdAt)) {
    finalIntent.set(mutationKey(mutation), mutation)
  }

  const ordered = [...finalIntent.values()].sort((left, right) => left.createdAt - right.createdAt)
  return [
    ...ordered.filter((mutation) => mutation.type === 'tag.upsert'),
    ...ordered.filter((mutation) => mutation.type === 'collection.upsert'),
    ...ordered.filter((mutation) => mutation.type !== 'tag.upsert' && mutation.type !== 'collection.upsert')
  ]
}

export function applyQueuedMutationOverlay(
  photos: readonly Photo[],
  mutations: readonly QueuedMutation[]
): Photo[] {
  const overlays = new Map<string, Photo>(photos.map((photo) => [photo.id, photo]))

  for (const mutation of compactQueuedMutations(mutations)) {
    if (mutation.type === 'tag.upsert' || mutation.type === 'collection.upsert') continue
    const photo = overlays.get(mutation.entityId)
    if (!photo || photo.ownerId !== mutation.ownerId) continue
    if (mutation.type === 'favorite.set') {
      overlays.set(photo.id, {
        ...photo,
        favorite: mutation.value,
        updatedAt: new Date(mutation.createdAt).toISOString()
      })
      continue
    }
    if (mutation.type === 'photo.details.set') {
      overlays.set(photo.id, {
        ...photo,
        caption: mutation.caption,
        notes: mutation.notes,
        updatedAt: new Date(mutation.createdAt).toISOString()
      })
      continue
    }
    const tagIds = mutation.type === 'tag.add'
      ? [...new Set([...photo.tagIds, mutation.tagId])]
      : photo.tagIds.filter((tagId) => tagId !== mutation.tagId)
    overlays.set(photo.id, {
      ...photo,
      tagIds,
      updatedAt: new Date(mutation.createdAt).toISOString()
    })
  }

  return photos.map((photo) => overlays.get(photo.id) ?? photo)
}

export function applyQueuedTagOverlay(
  tags: readonly Tag[],
  mutations: readonly QueuedMutation[],
  ownerId: string
): Tag[] {
  const overlays = new Map(tags.map((tag) => [tag.id, tag]))
  for (const mutation of compactQueuedMutations(mutations)) {
    if (mutation.type !== 'tag.upsert' || mutation.ownerId !== ownerId) continue
    overlays.set(mutation.entityId, {
      id: mutation.entityId,
      ownerId,
      name: mutation.name,
      color: mutation.color
    })
  }
  return [...overlays.values()]
}

export function applyQueuedCollectionOverlay(
  collections: readonly Collection[],
  mutations: readonly QueuedMutation[],
  ownerId: string
): Collection[] {
  const overlays = new Map(collections.map((collection) => [collection.id, collection]))
  for (const mutation of compactQueuedMutations(mutations)) {
    if (mutation.type !== 'collection.upsert' || mutation.ownerId !== ownerId) continue
    const existing = overlays.get(mutation.entityId)
    overlays.set(mutation.entityId, {
      id: mutation.entityId,
      ownerId,
      name: mutation.name,
      notes: mutation.notes,
      photoIds: [...mutation.photoIds],
      createdAt: existing?.createdAt ?? mutation.collectionCreatedAt,
      updatedAt: mutation.updatedAt
    })
  }
  return [...overlays.values()]
}
