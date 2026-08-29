import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PhotoAsset, RollSource } from '@frame-index/baidu-contracts'
import type { Photo, Roll, Tag } from '../domain/types'
import { ArchiveDatabase } from './archive-database'

const databases: ArchiveDatabase[] = []

function createDatabase(ownerId = 'jo', name = `frame-index-test-${crypto.randomUUID()}`): ArchiveDatabase {
  const database = new ArchiveDatabase(name, ownerId)
  databases.push(database)
  return database
}

const roll: Roll = {
  id: 'roll-1', ownerId: 'jo', code: 'FI-001', title: '雨后街行',
  filmStock: 'Kodak Portra 400', format: '35mm', iso: 400,
  shotFrom: '2026-08-01', shotTo: '2026-08-02', location: '上海',
  camera: 'Leica M6', lens: '35mm', developmentDate: '2026-08-10',
  developmentProcess: 'C-41', scanDate: '2026-08-12', scanMethod: 'Noritsu',
  lab: '', sourceLocation: 'D:/Film/Shanghai', notes: '', importStatus: 'ready',
  createdAt: '2026-08-12T10:00:00Z', updatedAt: '2026-08-12T10:00:00Z', deletedAt: null
}

const photo: Photo = {
  id: 'photo-1', ownerId: 'jo', rollId: 'roll-1', frameNumber: '01',
  originalFilename: 'frame-01.jpg', previewUrl: 'data:image/jpeg;base64,AA==',
  favorite: false, caption: '', notes: '', position: 1, tagIds: [],
  createdAt: '2026-08-12T10:00:00Z', updatedAt: '2026-08-12T10:00:00Z', deletedAt: null
}

const rollSource: RollSource = {
  rollId: 'roll-1', ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu',
  folderId: 'folder-1', folderPath: '/Film/Shanghai', folderWebUrl: 'https://pan.baidu.com/disk/main#/index?category=all',
  recursive: true, syncStatus: 'idle', lastSyncedAt: '2026-08-25T12:00:00Z'
}

const previewAsset: PhotoAsset = {
  id: 'asset-1', ownerId: 'jo', photoId: 'photo-1', connectionId: 'connection-1',
  providerFileId: 'jpeg-1', filename: 'frame-01.jpg', relativePath: 'frame-01.jpg',
  extension: '.jpg', mimeType: 'image/jpeg', assetRole: 'preview', sizeBytes: 1024,
  remoteModifiedAt: '2026-08-25T10:00:00Z', remoteRevision: 'revision-jpeg',
  webUrl: 'https://pan.baidu.com/s/jpeg-1', sourceStatus: 'active', previewStatus: 'ready',
  previewError: '', missingSince: null
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.destroy()))
})

