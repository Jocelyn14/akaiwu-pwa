import 'fake-indexeddb/auto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Photo, Roll } from '../domain/types'
import { ArchiveDatabase } from './archive-database'
import { createSupabaseMutationSender, flushQueuedMutations, SupabaseRemoteArchive } from './cloud-sync'

const databases: ArchiveDatabase[] = []

function databaseWithOwner() {
  const database = new ArchiveDatabase(`cloud-sync-${crypto.randomUUID()}`, 'jo')
  databases.push(database)
  return database
}

const roll = {
  id: 'roll-1', ownerId: 'jo', code: 'FI-001', title: '雨后街行', filmStock: 'Portra 400',
  format: '35mm', iso: 400, shotFrom: '', shotTo: '', location: '', camera: '', lens: '',
  developmentDate: '', developmentProcess: 'C-41', scanDate: '', scanMethod: 'Noritsu',
  lab: '', sourceLocation: '', notes: '', importStatus: 'ready', createdAt: '', updatedAt: '', deletedAt: null
} satisfies Roll

const photo = {
  id: 'photo-1', ownerId: 'jo', rollId: 'roll-1', frameNumber: '01', originalFilename: '01.jpg',
  previewUrl: '/01.jpg', favorite: false, caption: '', notes: '', position: 1, tagIds: [],
  createdAt: '', updatedAt: '', deletedAt: null
} satisfies Photo

function supabaseWithTables(
  tables: Record<string, unknown[]>,
  signedUrls: Record<string, string> = {},
  queriedTables: string[] = [],
  signedPreviewPaths: string[] = [],
  tableErrors: Record<string, Error> = {},
  signingError: Error | null = null,
  pageErrors: Record<string, Record<number, Error>> = {},
  pageRequests: Array<{ table: string; from: number; to: number }> = []
): SupabaseClient {
  return {
    from(table: string) {
      queriedTables.push(table)
      return {
        select() {
          let data = tables[table] ?? []
          const ordering: Array<{ column: string; ascending: boolean }> = []
          let range: { from: number; to: number } | null = null
          const query = {
            eq(column: string, value: unknown) {
              data = data.filter((row) => (row as Record<string, unknown>)[column] === value)
              return query
            },
            gt(column: string, value: string) {
              data = data.filter((row) => String((row as Record<string, unknown>)[column]) > value)
              return query
            },
            order(column: string, options?: { ascending?: boolean }) {
              ordering.push({ column, ascending: options?.ascending !== false })
              return query
            },
            range(from: number, to: number) {
              range = { from, to }
              pageRequests.push({ table, from, to })
              return query
            },
            then<TResult1 = unknown, TResult2 = never>(
              onfulfilled?: ((value: unknown) => TResult1 | PromiseLike<TResult1>) | null,
              onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
            ) {
              const ordered = [...data].sort((left, right) => {
                for (const { column, ascending } of ordering) {
                  const comparison = String((left as Record<string, unknown>)[column] ?? '')
                    .localeCompare(String((right as Record<string, unknown>)[column] ?? ''))
                  if (comparison !== 0) return ascending ? comparison : -comparison
                }
                return 0
              })
              const page = range ? ordered.slice(range.from, range.to + 1) : ordered
              const error = (range ? pageErrors[table]?.[range.from] : undefined) ?? tableErrors[table] ?? null
              const result = { data: page, error, count: page.length, status: 200, statusText: 'OK' }
              return Promise.resolve(result).then(onfulfilled, onrejected)
            }
          }
          return query
        }
      }
    },
    storage: {
      from() {
        return {
          createSignedUrls(paths: string[]) {
            signedPreviewPaths.push(...paths)
            return Promise.resolve({
              data: paths.flatMap((path) => signedUrls[path] ? [{ path, signedUrl: signedUrls[path] }] : []),
              error: signingError
            })
          }
        }
      }
    }
  } as unknown as SupabaseClient
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((database) => database.destroy()))
})

