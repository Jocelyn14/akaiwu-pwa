import Dexie, { type EntityTable } from 'dexie'
import type {
  ArchiveSnapshot,
  CloudConnection,
  Collection,
  Photo,
  PhotoAsset,
  QueuedMutation,
  Roll,
  RollSource,
  SyncRun,
  Tag
} from '../domain/types'
import {
  applyQueuedCollectionOverlay,
  applyQueuedMutationOverlay,
  applyQueuedTagOverlay,
  compactQueuedMutations
} from '../offline/queue'

export function hasResumablePreviewBytes(previewUrl: string): boolean {
  const match = previewUrl.match(/^data:image\/[a-z0-9.+-]+;base64,(.+)$/i)
  if (!match?.[1]) return false
  try {
    return atob(match[1]).length > 0
  } catch {
    return false
  }
}

class FrameIndexDexie extends Dexie {
  rolls!: EntityTable<Roll, 'id'>
  photos!: EntityTable<Photo, 'id'>
  tags!: EntityTable<Tag, 'id'>
  collections!: EntityTable<Collection, 'id'>
  cloudConnections!: EntityTable<CloudConnection, 'id'>
  rollSources!: EntityTable<RollSource, 'rollId'>
  photoAssets!: EntityTable<PhotoAsset, 'id'>
  syncRuns!: EntityTable<SyncRun, 'id'>
  mutations!: EntityTable<QueuedMutation, 'id'>

  constructor(name: string) {
    super(name)
    this.version(1).stores({
      rolls: 'id, ownerId, importStatus, deletedAt, updatedAt',
      photos: 'id, ownerId, rollId, favorite, deletedAt, updatedAt, *tagIds',
      tags: 'id, ownerId, &[ownerId+name]',
      collections: 'id, ownerId, updatedAt',
      mutations: 'id, ownerId, entityId, createdAt'
    })
    this.version(2).stores({
      rolls: 'id, ownerId, importStatus, deletedAt, updatedAt',
      photos: 'id, ownerId, rollId, favorite, deletedAt, updatedAt, *tagIds',
      tags: 'id, ownerId, &[ownerId+name]',
      collections: 'id, ownerId, updatedAt',
      cloudConnections: 'id, ownerId, provider, status, updatedAt',
      rollSources: 'rollId, ownerId, connectionId, syncStatus, lastSyncedAt',
      photoAssets: 'id, ownerId, photoId, connectionId, providerFileId, sourceStatus, previewStatus',
      syncRuns: 'id, ownerId, rollId, status, expiresAt, createdAt',
      mutations: 'id, ownerId, entityId, createdAt'
    })
  }
}

export interface DraftPhotoImportSession {
  append(photo: Photo): Promise<void>
  close(): void
}

export interface QueuedMutationBatch {
  mutations: QueuedMutation[]
  rawMutationIds: string[]
}

export class ArchiveDatabase {
  private readonly database: FrameIndexDexie
  private readonly verifiedCloudDraftPreviews = new Set<string>()

  constructor(name = 'frame-index', private readonly ownerId = 'local-user') {
    this.database = new FrameIndexDexie(name)
  }

  beginCloudHydration(): void {
    this.verifiedCloudDraftPreviews.clear()
  }

  draftPreviewDisposition(photo: Photo): 'upload' | 'uploaded' | 'invalid' {
    if (hasResumablePreviewBytes(photo.previewUrl)) return 'upload'
    if (
      /^https?:\/\//i.test(photo.previewUrl)
      && this.verifiedCloudDraftPreviews.has(this.previewVerificationKey(photo))
    ) return 'uploaded'
    return 'invalid'
  }

  private previewVerificationKey(photo: Pick<Photo, 'ownerId' | 'rollId' | 'id'>): string {
    return `${photo.ownerId}\0${photo.rollId}\0${photo.id}`
  }

