import { describe, expect, it } from 'vitest'
import type { QueuedMutation } from '../domain/types'
import type { Collection, Photo, Tag } from '../domain/types'
import {
  applyQueuedCollectionOverlay,
  applyQueuedMutationOverlay,
  applyQueuedTagOverlay,
  compactQueuedMutations
} from './queue'

const base = {
  ownerId: 'jo',
  entityId: 'photo-1'
} as const

describe('compactQueuedMutations', () => {
  it('keeps only the final offline favorite intent for each photo', () => {
    const mutations: QueuedMutation[] = [
      { ...base, id: 'm1', type: 'favorite.set', value: true, createdAt: 1 },
      { ...base, id: 'm2', type: 'favorite.set', value: false, createdAt: 2 }
    ]

    expect(compactQueuedMutations(mutations)).toEqual([mutations[1]])
  })

  it('keeps the final add or remove intent for each photo tag pair', () => {
    const mutations: QueuedMutation[] = [
      { ...base, id: 'm1', type: 'tag.add', tagId: 'street', createdAt: 1 },
      { ...base, id: 'm2', type: 'tag.remove', tagId: 'street', createdAt: 2 },
      { ...base, id: 'm3', type: 'tag.add', tagId: 'night', createdAt: 3 }
    ]

    expect(compactQueuedMutations(mutations).map((item) => item.id)).toEqual(['m2', 'm3'])
  })

  it('keeps only the final complete caption and notes intent for each photo', () => {
    const mutations: QueuedMutation[] = [
      { ...base, id: 'details-1', type: 'photo.details.set', caption: '初稿', notes: '', createdAt: 1 },
      { ...base, id: 'details-2', type: 'photo.details.set', caption: '雨夜', notes: '投稿说明', createdAt: 2 }
    ]

    expect(compactQueuedMutations(mutations)).toEqual([mutations[1]])
  })

  it('keeps one tag definition ahead of the photo-tag assignment it enables', () => {
    const mutations: QueuedMutation[] = [
      { ...base, id: 'tag-v1', entityId: 'street', type: 'tag.upsert', name: '街头', color: '#111111', createdAt: 1 },
      { ...base, id: 'add-v1', type: 'tag.add', tagId: 'street', createdAt: 2 },
      { ...base, id: 'tag-v2', entityId: 'street', type: 'tag.upsert', name: '街头摄影', color: '#222222', createdAt: 3 }
    ]

    expect(compactQueuedMutations(mutations)).toEqual([mutations[2], mutations[1]])
  })

  it('keeps only the latest complete order for each owner collection', () => {
    const mutations: QueuedMutation[] = [{
      ...base, id: 'collection-v1', entityId: 'collection-1', type: 'collection.upsert',
      name: '投稿候选', notes: '', photoIds: ['photo-1'], collectionCreatedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '1970-01-01T00:00:00.001Z', createdAt: 1
    }, {
      ...base, id: 'collection-v2', entityId: 'collection-1', type: 'collection.upsert',
      name: '投稿候选', notes: '', photoIds: ['photo-2', 'photo-1'], collectionCreatedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '1970-01-01T00:00:00.002Z', createdAt: 2
    }]

    expect(compactQueuedMutations(mutations)).toEqual([mutations[1]])
  })
})

describe('applyQueuedMutationOverlay', () => {
  it('keeps cached remote photos usable while offline favorite and tag intents remain queued', () => {
    const photo: Photo = {
      id: 'photo-1', ownerId: 'jo', rollId: 'roll-1', frameNumber: '01', originalFilename: '001.jpg',
      previewUrl: 'https://cached.example/001.jpg', favorite: false, caption: '', notes: '', position: 1,
      tagIds: [], createdAt: '', updatedAt: '', deletedAt: null
    }
    const mutations: QueuedMutation[] = [
      { ...base, id: 'favorite', type: 'favorite.set', value: true, createdAt: 1 },
      { ...base, id: 'tag', type: 'tag.add', tagId: 'street', createdAt: 2 }
    ]

    expect(applyQueuedMutationOverlay([photo], mutations)).toEqual([{
      ...photo,
      favorite: true,
      tagIds: ['street'],
      updatedAt: new Date(2).toISOString()
    }])
    expect(mutations).toHaveLength(2)
  })

  it('keeps pending local caption and notes over stale remote hydration', () => {
    const photo: Photo = {
      id: 'photo-1', ownerId: 'jo', rollId: 'roll-1', frameNumber: '01', originalFilename: '001.jpg',
      previewUrl: '', favorite: false, caption: '远端旧说明', notes: '', position: 1,
      tagIds: [], createdAt: '', updatedAt: '', deletedAt: null
    }
    const mutation: QueuedMutation = {
      ...base, id: 'details', type: 'photo.details.set', caption: '本地新说明', notes: '投稿备注', createdAt: 2
    }

    expect(applyQueuedMutationOverlay([photo], [mutation])).toEqual([{
      ...photo, caption: '本地新说明', notes: '投稿备注', updatedAt: new Date(2).toISOString()
    }])
  })

  it('recreates an unacknowledged local tag without leaking another owner definition', () => {
    const remoteTags: Tag[] = [{ id: 'remote', ownerId: 'jo', name: '远端', color: '#000000' }]
    const mutations: QueuedMutation[] = [{
      id: 'tag-local', ownerId: 'jo', entityId: 'local', type: 'tag.upsert',
      name: '夜雨', color: '#e33c2f', createdAt: 1
    }, {
      id: 'tag-foreign', ownerId: 'other', entityId: 'foreign', type: 'tag.upsert',
      name: '私有', color: '#ffffff', createdAt: 2
    }]

    expect(applyQueuedTagOverlay(remoteTags, mutations, 'jo')).toEqual([
      remoteTags[0],
      { id: 'local', ownerId: 'jo', name: '夜雨', color: '#e33c2f' }
    ])
  })

  it('restores a pending local collection without accepting another owner mutation', () => {
    const remote: Collection[] = [{
      id: 'remote', ownerId: 'jo', name: '云端', notes: '', photoIds: [], createdAt: '', updatedAt: ''
    }]
    const mutations: QueuedMutation[] = [{
      id: 'local', ownerId: 'jo', entityId: 'local', type: 'collection.upsert', name: '离线候选', notes: '',
      photoIds: ['photo-1'], collectionCreatedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '1970-01-01T00:00:00.001Z', createdAt: 1
    }, {
      id: 'foreign', ownerId: 'other', entityId: 'foreign', type: 'collection.upsert', name: '私有', notes: '',
      photoIds: ['other-photo'], collectionCreatedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '1970-01-01T00:00:00.002Z', createdAt: 2
    }]

    expect(applyQueuedCollectionOverlay(remote, mutations, 'jo')).toEqual([
      remote[0],
      {
        id: 'local', ownerId: 'jo', name: '离线候选', notes: '', photoIds: ['photo-1'],
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.001Z'
      }
    ])
  })
})