describe('flushQueuedMutations', () => {
  it('clears every raw intent captured behind an acknowledged compacted winner', async () => {
    const database = databaseWithOwner()
    await database.saveRoll(roll, [photo])
    await database.setFavorite(photo.id, true, 1)
    await database.setFavorite(photo.id, false, 2)
    const send = vi.fn().mockResolvedValue(undefined)

    const count = await flushQueuedMutations(database, send)

    expect(count).toBe(1)
    expect(send).toHaveBeenCalledWith([
      expect.objectContaining({ type: 'favorite.set', value: false })
    ])
    expect(await database.getQueuedMutations()).toEqual([])
    expect((await database.getQueuedMutationBatch()).rawMutationIds).toEqual([])
  })

  it('keeps every raw intent queued when the backend request fails', async () => {
    const database = databaseWithOwner()
    await database.saveRoll(roll, [photo])
    await database.setFavorite(photo.id, true, 1)
    await database.setFavorite(photo.id, false, 2)

    await expect(flushQueuedMutations(database, async () => { throw new Error('offline') })).rejects.toThrow('offline')
    expect(await database.getQueuedMutations()).toMatchObject([{ value: false }])
    expect((await database.getQueuedMutationBatch()).rawMutationIds).toHaveLength(2)
  })

  it('leaves a mutation appended during send for the trailing drain', async () => {
    const database = databaseWithOwner()
    await database.saveRoll(roll, [photo])
    await database.setFavorite(photo.id, true, 1)
    await database.setFavorite(photo.id, false, 2)
    const send = vi.fn(async () => {
      await database.setFavorite(photo.id, true, 3)
    })

    await expect(flushQueuedMutations(database, send)).resolves.toBe(1)

    expect(send).toHaveBeenCalledWith([
      expect.objectContaining({ type: 'favorite.set', value: false })
    ])
    expect(await database.getQueuedMutations()).toMatchObject([{ value: true, createdAt: 3 }])
    expect((await database.getQueuedMutationBatch()).rawMutationIds).toHaveLength(1)
  })

  it('does not call the backend for an empty captured batch', async () => {
    const database = databaseWithOwner()
    const send = vi.fn().mockResolvedValue(undefined)

    await expect(flushQueuedMutations(database, send)).resolves.toBe(0)

    expect(send).not.toHaveBeenCalled()
  })

  it('sends a queued tag definition before assigning it to a photo', async () => {
    const database = databaseWithOwner()
    const tag = { id: 'tag-new', ownerId: 'jo', name: '夜雨', color: '#e33c2f' }
    await database.saveRoll(roll, [photo])
    await database.createAndAssignTag(photo.id, tag, 10)
    const send = vi.fn().mockResolvedValue(undefined)

    await flushQueuedMutations(database, send)

    expect(send).toHaveBeenCalledWith([
      expect.objectContaining({ type: 'tag.upsert', entityId: tag.id, name: '夜雨' }),
      expect.objectContaining({ type: 'tag.add', entityId: photo.id, tagId: tag.id })
    ])
  })

  it('flushes the final owned caption and notes mutation through the photo RPC', async () => {
    const database = databaseWithOwner()
    await database.saveRoll(roll, [photo])
    await database.setPhotoDetails(photo.id, '雨夜', '投稿备注', 10)
    const send = vi.fn().mockResolvedValue(undefined)

    await flushQueuedMutations(database, send)

    expect(send).toHaveBeenCalledWith([
      expect.objectContaining({ type: 'photo.details.set', ownerId: 'jo', caption: '雨夜', notes: '投稿备注' })
    ])
    expect(await database.getQueuedMutations()).toEqual([])
  })

  it('sends a collection definition before its final ordered membership', async () => {
    const calls: Array<{ kind: string; value: unknown }> = []
    const client = {
      from(table: string) {
        return {
          async upsert(value: unknown) {
            calls.push({ kind: `upsert:${table}`, value })
            return { error: null }
          }
        }
      },
      async rpc(name: string, value: unknown) {
        calls.push({ kind: `rpc:${name}`, value })
        return { error: null }
      }
    } as unknown as SupabaseClient
    const mutation = {
      id: 'mutation-1', ownerId: 'jo', entityId: 'collection-1', type: 'collection.upsert' as const,
      name: '年度候选', notes: '', photoIds: ['photo-2', 'photo-1'],
      collectionCreatedAt: '2026-08-13T10:00:00.000Z', updatedAt: '2026-08-27T10:00:00.000Z', createdAt: 1
    }

    await createSupabaseMutationSender(client)([mutation])

    expect(calls).toEqual([{
      kind: 'upsert:collections',
      value: {
        id: 'collection-1', user_id: 'jo', name: '年度候选', notes: '',
        created_at: '2026-08-13T10:00:00.000Z', updated_at: '2026-08-27T10:00:00.000Z'
      }
    }, {
      kind: 'rpc:save_collection_order',
      value: { p_collection_id: 'collection-1', p_photo_ids: ['photo-2', 'photo-1'] }
    }])
  })
})