  async getSnapshot(): Promise<ArchiveSnapshot> {
    const [
      rolls,
      photos,
      tags,
      collections,
      cloudConnections,
      rollSources,
      photoAssets,
      syncRuns
    ] = await Promise.all([
      this.database.rolls.where('ownerId').equals(this.ownerId).toArray(),
      this.database.photos.where('ownerId').equals(this.ownerId).toArray(),
      this.database.tags.where('ownerId').equals(this.ownerId).toArray(),
      this.database.collections.where('ownerId').equals(this.ownerId).toArray(),
      this.database.cloudConnections.where('ownerId').equals(this.ownerId).toArray(),
      this.database.rollSources.where('ownerId').equals(this.ownerId).toArray(),
      this.database.photoAssets.where('ownerId').equals(this.ownerId).toArray(),
      this.database.syncRuns.where('ownerId').equals(this.ownerId).toArray()
    ])

    return {
      rolls,
      photos,
      tags,
      collections,
      cloudConnections,
      rollSources,
      photoAssets,
      syncRuns
    }
  }

  async saveRoll(roll: Roll, photos: readonly Photo[]): Promise<void> {
    await this.database.transaction('rw', this.database.rolls, this.database.photos, async () => {
      await this.database.rolls.put(roll)
      await this.database.photos.bulkPut([...photos])
    })
  }

  async appendDraftPhoto(roll: Roll, photo: Photo): Promise<void> {
    if (
      roll.ownerId !== this.ownerId ||
      roll.importStatus !== 'draft' ||
      photo.ownerId !== roll.ownerId ||
      photo.rollId !== roll.id
    ) {
      throw new Error('照片与草稿胶卷不匹配。')
    }
    await this.database.transaction('rw', this.database.rolls, this.database.photos, async () => {
      const storedRoll = await this.database.rolls.get(roll.id)
      if (!storedRoll || storedRoll.ownerId !== this.ownerId || storedRoll.importStatus !== 'draft') {
        throw new Error('未找到可追加照片的草稿胶卷。')
      }
      await this.database.photos.add(photo)
    })
  }

  async createDraftPhotoImportSession(roll: Roll): Promise<DraftPhotoImportSession> {
    if (roll.ownerId !== this.ownerId || roll.importStatus !== 'draft') {
      throw new Error('未找到可追加照片的草稿胶卷。')
    }
    const storedRoll = await this.database.rolls.get(roll.id)
    if (!storedRoll || storedRoll.ownerId !== this.ownerId || storedRoll.importStatus !== 'draft') {
      throw new Error('未找到可追加照片的草稿胶卷。')
    }

    let closed = false
    return {
      append: async (photo) => {
        if (closed) throw new Error('草稿导入已结束。')
        if (photo.ownerId !== roll.ownerId || photo.rollId !== roll.id) {
          throw new Error('照片与草稿胶卷不匹配。')
        }
        await this.database.transaction('rw', this.database.photos, async () => {
          await this.database.photos.add(photo)
        })
      },
      close: () => {
        closed = true
      }
    }
  }