describe('ArchiveDatabase', () => {
  it('saves a complete roll and returns only the active owner archive', async () => {
    const database = createDatabase()
    await database.saveRoll(roll, [photo])
    await database.saveRoll({ ...roll, id: 'other-roll', ownerId: 'other' }, [
      { ...photo, id: 'other-photo', rollId: 'other-roll', ownerId: 'other' }
    ])

    const snapshot = await database.getSnapshot()

    expect(snapshot.rolls.map((item) => item.id)).toEqual(['roll-1'])
    expect(snapshot.photos.map((item) => item.id)).toEqual(['photo-1'])
  })

  it('persists each completed draft photo once while retaining earlier draft photos', async () => {
    const database = createDatabase()
    const draftRoll = { ...roll, importStatus: 'draft' as const }
    const tables = (database as unknown as {
      database: {
        rolls: {
          get: (id: string) => Promise<Roll | undefined>
          put: (value: Roll) => Promise<string>
        }
        photos: { add: (value: Photo) => Promise<string> }
      }
    }).database
    const getRoll = vi.spyOn(tables.rolls, 'get')
    const putRoll = vi.spyOn(tables.rolls, 'put')
    const addPhoto = vi.spyOn(tables.photos, 'add')
    const completedPhotos = [
      { ...photo, id: 'photo-1', originalFilename: 'frame-01.jpg', position: 1 },
      { ...photo, id: 'photo-2', originalFilename: 'frame-02.jpg', frameNumber: '02', position: 2 },
      { ...photo, id: 'photo-3', originalFilename: 'frame-03.jpg', frameNumber: '03', position: 3 }
    ]

    await database.saveRoll(draftRoll, [])
    getRoll.mockClear()
    putRoll.mockClear()
    addPhoto.mockClear()
    const session = await database.createDraftPhotoImportSession(draftRoll)
    for (const completedPhoto of completedPhotos) {
      await session.append(completedPhoto)
    }

    expect(getRoll).toHaveBeenCalledTimes(1)
    expect(putRoll).not.toHaveBeenCalled()
    expect(addPhoto.mock.calls.map(([savedPhoto]) => savedPhoto.id)).toEqual([
      'photo-1',
      'photo-2',
      'photo-3'
    ])
    await database.saveRoll({ ...draftRoll, importStatus: 'ready' }, [])
    session.close()

    expect((await database.getSnapshot()).rolls).toMatchObject([{ id: 'roll-1', importStatus: 'ready' }])
    expect((await database.getSnapshot()).photos.map((item) => item.id)).toEqual([
      'photo-1',
      'photo-2',
      'photo-3'
    ])
  })

  it('rejects a draft photo that belongs to another owner or roll', async () => {
    const database = createDatabase()
    const draftRoll = { ...roll, importStatus: 'draft' as const }
    await database.saveRoll(draftRoll, [])

    await expect(database.appendDraftPhoto(draftRoll, { ...photo, ownerId: 'other' })).rejects.toThrow()
    await expect(database.appendDraftPhoto(draftRoll, { ...photo, rollId: 'other-roll' })).rejects.toThrow()

    expect((await database.getSnapshot()).photos).toEqual([])
  })

  it('rejects invalid and closed draft import session appends', async () => {
    const database = createDatabase()
    const draftRoll = { ...roll, importStatus: 'draft' as const }
    await database.saveRoll(draftRoll, [])
    const session = await database.createDraftPhotoImportSession(draftRoll)

    await expect(session.append({ ...photo, ownerId: 'other' })).rejects.toThrow()
    await expect(session.append({ ...photo, rollId: 'other-roll' })).rejects.toThrow()
    session.close()
    await expect(session.append(photo)).rejects.toThrow()

    expect((await database.getSnapshot()).photos).toEqual([])
  })

  it('requires an owned stored draft before opening a photo import session', async () => {
    const draftRoll = { ...roll, importStatus: 'draft' as const }
    await expect(createDatabase().createDraftPhotoImportSession(draftRoll)).rejects.toThrow()

    const readyDatabase = createDatabase()
    await readyDatabase.saveRoll(roll, [])
    await expect(readyDatabase.createDraftPhotoImportSession(draftRoll)).rejects.toThrow()

    const foreignDatabase = createDatabase()
    await foreignDatabase.saveRoll({ ...draftRoll, ownerId: 'other' }, [])
    await expect(foreignDatabase.createDraftPhotoImportSession(draftRoll)).rejects.toThrow()
  })

  it('requires the stored roll to be an owned draft before appending a photo', async () => {
    const missingDatabase = createDatabase()
    const draftRoll = { ...roll, importStatus: 'draft' as const }
    await expect(missingDatabase.appendDraftPhoto(draftRoll, photo)).rejects.toThrow()

    const readyDatabase = createDatabase()
    await readyDatabase.saveRoll(roll, [])
    await expect(readyDatabase.appendDraftPhoto(draftRoll, photo)).rejects.toThrow()
    expect((await readyDatabase.getSnapshot()).photos).toEqual([])

    const foreignDatabase = createDatabase()
    await foreignDatabase.saveRoll({ ...draftRoll, ownerId: 'other' }, [])
    await expect(foreignDatabase.appendDraftPhoto(draftRoll, photo)).rejects.toThrow()
    expect((await foreignDatabase.getSnapshot()).rolls).toEqual([])
  })

  it('does not overwrite an occupied photo ID owned by another archive', async () => {
    const name = `frame-index-test-${crypto.randomUUID()}`
    const database = createDatabase('jo', name)
    const otherDatabase = createDatabase('other', name)
    const draftRoll = { ...roll, importStatus: 'draft' as const }
    const occupiedPhoto = { ...photo, id: 'occupied-photo', ownerId: 'other', rollId: 'other-roll' }
    await database.saveRoll(draftRoll, [])
    await otherDatabase.saveRoll({ ...draftRoll, id: 'other-roll', ownerId: 'other' }, [occupiedPhoto])

    const session = await database.createDraftPhotoImportSession(draftRoll)
    await expect(session.append({ ...photo, id: 'occupied-photo' })).rejects.toThrow()

    expect((await database.getSnapshot()).photos).toEqual([])
    expect((await otherDatabase.getSnapshot()).photos).toEqual([occupiedPhoto])
  })

  it('persists a favorite immediately and queues only its final offline intent', async () => {
    const database = createDatabase()
    await database.saveRoll(roll, [photo])

    await database.setFavorite('photo-1', true, 1)
    await database.setFavorite('photo-1', false, 2)

    expect((await database.getSnapshot()).photos[0]?.favorite).toBe(false)
    expect((await database.getQueuedMutations()).map((item) => item.type)).toEqual([
      'favorite.set'
    ])
    expect(await database.getQueuedMutations()).toMatchObject([{ value: false }])
  })

  it('persists owned photo details offline, survives reload, and queues only the final intent', async () => {
    const name = `frame-index-details-${crypto.randomUUID()}`
    const database = createDatabase('jo', name)
    await database.saveRoll(roll, [photo])

    await database.setPhotoDetails(photo.id, '初稿', '', 1)
    await database.setPhotoDetails(photo.id, '雨夜路口', '投稿时保留暗部', 2)

    expect((await database.getSnapshot()).photos[0]).toMatchObject({ caption: '雨夜路口', notes: '投稿时保留暗部' })
    expect(await database.getQueuedMutations()).toEqual([
      expect.objectContaining({ type: 'photo.details.set', ownerId: 'jo', caption: '雨夜路口', notes: '投稿时保留暗部' })
    ])
    const reloaded = createDatabase('jo', name)
    expect((await reloaded.getSnapshot()).photos[0]).toMatchObject({ caption: '雨夜路口', notes: '投稿时保留暗部' })

    const other = createDatabase('other', name)
    await expect(other.setPhotoDetails(photo.id, '越权', '', 3)).rejects.toThrow('未找到照片')
    expect((await database.getSnapshot()).photos[0]?.caption).toBe('雨夜路口')
  })

  it('captures a compacted owner batch with every superseded raw mutation id', async () => {
    const database = createDatabase()
    const secondPhoto = { ...photo, id: 'photo-2', frameNumber: '02', position: 2 }
    const street: Tag = { id: 'street', ownerId: 'jo', name: '街头', color: '#111111' }
    const night: Tag = { id: 'night', ownerId: 'jo', name: '夜雨', color: '#111111' }
    await database.saveRoll(roll, [photo, secondPhoto])
    await database.saveTag(street)

    await database.setFavorite(photo.id, true, 1)
    await database.setFavorite(photo.id, false, 2)
    await database.setPhotoTag(photo.id, street.id, true, 3)
    await database.setPhotoTag(photo.id, street.id, false, 4)
    await database.createAndAssignTag(photo.id, night, 10)
    await database.createAndAssignTag(secondPhoto.id, { ...night, name: '夜雨街头', color: '#222222' }, 20)

    const batch = await database.getQueuedMutationBatch()

    expect(batch.rawMutationIds).toHaveLength(8)
    expect(batch.mutations).toEqual([
      expect.objectContaining({ type: 'tag.upsert', entityId: night.id, name: '夜雨街头' }),
      expect.objectContaining({ type: 'favorite.set', value: false }),
      expect.objectContaining({ type: 'tag.remove', tagId: street.id }),
      expect.objectContaining({ type: 'tag.add', entityId: photo.id, tagId: night.id }),
      expect.objectContaining({ type: 'tag.add', entityId: secondPhoto.id, tagId: night.id })
    ])
  })

  it('returns an empty mutation batch and isolates captured rows by owner', async () => {
    const name = `frame-index-test-${crypto.randomUUID()}`
    const joDatabase = createDatabase('jo', name)
    const otherDatabase = createDatabase('other', name)
    expect(await joDatabase.getQueuedMutationBatch()).toEqual({ mutations: [], rawMutationIds: [] })

    await joDatabase.saveRoll(roll, [photo])
    await otherDatabase.saveRoll(
      { ...roll, id: 'other-roll', ownerId: 'other' },
      [{ ...photo, id: 'other-photo', ownerId: 'other', rollId: 'other-roll' }]
    )
    await joDatabase.setFavorite(photo.id, true, 1)
    await otherDatabase.setFavorite('other-photo', true, 2)

    const joBatch = await joDatabase.getQueuedMutationBatch()
    const otherBatch = await otherDatabase.getQueuedMutationBatch()
    expect(joBatch.mutations).toMatchObject([{ ownerId: 'jo' }])
    expect(joBatch.rawMutationIds).toHaveLength(1)
    expect(otherBatch.mutations).toMatchObject([{ ownerId: 'other' }])
    expect(otherBatch.rawMutationIds).toHaveLength(1)
    expect(otherBatch.rawMutationIds).not.toEqual(joBatch.rawMutationIds)

    await joDatabase.clearQueuedMutations(otherBatch.rawMutationIds)
    expect((await otherDatabase.getQueuedMutationBatch()).rawMutationIds).toEqual(otherBatch.rawMutationIds)
  })

  it('updates tags and records add/remove intents without leaking another owner tag', async () => {
    const database = createDatabase()
    const street: Tag = { id: 'street', ownerId: 'jo', name: '街头', color: '#e33c2f' }
    await database.saveRoll(roll, [photo])
    await database.saveTag(street)
    await expect(database.saveTag({ ...street, id: 'other-tag', ownerId: 'other' }))
      .rejects.toThrow('其他用户')

    await database.setPhotoTag('photo-1', 'street', true, 1)
    await database.setPhotoTag('photo-1', 'street', false, 2)

    const snapshot = await database.getSnapshot()
    expect(snapshot.tags.map((item) => item.id)).toEqual(['street'])
    expect(snapshot.photos[0]?.tagIds).toEqual([])
    expect((await database.getQueuedMutations())[0]).toMatchObject({
      type: 'tag.remove',
      tagId: 'street'
    })
  })

  it('creates and assigns an offline tag atomically, idempotently, and only for the active owner', async () => {
    const database = createDatabase()
    const localTag: Tag = { id: 'night', ownerId: 'jo', name: '夜雨', color: '#e33c2f' }
    await database.saveRoll(roll, [photo])

    await database.createAndAssignTag(photo.id, localTag, 10)
    await database.createAndAssignTag(photo.id, localTag, 20)

    const snapshot = await database.getSnapshot()
    expect(snapshot.tags).toEqual([localTag])
    expect(snapshot.photos[0]?.tagIds).toEqual([localTag.id])
    expect(await database.getQueuedMutations()).toEqual([
      expect.objectContaining({ type: 'tag.upsert', entityId: localTag.id, createdAt: 20 }),
      expect.objectContaining({ type: 'tag.add', entityId: photo.id, tagId: localTag.id, createdAt: 21 })
    ])

    await expect(database.createAndAssignTag(photo.id, { ...localTag, id: 'foreign', ownerId: 'other' }, 30))
      .rejects.toThrow('其他用户')
    expect((await database.getSnapshot()).tags).toEqual([localTag])
  })

  it('restores a deleted roll before purge and removes it after the retention cutoff', async () => {
    const database = createDatabase()
    await database.saveRoll(roll, [photo])
    await database.softDeleteRoll('roll-1', '2026-08-01T00:00:00Z')
    await database.restoreRoll('roll-1', '2026-08-02T00:00:00Z')
    expect((await database.getSnapshot()).rolls[0]?.deletedAt).toBeNull()

    await database.softDeleteRoll('roll-1', '2026-08-03T00:00:00Z')
    await database.purgeDeleted('2026-08-04T00:00:00Z')

    expect((await database.getSnapshot()).rolls).toEqual([])
    expect((await database.getSnapshot()).photos).toEqual([])
  })

  it('cleans abandoned draft imports without deleting a recent or published roll', async () => {
    const database = createDatabase()
    await database.saveRoll({ ...roll, id: 'old-draft', importStatus: 'draft', updatedAt: '2026-08-01T00:00:00Z' }, [
      { ...photo, id: 'old-photo', rollId: 'old-draft' }
    ])
    await database.saveRoll({ ...roll, id: 'recent-draft', importStatus: 'draft', updatedAt: '2026-08-20T00:00:00Z' }, [])
    await database.saveRoll(roll, [photo])

    await database.purgeDrafts('2026-08-10T00:00:00Z')

    expect((await database.getSnapshot()).rolls.map((item) => item.id).sort()).toEqual(['recent-draft', 'roll-1'])
    expect((await database.getSnapshot()).photos.map((item) => item.id)).toEqual(['photo-1'])
  })

  it('persists candidate edits locally and queues only the final owner-scoped order', async () => {
    const database = createDatabase()
    const secondPhoto = { ...photo, id: 'photo-2', frameNumber: '02', position: 2 }
    await database.saveRoll(roll, [photo, secondPhoto])
    await database.saveCollection({
      id: 'collection-1', ownerId: 'jo', name: '投稿候选', notes: '', photoIds: [],
      createdAt: '2026-08-13T10:00:00Z', updatedAt: '2026-08-13T10:00:00Z'
    }, 1)

    await database.addPhotoToCollection('collection-1', 'photo-1', 2)
    await database.addPhotoToCollection('collection-1', 'photo-1', 3)
    await database.addPhotoToCollection('collection-1', 'photo-2', 4)
    await database.reorderCollection('collection-1', ['photo-2', 'photo-1'], 5)
    await database.removePhotoFromCollection('collection-1', 'photo-2', 6)

    expect((await database.getSnapshot()).collections[0]?.photoIds).toEqual(['photo-1'])
    expect(await database.getQueuedMutations()).toEqual([
      expect.objectContaining({
        ownerId: 'jo', entityId: 'collection-1', type: 'collection.upsert',
        photoIds: ['photo-1'], createdAt: 6
      })
    ])

    await expect(database.saveCollection({
      id: 'foreign', ownerId: 'other', name: '私有', notes: '', photoIds: [], createdAt: '', updatedAt: ''
    }, 7)).rejects.toThrow('其他用户')
  })

  it('replaces the active owner cache from a remote snapshot without touching another owner', async () => {
    const name = `frame-index-test-${crypto.randomUUID()}`
    const database = createDatabase('jo', name)
    await database.saveRoll(roll, [photo])
    await database.saveRoll({ ...roll, id: 'other-roll', ownerId: 'other' }, [
      { ...photo, id: 'other-photo', rollId: 'other-roll', ownerId: 'other' }
    ])
    const remoteRoll = { ...roll, id: 'remote-roll', code: 'FI-002', title: '云端胶卷' }
    const remotePhoto = { ...photo, id: 'remote-photo', rollId: 'remote-roll' }

    await database.replaceSnapshot({
      rolls: [remoteRoll], photos: [remotePhoto], tags: [], collections: [],
      cloudConnections: [], rollSources: [], photoAssets: [], syncRuns: []
    })

    expect((await database.getSnapshot()).rolls.map((item) => item.id)).toEqual(['remote-roll'])
    const otherOwner = createDatabase('other', name)
    expect((await otherOwner.getSnapshot()).rolls.map((item) => item.id)).toEqual(['other-roll'])
  })

  it('preserves only active owned local drafts and their unfinished photos across cloud hydration', async () => {
    const name = `frame-index-draft-merge-${crypto.randomUUID()}`
    const database = createDatabase('jo', name)
    const other = createDatabase('other', name)
    const draft = { ...roll, id: 'local-draft', title: '离线草稿', importStatus: 'draft' as const }
    const draftPhotos = [
      { ...photo, id: 'draft-2', rollId: draft.id, frameNumber: '02', originalFilename: '02.jpg', previewUrl: 'data:image/jpeg;base64,Ag==', position: 2 },
      { ...photo, id: 'draft-1', rollId: draft.id, frameNumber: '01', originalFilename: '01.jpg', previewUrl: 'data:image/jpeg;base64,AQ==', position: 1 }
    ]
    await database.saveRoll(draft, draftPhotos)
    await database.saveRoll({ ...roll, id: 'stale-ready' }, [{ ...photo, id: 'stale-photo', rollId: 'stale-ready' }])
    await database.saveRoll({ ...draft, id: 'deleted-draft', deletedAt: '2026-08-27T00:00:00Z' }, [
      { ...photo, id: 'deleted-photo', rollId: 'deleted-draft' }
    ])
    await other.saveRoll({ ...draft, id: 'foreign-draft', ownerId: 'other' }, [
      { ...photo, id: 'foreign-photo', ownerId: 'other', rollId: 'foreign-draft' }
    ])

    await database.replaceSnapshot({
      rolls: [], photos: [], tags: [], collections: [], cloudConnections: [], rollSources: [], photoAssets: [], syncRuns: []
    })

    const snapshot = await database.getSnapshot()
    expect(snapshot.rolls).toEqual([draft])
    expect(snapshot.photos.map(({ id, previewUrl, position }) => ({ id, previewUrl, position }))).toEqual([
      { id: 'draft-1', previewUrl: 'data:image/jpeg;base64,AQ==', position: 1 },
      { id: 'draft-2', previewUrl: 'data:image/jpeg;base64,Ag==', position: 2 }
    ])
    expect((await other.getSnapshot()).rolls.map((item) => item.id)).toEqual(['foreign-draft'])
  })

  it('merges a partially published draft, then lets a ready cloud roll replace local leftovers', async () => {
    const database = createDatabase()
    const draft = { ...roll, importStatus: 'draft' as const, title: '本地草稿' }
    const first = { ...photo, previewUrl: 'data:image/jpeg;base64,TE9DQUw=', position: 1 }
    const second = { ...photo, id: 'photo-2', frameNumber: '02', originalFilename: '02.jpg', previewUrl: 'data:image/jpeg;base64,U0VDT05E', position: 2 }
    await database.saveRoll(draft, [first, second])

    const remoteDraft = { ...draft, title: '云端草稿' }
    const remoteFirst = { ...first, previewUrl: 'https://signed.example/01.jpg' }
    await database.replaceSnapshot({
      rolls: [remoteDraft], photos: [remoteFirst], tags: [], collections: [], cloudConnections: [], rollSources: [], photoAssets: [], syncRuns: []
    })

    expect((await database.getSnapshot()).rolls).toEqual([draft])
    expect((await database.getSnapshot()).photos).toEqual([first, second])

    const ready = { ...remoteDraft, importStatus: 'ready' as const, title: '已发布' }
    await database.replaceSnapshot({
      rolls: [ready], photos: [remoteFirst], tags: [], collections: [], cloudConnections: [], rollSources: [], photoAssets: [], syncRuns: []
    })
    expect((await database.getSnapshot()).rolls).toEqual([ready])
    expect((await database.getSnapshot()).photos).toEqual([remoteFirst])
  })

  it('does not let an expired local signed preview replace the fresh cloud row for the same draft frame', async () => {
    const name = `frame-index-preview-session-${crypto.randomUUID()}`
    const database = createDatabase('jo', name)
    const draft = { ...roll, importStatus: 'draft' as const }
    const stale = { ...photo, previewUrl: 'https://signed.example/expired.jpg' }
    const fresh = { ...photo, previewUrl: 'https://signed.example/fresh.jpg' }
    const remaining = { ...photo, id: 'photo-2', frameNumber: '02', originalFilename: '02.jpg', previewUrl: 'data:image/jpeg;base64,Qg==', position: 2 }
    await database.saveRoll(draft, [stale, remaining])

    await database.replaceSnapshot({
      rolls: [draft], photos: [fresh], tags: [], collections: [], cloudConnections: [], rollSources: [], photoAssets: [], syncRuns: []
    })

    const hydrated = await database.getSnapshot()
    expect(hydrated.photos).toEqual([fresh, remaining])
    expect(database.draftPreviewDisposition(hydrated.photos[0]!)).toBe('uploaded')
    expect(JSON.stringify(hydrated)).not.toContain('cloudPreviewVerified')

    const restarted = createDatabase('jo', name)
    const offline = await restarted.getSnapshot()
    expect(restarted.draftPreviewDisposition(offline.photos[0]!)).toBe('invalid')
  })

  it('abandons only an owned empty draft roll', async () => {
    const database = createDatabase()
    const draft = { ...roll, id: 'empty-draft', importStatus: 'draft' as const }
    const occupiedDraft = { ...draft, id: 'occupied-draft' }
    await database.saveRoll(draft, [])
    await database.saveRoll(occupiedDraft, [{ ...photo, id: 'draft-photo', rollId: occupiedDraft.id }])
    await database.saveRoll(roll, [photo])

    await expect(database.abandonDraft(draft.id)).resolves.toBe(true)
    await expect(database.abandonDraft(draft.id)).resolves.toBe(true)
    await expect(database.abandonDraft(occupiedDraft.id)).resolves.toBe(false)
    await expect(database.abandonDraft(roll.id)).resolves.toBe(false)

    expect((await database.getSnapshot()).rolls.map((item) => item.id).sort()).toEqual([
      'occupied-draft',
      'roll-1'
    ])
  })

  it('reapplies queued favorite and tag overlays when a remote snapshot is stale', async () => {
    const database = createDatabase()
    const street: Tag = { id: 'street', ownerId: 'jo', name: '街头', color: '#e33c2f' }
    await database.saveRoll(roll, [photo])
    await database.saveTag(street)
    await database.setFavorite(photo.id, true, 1)
    await database.setPhotoTag(photo.id, street.id, true, 2)

    await database.replaceSnapshot({
      rolls: [roll], photos: [{ ...photo, favorite: false, tagIds: [] }], tags: [street],
      collections: [], cloudConnections: [], rollSources: [], photoAssets: [], syncRuns: []
    })

    expect((await database.getSnapshot()).photos[0]).toMatchObject({
      favorite: true,
      tagIds: [street.id]
    })
    expect(await database.getQueuedMutations()).toHaveLength(2)
  })

  it('reapplies a queued local tag definition when remote hydration is stale', async () => {
    const database = createDatabase()
    const localTag: Tag = { id: 'night', ownerId: 'jo', name: '夜雨', color: '#e33c2f' }
    await database.saveRoll(roll, [photo])
    await database.createAndAssignTag(photo.id, localTag, 10)

    await database.replaceSnapshot({
      rolls: [roll], photos: [{ ...photo, tagIds: [] }], tags: [], collections: [],
      cloudConnections: [], rollSources: [], photoAssets: [], syncRuns: []
    })

    expect((await database.getSnapshot()).tags).toEqual([localTag])
    expect((await database.getSnapshot()).photos[0]?.tagIds).toEqual([localTag.id])
  })

  it('persists remote source metadata and isolates it by owner', async () => {
    const name = `frame-index-test-${crypto.randomUUID()}`
    const joDatabase = createDatabase('jo', name)
    const otherDatabase = createDatabase('other', name)

    await joDatabase.replaceSnapshot({
      rolls: [roll],
      photos: [photo],
      tags: [],
      collections: [],
      cloudConnections: [{
        id: 'connection-1', ownerId: 'jo', provider: 'baidu', accountLabel: 'Jo 的百度网盘',
        status: 'connected', grantedScopes: ['basic', 'netdisk'],
        lastSyncedAt: '2026-08-25T12:00:00Z', createdAt: '2026-08-25T09:00:00Z',
        updatedAt: '2026-08-25T12:00:00Z'
      }],
      rollSources: [rollSource],
      photoAssets: [
        previewAsset,
        {
          ...previewAsset, id: 'asset-2', providerFileId: 'tiff-1', filename: 'frame-01.tif',
          extension: '.tif', mimeType: 'image/tiff', assetRole: 'master', remoteRevision: 'revision-tiff'
        },
        {
          ...previewAsset, id: 'asset-3', providerFileId: 'raw-1', filename: 'frame-01.dng',
          extension: '.dng', mimeType: 'image/x-adobe-dng', assetRole: 'raw', remoteRevision: 'revision-raw'
        }
      ],
      syncRuns: []
    })

    expect((await joDatabase.getSnapshot()).rollSources).toEqual([rollSource])
    expect((await joDatabase.getSnapshot()).photoAssets.map((asset) => asset.providerFileId))
      .toEqual(['jpeg-1', 'tiff-1', 'raw-1'])
    expect((await otherDatabase.getSnapshot()).rollSources).toEqual([])
    expect((await otherDatabase.getSnapshot()).photoAssets).toEqual([])
  })
})