describe('SupabaseRemoteArchive', () => {
  it('updates only the owned roll metadata row', async () => {
    const calls: unknown[] = []
    const query = {
      eq(column: string, value: unknown) {
        calls.push({ column, value })
        return query
      },
      then(resolve: (value: unknown) => unknown) {
        return Promise.resolve({ error: null }).then(resolve)
      }
    }
    const client = {
      from(table: string) {
        return {
          update(value: unknown) {
            calls.push({ table, value })
            return query
          }
        }
      }
    } as unknown as SupabaseClient
    const updated = { ...roll, title: '哈尔滨冬日', scanMethod: 'Frontier', updatedAt: '2026-08-28T09:00:00Z' }

    await new SupabaseRemoteArchive(client).updateRoll(updated)

    expect(calls).toEqual([
      { table: 'rolls', value: expect.objectContaining({ title: '哈尔滨冬日', scan_method: 'Frontier' }) },
      { column: 'id', value: roll.id },
      { column: 'user_id', value: roll.ownerId }
    ])
    expect(calls[0]).not.toEqual(expect.objectContaining({ value: expect.objectContaining({ id: expect.anything(), user_id: expect.anything() }) }))
  })

  it('loads every deterministic snapshot page beyond the PostgREST row cap', async () => {
    const pageRequests: Array<{ table: string; from: number; to: number }> = []
    const photos = Array.from({ length: 1001 }, (_, index) => {
      const frame = String(1001 - index).padStart(4, '0')
      return {
        id: `photo-${frame}`, user_id: 'jo', roll_id: 'roll-1', frame_number: frame,
        original_filename: `${frame}.jpg`, preview_path: '', favorite: false, caption: '', notes: '',
        position: Number(frame), created_at: '', updated_at: '', deleted_at: null
      }
    })
    const archive = new SupabaseRemoteArchive(supabaseWithTables({
      rolls: [{
        id: 'roll-1', user_id: 'jo', code: 'FI-001', title: 'Long roll', film_stock: 'HP5',
        format: '35mm', iso: 400, shot_from: null, shot_to: null, location: '', camera: '', lens: '',
        development_date: null, development_process: 'B&W', scan_date: null, scan_method: '', lab: '',
        source_location: '', notes: '', import_status: 'ready', created_at: '', updated_at: '', deleted_at: null
      }],
      photos
    }, {}, [], [], {}, null, {}, pageRequests))

    const snapshot = await archive.loadSnapshot('jo')

    expect(snapshot.photos).toHaveLength(1001)
    expect(snapshot.photos[0]?.id).toBe('photo-0001')
    expect(snapshot.photos.at(-1)?.id).toBe('photo-1001')
    expect(pageRequests.filter((request) => request.table === 'photos')).toEqual([
      { table: 'photos', from: 0, to: 999 },
      { table: 'photos', from: 1000, to: 1999 }
    ])
  })

  it('rejects a mid-page failure before a caller can replace its local cache', async () => {
    const database = databaseWithOwner()
    await database.saveRoll(roll, [photo])
    const pageFailure = new Error('second page failed')
    const photos = Array.from({ length: 1000 }, (_, index) => ({
      id: `remote-${String(index).padStart(4, '0')}`, user_id: 'jo', roll_id: 'remote-roll',
      frame_number: String(index), original_filename: `${index}.jpg`, preview_path: '', favorite: false,
      caption: '', notes: '', position: index, created_at: '', updated_at: '', deleted_at: null
    }))
    const archive = new SupabaseRemoteArchive(supabaseWithTables({
      rolls: [{
        id: 'remote-roll', user_id: 'jo', code: 'FI-002', title: 'Remote', film_stock: 'HP5',
        format: '35mm', iso: 400, shot_from: null, shot_to: null, location: '', camera: '', lens: '',
        development_date: null, development_process: 'B&W', scan_date: null, scan_method: '', lab: '',
        source_location: '', notes: '', import_status: 'ready', created_at: '', updated_at: '', deleted_at: null
      }],
      photos
    }, {}, [], [], {}, null, { photos: { 1000: pageFailure } }))

    await expect((async () => {
      const snapshot = await archive.loadSnapshot('jo')
      await database.replaceSnapshot(snapshot)
    })()).rejects.toBe(pageFailure)

    expect((await database.getSnapshot()).rolls.map((item) => item.id)).toEqual([roll.id])
    expect((await database.getSnapshot()).photos.map((item) => item.id)).toEqual([photo.id])
  })

  it('keeps a resumable local draft when the authenticated cloud snapshot is empty', async () => {
    const database = databaseWithOwner()
    const draft = { ...roll, importStatus: 'draft' as const }
    await database.saveRoll(draft, [photo])
    const archive = new SupabaseRemoteArchive(supabaseWithTables({}))

    await database.replaceSnapshot(await archive.loadSnapshot('jo'))

    expect((await database.getSnapshot()).rolls).toEqual([draft])
    expect((await database.getSnapshot()).photos).toEqual([photo])
  })

  it('propagates owner query and preview signing failures', async () => {
    const queryError = new Error('query failed')
    await expect(new SupabaseRemoteArchive(supabaseWithTables(
      {}, {}, [], [], { rolls: queryError }
    )).loadSnapshot('jo')).rejects.toBe(queryError)

    const signingError = new Error('signing failed')
    const tables = {
      rolls: [{
        id: 'roll-1', user_id: 'jo', code: 'FI-001', title: 'Owner roll', film_stock: 'HP5',
        format: '35mm', iso: 400, shot_from: null, shot_to: null, location: '', camera: '', lens: '',
        development_date: null, development_process: 'B&W', scan_date: null, scan_method: '', lab: '',
        source_location: '', notes: '', import_status: 'ready', created_at: '', updated_at: '', deleted_at: null
      }],
      photos: [{
        id: 'photo-1', user_id: 'jo', roll_id: 'roll-1', frame_number: '01', original_filename: '01.jpg',
        preview_path: 'jo/roll-1/photo-1.jpg', favorite: false, caption: '', notes: '', position: 1,
        created_at: '', updated_at: '', deleted_at: null
      }]
    }
    await expect(new SupabaseRemoteArchive(supabaseWithTables(
      tables, {}, [], [], {}, signingError
    )).loadSnapshot('jo')).rejects.toBe(signingError)
  })

  it('hydrates a remote photo without a preview path so its failed asset remains visible', async () => {
    const signedPreviewPaths: string[] = []
    const archive = new SupabaseRemoteArchive(supabaseWithTables({
      rolls: [{
        id: 'roll-1', user_id: 'jo', code: 'FI-001', title: 'RAW only', film_stock: 'HP5',
        format: '35mm', iso: 400, shot_from: null, shot_to: null, location: '', camera: '', lens: '',
        development_date: null, development_process: 'B&W', scan_date: null, scan_method: '', lab: '',
        source_location: '', notes: '', import_status: 'ready', created_at: '', updated_at: '', deleted_at: null
      }],
      photos: [{
        id: 'photo-no-preview', user_id: 'jo', roll_id: 'roll-1', frame_number: '01', original_filename: '01.ARW',
        preview_path: '', favorite: false, caption: '', notes: '', position: 1,
        created_at: '', updated_at: '', deleted_at: null
      }],
      cloud_connections: [{
        id: 'connection-1', user_id: 'jo', provider: 'baidu', account_label: 'Jo', status: 'connected',
        granted_scopes: ['netdisk'], last_synced_at: null, created_at: '', updated_at: ''
      }],
      roll_sources: [{
        roll_id: 'roll-1', user_id: 'jo', connection_id: 'connection-1', provider: 'baidu', folder_id: 'folder-1',
        folder_path: '/RAW', folder_web_url: null, recursive: true, sync_status: 'error', last_synced_at: null
      }],
      photo_assets: [{
        id: 'asset-1', user_id: 'jo', photo_id: 'photo-no-preview', connection_id: 'connection-1',
        provider_file_id: 'raw-1', filename: '01.ARW', relative_path: '01.ARW', extension: '.arw',
        mime_type: 'image/x-sony-arw', asset_role: 'raw', size_bytes: 10, remote_modified_at: '',
        remote_revision: 'r1', web_url: null, source_status: 'unreadable', preview_status: 'failed',
        preview_error: 'RAW 解码失败', missing_since: null
      }]
    }, {}, [], signedPreviewPaths))

    const snapshot = await archive.loadSnapshot('jo')

    expect(snapshot.photos).toEqual([expect.objectContaining({
      id: 'photo-no-preview', previewUrl: ''
    })])
    expect(snapshot.photoAssets).toEqual([expect.objectContaining({
      photoId: 'photo-no-preview', previewStatus: 'failed', previewError: 'RAW 解码失败'
    })])
    expect(signedPreviewPaths).toEqual([])
  })

  it('hydrates a complete owner snapshot, keeps signed previews, and drops foreign source rows', async () => {
    const queriedTables: string[] = []
    const signedPreviewPaths: string[] = []
    const now = vi.fn()
      .mockReturnValueOnce(Date.parse('2026-08-27T00:00:00.000Z'))
      .mockReturnValueOnce(Date.parse('2026-08-27T00:00:02.000Z'))
    const archive = new SupabaseRemoteArchive(supabaseWithTables({
      rolls: [{
        id: 'roll-1', user_id: 'jo', code: 'FI-001', title: '雨后街行', film_stock: 'Portra 400',
        format: '35mm', iso: 400, shot_from: null, shot_to: null, location: '上海', camera: 'Leica M6',
        lens: '35mm', development_date: null, development_process: 'C-41', scan_date: null,
        scan_method: 'Noritsu', lab: '', source_location: '', notes: '', import_status: 'ready',
        created_at: '2026-08-25T09:00:00Z', updated_at: '2026-08-25T12:00:00Z', deleted_at: null
      }, {
        id: 'roll-local', user_id: 'jo', code: 'LOCAL', title: 'Local', film_stock: 'HP5',
        format: '35mm', iso: 400, shot_from: null, shot_to: null, location: '', camera: '', lens: '',
        development_date: null, development_process: 'B&W', scan_date: null, scan_method: '', lab: '',
        source_location: '', notes: '', import_status: 'ready', created_at: '', updated_at: '', deleted_at: null
      }, {
        id: 'roll-other', user_id: 'other', code: 'OTHER', title: 'Other', film_stock: 'HP5',
        format: '35mm', iso: 400, shot_from: null, shot_to: null, location: '', camera: '', lens: '',
        development_date: null, development_process: 'B&W', scan_date: null, scan_method: '', lab: '',
        source_location: '', notes: '', import_status: 'ready', created_at: '', updated_at: '', deleted_at: null
      }],
      photos: [{
        id: 'photo-1', user_id: 'jo', roll_id: 'roll-1', frame_number: '01', original_filename: 'frame-01.jpg',
        preview_path: 'jo/roll-1/photo-1.jpg', favorite: true, caption: '雨夜', notes: '', position: 1,
        created_at: '2026-08-25T09:00:00Z', updated_at: '2026-08-25T12:00:00Z', deleted_at: null
      }, {
        id: 'photo-spoofed-roll', user_id: 'jo', roll_id: 'roll-other', frame_number: '02', original_filename: 'bad.jpg',
        preview_path: 'jo/roll-1/bad-parent.jpg', favorite: false, caption: '', notes: '', position: 2,
        created_at: '', updated_at: '', deleted_at: null
      }, {
        id: 'photo-foreign-preview', user_id: 'jo', roll_id: 'roll-1', frame_number: '03', original_filename: 'foreign.jpg',
        preview_path: 'jo-other/roll-1/foreign.jpg', favorite: false, caption: '', notes: '', position: 3,
        created_at: '', updated_at: '', deleted_at: null
      }, {
        id: 'photo-traversal-preview', user_id: 'jo', roll_id: 'roll-1', frame_number: '04', original_filename: 'traversal.jpg',
        preview_path: 'jo/../other/private.jpg', favorite: false, caption: '', notes: '', position: 4,
        created_at: '', updated_at: '', deleted_at: null
      }, {
        id: 'photo-other', user_id: 'other', roll_id: 'roll-other', frame_number: '01', original_filename: 'other.jpg',
        preview_path: 'other/roll-other/photo-other.jpg', favorite: false, caption: '', notes: '', position: 1,
        created_at: '', updated_at: '', deleted_at: null
      }],
      tags: [
        { id: 'tag-1', user_id: 'jo', name: '街头', color: '#e33c2f' },
        { id: 'tag-other', user_id: 'other', name: '私有标签', color: '#000000' }
      ],
      photo_tags: [
        { user_id: 'jo', photo_id: 'photo-1', tag_id: 'tag-1' },
        { user_id: 'jo', photo_id: 'photo-1', tag_id: 'tag-other' },
        { user_id: 'jo', photo_id: 'photo-other', tag_id: 'tag-1' },
        { user_id: 'other', photo_id: 'photo-other', tag_id: 'tag-other' }
      ],
      collections: [{
        id: 'collection-1', user_id: 'jo', name: '候选', notes: '',
        created_at: '2026-08-25T09:00:00Z', updated_at: '2026-08-25T12:00:00Z'
      }, {
        id: 'collection-other', user_id: 'other', name: 'Other', notes: '', created_at: '', updated_at: ''
      }],
      collection_photos: [
        { user_id: 'jo', collection_id: 'collection-1', photo_id: 'photo-1', position: 1 },
        { user_id: 'jo', collection_id: 'collection-1', photo_id: 'photo-other', position: 2 },
        { user_id: 'jo', collection_id: 'collection-other', photo_id: 'photo-1', position: 1 },
        { user_id: 'other', collection_id: 'collection-other', photo_id: 'photo-other', position: 1 }
      ],
      cloud_connections: [{
        id: 'connection-1', user_id: 'jo', provider: 'baidu', account_label: 'Jo 的百度网盘',
        status: 'connected', granted_scopes: ['basic', 'netdisk'], last_synced_at: '2026-08-25T12:00:00Z',
        created_at: '2026-08-25T09:00:00Z', updated_at: '2026-08-25T12:00:00Z'
      }, {
        id: 'connection-other', user_id: 'other', provider: 'baidu', account_label: 'Other',
        status: 'connected', granted_scopes: [], last_synced_at: null, created_at: '', updated_at: ''
      }],
      roll_sources: [{
        roll_id: 'roll-1', user_id: 'jo', connection_id: 'connection-1', provider: 'baidu',
        folder_id: 'folder-1', folder_path: '/Film/Shanghai', folder_web_url: 'https://pan.baidu.com/s/folder-1',
        recursive: true, sync_status: 'idle', last_synced_at: '2026-08-25T12:00:00Z'
      }, {
        roll_id: 'roll-other', user_id: 'jo', connection_id: 'connection-1', provider: 'baidu',
        folder_id: 'spoofed-roll', folder_path: '/Spoofed roll', folder_web_url: null,
        recursive: true, sync_status: 'idle', last_synced_at: null
      }, {
        roll_id: 'roll-1', user_id: 'jo', connection_id: 'connection-other', provider: 'baidu',
        folder_id: 'spoofed-connection', folder_path: '/Spoofed connection', folder_web_url: null,
        recursive: true, sync_status: 'idle', last_synced_at: null
      }, {
        roll_id: 'roll-other', user_id: 'other', connection_id: 'connection-other', provider: 'baidu',
        folder_id: 'folder-other', folder_path: '/Other', folder_web_url: null,
        recursive: true, sync_status: 'idle', last_synced_at: null
      }],
      photo_assets: [{
        id: 'asset-1', user_id: 'jo', photo_id: 'photo-1', connection_id: 'connection-1',
        provider_file_id: 'jpeg-1', filename: 'frame-01.jpg', relative_path: 'frame-01.jpg',
        extension: '.jpg', mime_type: 'image/jpeg', asset_role: 'preview', size_bytes: 1024,
        remote_modified_at: '2026-08-25T10:00:00Z', remote_revision: 'revision-1',
        web_url: 'https://pan.baidu.com/s/jpeg-1', source_status: 'missing', preview_status: 'ready',
        preview_error: '', missing_since: '2026-08-26T10:00:00Z'
      }, {
        id: 'asset-spoofed-photo', user_id: 'jo', photo_id: 'photo-other', connection_id: 'connection-1',
        provider_file_id: 'spoofed-photo', filename: 'private.jpg', relative_path: 'private.jpg',
        extension: '.jpg', mime_type: 'image/jpeg', asset_role: 'preview', size_bytes: 1,
        remote_modified_at: '', remote_revision: 'bad', web_url: null, source_status: 'active',
        preview_status: 'ready', preview_error: '', missing_since: null
      }, {
        id: 'asset-spoofed-connection', user_id: 'jo', photo_id: 'photo-1', connection_id: 'connection-other',
        provider_file_id: 'spoofed-connection', filename: 'private.jpg', relative_path: 'private.jpg',
        extension: '.jpg', mime_type: 'image/jpeg', asset_role: 'preview', size_bytes: 1,
        remote_modified_at: '', remote_revision: 'bad', web_url: null, source_status: 'active',
        preview_status: 'ready', preview_error: '', missing_since: null
      }, {
        id: 'asset-other', user_id: 'other', photo_id: 'photo-other', connection_id: 'connection-other',
        provider_file_id: 'private-file', filename: 'private.jpg', relative_path: 'private.jpg',
        extension: '.jpg', mime_type: 'image/jpeg', asset_role: 'preview', size_bytes: 1,
        remote_modified_at: '2026-08-25T10:00:00Z', remote_revision: 'private-revision',
        web_url: null, source_status: 'active', preview_status: 'ready', preview_error: '', missing_since: null
      }],
      sync_runs: [{
        id: 'sync-current', user_id: 'jo', roll_id: 'roll-1', status: 'planned',
        diff_json: { added: [], updated: [], restored: [], missingAssetIds: ['asset-1'], conflicts: [] },
        expires_at: '2099-08-27T12:00:00Z', created_at: '2026-08-26T12:00:00Z', completed_at: null
      }, {
        id: 'sync-expired-during-read', user_id: 'jo', roll_id: 'roll-1', status: 'planned',
        diff_json: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] },
        expires_at: '2026-08-27T00:00:01.000Z', created_at: '2026-08-26T12:00:00Z', completed_at: null
      }, {
        id: 'sync-without-source', user_id: 'jo', roll_id: 'roll-local', status: 'planned',
        diff_json: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] },
        expires_at: '2099-08-27T12:00:00Z', created_at: '2026-08-26T12:00:00Z', completed_at: null
      }, {
        id: 'sync-spoofed-roll', user_id: 'jo', roll_id: 'roll-other', status: 'planned',
        diff_json: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] },
        expires_at: '2099-08-27T12:00:00Z', created_at: '2026-08-26T12:00:00Z', completed_at: null
      }, {
        id: 'sync-expired', user_id: 'jo', roll_id: 'roll-1', status: 'planned',
        diff_json: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] },
        expires_at: '2000-01-01T00:00:00Z', created_at: '1999-12-31T00:00:00Z', completed_at: null
      }, {
        id: 'sync-completed', user_id: 'jo', roll_id: 'roll-1', status: 'completed',
        diff_json: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] },
        expires_at: '2099-08-28T12:00:00Z', created_at: '2026-08-27T12:00:00Z', completed_at: '2026-08-27T12:01:00Z'
      }, {
        id: 'sync-other', user_id: 'other', roll_id: 'roll-other', status: 'planned',
        diff_json: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] },
        expires_at: '2099-08-27T12:00:00Z', created_at: '2026-08-26T12:00:00Z', completed_at: null
      }]
    }, { 'jo/roll-1/photo-1.jpg': 'https://signed.example/jo-photo' }, queriedTables, signedPreviewPaths), now)

    const snapshot = await archive.loadSnapshot('jo')

    expect(snapshot.rolls.map((item) => item.id)).toEqual(['roll-1', 'roll-local'])
    expect(snapshot.photos).toEqual([expect.objectContaining({
      id: 'photo-1', previewUrl: 'https://signed.example/jo-photo', tagIds: ['tag-1']
    })])
    expect(snapshot.tags.map((item) => item.id)).toEqual(['tag-1'])
    expect(snapshot.collections).toEqual([expect.objectContaining({
      id: 'collection-1', photoIds: ['photo-1']
    })])

    expect(snapshot.cloudConnections).toEqual([{
      id: 'connection-1', ownerId: 'jo', provider: 'baidu', accountLabel: 'Jo 的百度网盘',
      status: 'connected', grantedScopes: ['basic', 'netdisk'], lastSyncedAt: '2026-08-25T12:00:00Z',
      createdAt: '2026-08-25T09:00:00Z', updatedAt: '2026-08-25T12:00:00Z'
    }])
    expect(snapshot.rollSources).toEqual([{
      rollId: 'roll-1', ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu',
      folderId: 'folder-1', folderPath: '/Film/Shanghai', folderWebUrl: 'https://pan.baidu.com/s/folder-1',
      recursive: true, syncStatus: 'idle', lastSyncedAt: '2026-08-25T12:00:00Z'
    }])
    expect(snapshot.photoAssets).toEqual([{
      id: 'asset-1', ownerId: 'jo', photoId: 'photo-1', connectionId: 'connection-1',
      providerFileId: 'jpeg-1', filename: 'frame-01.jpg', relativePath: 'frame-01.jpg',
      extension: '.jpg', mimeType: 'image/jpeg', assetRole: 'preview', sizeBytes: 1024,
      remoteModifiedAt: '2026-08-25T10:00:00Z', remoteRevision: 'revision-1',
      webUrl: 'https://pan.baidu.com/s/jpeg-1', sourceStatus: 'missing', previewStatus: 'ready',
      previewError: '', missingSince: '2026-08-26T10:00:00Z'
    }])
    expect(snapshot.syncRuns.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: 'sync-completed', status: 'completed' }
    ])
    expect(signedPreviewPaths).toEqual(['jo/roll-1/photo-1.jpg'])
    expect(queriedTables).toEqual([
      'rolls', 'photos', 'tags', 'photo_tags', 'collections', 'collection_photos',
      'cloud_connections', 'roll_sources', 'photo_assets', 'sync_runs'
    ])
  })

  it('keeps a latest failed draft run and breaks equal timestamps by ordered id', async () => {
    const emptyDiff = { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] }
    const archive = new SupabaseRemoteArchive(supabaseWithTables({
      rolls: [{
        id: 'roll-1', user_id: 'jo', code: 'FI-001', title: 'Draft', film_stock: 'HP5', format: '35mm',
        iso: 400, shot_from: null, shot_to: null, location: '', camera: '', lens: '', development_date: null,
        development_process: 'B&W', scan_date: null, scan_method: '', lab: '', source_location: '', notes: '',
        import_status: 'draft', created_at: '', updated_at: '', deleted_at: null
      }],
      cloud_connections: [{
        id: 'connection-1', user_id: 'jo', provider: 'baidu', account_label: 'Jo', status: 'connected',
        granted_scopes: [], last_synced_at: null, created_at: '', updated_at: ''
      }],
      roll_sources: [{
        roll_id: 'roll-1', user_id: 'jo', connection_id: 'connection-1', provider: 'baidu', folder_id: 'folder-1',
        folder_path: '/Film', folder_web_url: null, recursive: true, sync_status: 'error', last_synced_at: null
      }],
      sync_runs: [{
        id: 'run-a', user_id: 'jo', roll_id: 'roll-1', status: 'expired', diff_json: emptyDiff,
        expires_at: '2000-01-01T00:00:00Z', created_at: '2026-08-27T12:00:00Z', completed_at: null
      }, {
        id: 'run-z', user_id: 'jo', roll_id: 'roll-1', status: 'failed', diff_json: emptyDiff,
        expires_at: '2099-01-01T00:00:00Z', created_at: '2026-08-27T12:00:00Z', completed_at: null
      }]
    }))

    const snapshot = await archive.loadSnapshot('jo')

    expect(snapshot.syncRuns).toEqual([expect.objectContaining({ id: 'run-z', status: 'failed' })])
  })
})