  async replaceSnapshot(snapshot: ArchiveSnapshot): Promise<void> {
    this.beginCloudHydration()
    const remoteRolls = snapshot.rolls.filter((item) => item.ownerId === this.ownerId)
    const remoteDraftIds = new Set(remoteRolls.filter((roll) => roll.importStatus === 'draft').map((roll) => roll.id))
    const remotePhotos = snapshot.photos.filter((item) => item.ownerId === this.ownerId)
    const remoteTags = snapshot.tags.filter((item) => item.ownerId === this.ownerId)
    const remoteCollections = snapshot.collections.filter((item) => item.ownerId === this.ownerId)
    const cloudConnections = snapshot.cloudConnections.filter((item) => item.ownerId === this.ownerId)
    const rollSources = snapshot.rollSources.filter((item) => item.ownerId === this.ownerId)
    const photoAssets = snapshot.photoAssets.filter((item) => item.ownerId === this.ownerId)
    const syncRuns = snapshot.syncRuns.filter((item) => item.ownerId === this.ownerId)
    const verifiedAfterHydration = new Set<string>()

    await this.database.transaction(
      'rw',
      [
        this.database.rolls,
        this.database.photos,
        this.database.tags,
        this.database.collections,
        this.database.cloudConnections,
        this.database.rollSources,
        this.database.photoAssets,
        this.database.syncRuns,
        this.database.mutations
      ],
      async () => {
        const [localRolls, localPhotos, rawMutations] = await Promise.all([
          this.database.rolls.where('ownerId').equals(this.ownerId).toArray(),
          this.database.photos.where('ownerId').equals(this.ownerId).toArray(),
          this.database.mutations.where('ownerId').equals(this.ownerId).toArray()
        ])
        const remoteRollById = new Map(remoteRolls.map((roll) => [roll.id, roll]))
        const preservedDrafts = localRolls.filter((roll) => {
          const remote = remoteRollById.get(roll.id)
          return roll.importStatus === 'draft' && !roll.deletedAt && (!remote || remote.importStatus === 'draft')
        })
        const rollById = new Map(remoteRolls.map((roll) => [roll.id, roll]))
        for (const draft of preservedDrafts) rollById.set(draft.id, draft)
        const rolls = [...rollById.values()].sort((left, right) => left.id.localeCompare(right.id))

        const preservedDraftIds = new Set(preservedDrafts.map((roll) => roll.id))
        const photoById = new Map(remotePhotos.map((photo) => [photo.id, photo]))
        for (const localPhoto of localPhotos) {
          if (
            preservedDraftIds.has(localPhoto.rollId)
            && !localPhoto.deletedAt
            && (!photoById.has(localPhoto.id) || hasResumablePreviewBytes(localPhoto.previewUrl))
          ) {
            photoById.set(localPhoto.id, localPhoto)
          }
        }
        const mergedPhotos = [...photoById.values()].sort((left, right) =>
          left.rollId.localeCompare(right.rollId)
          || left.position - right.position
          || left.id.localeCompare(right.id)
        )
        const remotePhotoById = new Map(remotePhotos.map((photo) => [photo.id, photo]))
        for (const photo of mergedPhotos) {
          const remotePhoto = remotePhotoById.get(photo.id)
          if (
            remotePhoto
            && remoteDraftIds.has(photo.rollId)
            && /^https?:\/\//i.test(photo.previewUrl)
            && photo.previewUrl === remotePhoto.previewUrl
          ) verifiedAfterHydration.add(this.previewVerificationKey(photo))
        }
        const queuedMutations = compactQueuedMutations(rawMutations)
        const photos = applyQueuedMutationOverlay(mergedPhotos, queuedMutations)
        const tags = applyQueuedTagOverlay(remoteTags, queuedMutations, this.ownerId)
        const collections = applyQueuedCollectionOverlay(remoteCollections, queuedMutations, this.ownerId)
        const [
          rollIds,
          photoIds,
          tagIds,
          collectionIds,
          cloudConnectionIds,
          rollSourceIds,
          photoAssetIds,
          syncRunIds
        ] = await Promise.all([
          this.database.rolls.where('ownerId').equals(this.ownerId).primaryKeys(),
          this.database.photos.where('ownerId').equals(this.ownerId).primaryKeys(),
          this.database.tags.where('ownerId').equals(this.ownerId).primaryKeys(),
          this.database.collections.where('ownerId').equals(this.ownerId).primaryKeys(),
          this.database.cloudConnections.where('ownerId').equals(this.ownerId).primaryKeys(),
          this.database.rollSources.where('ownerId').equals(this.ownerId).primaryKeys(),
          this.database.photoAssets.where('ownerId').equals(this.ownerId).primaryKeys(),
          this.database.syncRuns.where('ownerId').equals(this.ownerId).primaryKeys()
        ])
        await Promise.all([
          this.database.rolls.bulkDelete(rollIds),
          this.database.photos.bulkDelete(photoIds),
          this.database.tags.bulkDelete(tagIds),
          this.database.collections.bulkDelete(collectionIds),
          this.database.cloudConnections.bulkDelete(cloudConnectionIds),
          this.database.rollSources.bulkDelete(rollSourceIds),
          this.database.photoAssets.bulkDelete(photoAssetIds),
          this.database.syncRuns.bulkDelete(syncRunIds)
        ])
        await this.database.rolls.bulkPut(rolls)
        await this.database.photos.bulkPut(photos)
        await this.database.tags.bulkPut(tags)
        await this.database.collections.bulkPut(collections)
        await this.database.cloudConnections.bulkPut(cloudConnections)
        await this.database.rollSources.bulkPut(rollSources)
        await this.database.photoAssets.bulkPut(photoAssets)
        await this.database.syncRuns.bulkPut(syncRuns)
      }
    )
    for (const key of verifiedAfterHydration) this.verifiedCloudDraftPreviews.add(key)
  }

  async abandonDraft(rollId: string): Promise<boolean> {
    return this.database.transaction(
      'rw',
      this.database.rolls,
      this.database.photos,
      this.database.rollSources,
      this.database.syncRuns,
      async () => {
        const roll = await this.database.rolls.get(rollId)
        if (!roll) return true
        if (roll.ownerId !== this.ownerId || roll.importStatus !== 'draft') return false
        const photos = await this.database.photos.where('rollId').equals(rollId).toArray()
        if (photos.some((photo) => photo.ownerId === this.ownerId)) return false
        const source = await this.database.rollSources.get(rollId)
        if (source?.ownerId === this.ownerId) await this.database.rollSources.delete(rollId)
        const runs = await this.database.syncRuns.where('rollId').equals(rollId).toArray()
        await this.database.syncRuns.bulkDelete(
          runs.filter((run) => run.ownerId === this.ownerId).map((run) => run.id)
        )
        await this.database.rolls.delete(rollId)
        return true
      }
    )
  }

  async saveTag(tag: Tag): Promise<void> {
    if (tag.ownerId !== this.ownerId) throw new Error('不能保存其他用户的标签。')
    await this.database.tags.put(tag)
  }

  async createAndAssignTag(
    photoId: string,
    tag: Tag,
    createdAt = Date.now()
  ): Promise<void> {
    if (tag.ownerId !== this.ownerId) throw new Error('不能保存其他用户的标签。')
    await this.database.transaction('rw', this.database.photos, this.database.tags, this.database.mutations, async () => {
      const photo = await this.requireOwnedPhoto(photoId)
      await this.database.tags.put(tag)
      await this.database.photos.update(photoId, {
        tagIds: [...new Set([...photo.tagIds, tag.id])],
        updatedAt: new Date(createdAt + 1).toISOString()
      })
      const mutations: QueuedMutation[] = [{
        id: crypto.randomUUID(),
        ownerId: this.ownerId,
        entityId: tag.id,
        type: 'tag.upsert',
        name: tag.name,
        color: tag.color,
        createdAt
      }, {
        id: crypto.randomUUID(),
        ownerId: this.ownerId,
        entityId: photo.id,
        type: 'tag.add',
        tagId: tag.id,
        createdAt: createdAt + 1
      }]
      await this.database.mutations.bulkPut(mutations)
    })
  }

  async saveCollection(collection: Collection, createdAt = Date.now()): Promise<void> {
    if (collection.ownerId !== this.ownerId) throw new Error('不能保存其他用户的收藏夹。')
    await this.database.transaction('rw', this.database.collections, this.database.mutations, async () => {
      await this.database.collections.put(collection)
      await this.queueCollection(collection, createdAt)
    })
  }

  async addPhotoToCollection(collectionId: string, photoId: string, createdAt = Date.now()): Promise<void> {
    await this.database.transaction('rw', this.database.collections, this.database.photos, this.database.mutations, async () => {
      const [collection] = await Promise.all([
        this.requireOwnedCollection(collectionId),
        this.requireOwnedPhoto(photoId)
      ])
      if (collection.photoIds.includes(photoId)) return
      const updated = {
        ...collection,
        photoIds: [...collection.photoIds, photoId],
        updatedAt: new Date(createdAt).toISOString()
      }
      await this.database.collections.put(updated)
      await this.queueCollection(updated, createdAt)
    })
  }

  async removePhotoFromCollection(collectionId: string, photoId: string, createdAt = Date.now()): Promise<void> {
    await this.database.transaction('rw', this.database.collections, this.database.mutations, async () => {
      const collection = await this.requireOwnedCollection(collectionId)
      if (!collection.photoIds.includes(photoId)) return
      const updated = {
        ...collection,
        photoIds: collection.photoIds.filter((id) => id !== photoId),
        updatedAt: new Date(createdAt).toISOString()
      }
      await this.database.collections.put(updated)
      await this.queueCollection(updated, createdAt)
    })
  }

  async reorderCollection(collectionId: string, photoIds: readonly string[], createdAt = Date.now()): Promise<void> {
    await this.database.transaction('rw', this.database.collections, this.database.mutations, async () => {
      const collection = await this.requireOwnedCollection(collectionId)
      const currentIds = [...collection.photoIds].sort()
      const nextIds = [...photoIds].sort()
      if (currentIds.length !== nextIds.length || currentIds.some((id, index) => id !== nextIds[index])) {
        throw new Error('排序列表必须包含收藏夹中的全部照片。')
      }
      const updated = {
        ...collection,
        photoIds: [...photoIds],
        updatedAt: new Date(createdAt).toISOString()
      }
      await this.database.collections.put(updated)
      await this.queueCollection(updated, createdAt)
    })
  }

  async setFavorite(photoId: string, favorite: boolean, createdAt = Date.now()): Promise<void> {
    await this.database.transaction('rw', this.database.photos, this.database.mutations, async () => {
      const photo = await this.requireOwnedPhoto(photoId)
      await this.database.photos.update(photoId, {
        favorite,
        updatedAt: new Date(createdAt).toISOString()
      })
      await this.database.mutations.put({
        id: crypto.randomUUID(),
        ownerId: this.ownerId,
        entityId: photo.id,
        type: 'favorite.set',
        value: favorite,
        createdAt
      } as QueuedMutation)
    })
  }

  async setPhotoTag(
    photoId: string,
    tagId: string,
    selected: boolean,
    createdAt = Date.now()
  ): Promise<void> {
    await this.database.transaction('rw', this.database.photos, this.database.tags, this.database.mutations, async () => {
      const [photo, tag] = await Promise.all([
        this.requireOwnedPhoto(photoId),
        this.database.tags.get(tagId)
      ])
      if (!tag || tag.ownerId !== this.ownerId) throw new Error('未找到标签。')

      const tagIds = selected
        ? [...new Set([...photo.tagIds, tagId])]
        : photo.tagIds.filter((item) => item !== tagId)
      await this.database.photos.update(photoId, {
        tagIds,
        updatedAt: new Date(createdAt).toISOString()
      })
      await this.database.mutations.put({
        id: crypto.randomUUID(),
        ownerId: this.ownerId,
        entityId: photo.id,
        type: selected ? 'tag.add' : 'tag.remove',
        tagId,
        createdAt
      } as QueuedMutation)
    })
  }

  async getQueuedMutations(): Promise<QueuedMutation[]> {
    return (await this.getQueuedMutationBatch()).mutations
  }

  async setPhotoDetails(photoId: string, caption: string, notes: string, createdAt = Date.now()): Promise<void> {
    await this.database.transaction('rw', this.database.photos, this.database.mutations, async () => {
      const photo = await this.requireOwnedPhoto(photoId)
      await this.database.photos.update(photoId, {
        caption,
        notes,
        updatedAt: new Date(createdAt).toISOString()
      })
      await this.database.mutations.put({
        id: crypto.randomUUID(),
        ownerId: this.ownerId,
        entityId: photo.id,
        type: 'photo.details.set',
        caption,
        notes,
        createdAt
      } as QueuedMutation)
    })
  }

  async getQueuedMutationBatch(): Promise<QueuedMutationBatch> {
    return this.database.transaction('r', this.database.mutations, async () => {
      const rawMutations = await this.database.mutations
        .where('ownerId')
        .equals(this.ownerId)
        .toArray()
      return {
        mutations: compactQueuedMutations(rawMutations),
        rawMutationIds: rawMutations.map((mutation) => mutation.id)
      }
    })
  }

  async clearQueuedMutations(ids: readonly string[]): Promise<void> {
    if (!ids.length) return
    await this.database.transaction('rw', this.database.mutations, async () => {
      const mutations = await this.database.mutations.bulkGet([...ids])
      const ownedIds = mutations
        .filter((mutation): mutation is QueuedMutation => mutation?.ownerId === this.ownerId)
        .map((mutation) => mutation.id)
      await this.database.mutations.bulkDelete(ownedIds)
    })
  }

  async softDeleteRoll(rollId: string, deletedAt = new Date().toISOString()): Promise<void> {
    await this.setRollDeletion(rollId, deletedAt)
  }

  async restoreRoll(rollId: string, updatedAt = new Date().toISOString()): Promise<void> {
    await this.setRollDeletion(rollId, null, updatedAt)
  }

  async purgeDeleted(cutoff: string): Promise<void> {
    await this.database.transaction(
      'rw',
      this.database.rolls,
      this.database.photos,
      this.database.collections,
      async () => {
        const ownedRolls = await this.database.rolls.where('ownerId').equals(this.ownerId).toArray()
        const purgeRollIds = new Set(
          ownedRolls
            .filter((roll) => roll.deletedAt && roll.deletedAt < cutoff)
            .map((roll) => roll.id)
        )
        if (!purgeRollIds.size) return

        const ownedPhotos = await this.database.photos.where('ownerId').equals(this.ownerId).toArray()
        const purgePhotoIds = ownedPhotos
          .filter((photo) => purgeRollIds.has(photo.rollId))
          .map((photo) => photo.id)
        const purgePhotoSet = new Set(purgePhotoIds)

        await this.database.photos.bulkDelete(purgePhotoIds)
        await this.database.rolls.bulkDelete([...purgeRollIds])

        const collections = await this.database.collections.where('ownerId').equals(this.ownerId).toArray()
        await this.database.collections.bulkPut(collections.map((collection) => ({
          ...collection,
          photoIds: collection.photoIds.filter((photoId) => !purgePhotoSet.has(photoId))
        })))
      }
    )
  }

  async purgeDrafts(cutoff: string): Promise<void> {
    await this.database.transaction('rw', this.database.rolls, this.database.photos, async () => {
      const rolls = await this.database.rolls.where('ownerId').equals(this.ownerId).toArray()
      const draftIds = rolls
        .filter((roll) => roll.importStatus === 'draft' && roll.updatedAt < cutoff)
        .map((roll) => roll.id)
      if (!draftIds.length) return
      const draftSet = new Set(draftIds)
      const photos = await this.database.photos.where('ownerId').equals(this.ownerId).toArray()
      await this.database.photos.bulkDelete(photos.filter((photo) => draftSet.has(photo.rollId)).map((photo) => photo.id))
      await this.database.rolls.bulkDelete(draftIds)
    })
  }

  async destroy(): Promise<void> {
    this.database.close()
    await this.database.delete()
  }

  private async requireOwnedPhoto(photoId: string): Promise<Photo> {
    const photo = await this.database.photos.get(photoId)
    if (!photo || photo.ownerId !== this.ownerId) throw new Error('未找到照片。')
    return photo
  }

  private async requireOwnedCollection(collectionId: string): Promise<Collection> {
    const collection = await this.database.collections.get(collectionId)
    if (!collection || collection.ownerId !== this.ownerId) throw new Error('未找到收藏夹。')
    return collection
  }

  private async queueCollection(collection: Collection, createdAt: number): Promise<void> {
    await this.database.mutations.put({
      id: crypto.randomUUID(),
      ownerId: this.ownerId,
      entityId: collection.id,
      type: 'collection.upsert',
      name: collection.name,
      notes: collection.notes,
      photoIds: [...collection.photoIds],
      collectionCreatedAt: collection.createdAt,
      updatedAt: collection.updatedAt,
      createdAt
    } as QueuedMutation)
  }

  private async setRollDeletion(
    rollId: string,
    deletedAt: string | null,
    updatedAt = deletedAt ?? new Date().toISOString()
  ): Promise<void> {
    await this.database.transaction('rw', this.database.rolls, this.database.photos, async () => {
      const roll = await this.database.rolls.get(rollId)
      if (!roll || roll.ownerId !== this.ownerId) throw new Error('未找到胶卷。')
      await this.database.rolls.update(rollId, { deletedAt, updatedAt })
      const photos = await this.database.photos.where('rollId').equals(rollId).toArray()
      await this.database.photos.bulkPut(photos
        .filter((photo) => photo.ownerId === this.ownerId)
        .map((photo) => ({ ...photo, deletedAt, updatedAt })))
    })
  }
}
