import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { CloudConnection, PhotoAsset, RollSource, SyncRun } from '@frame-index/baidu-contracts'
import type { ArchiveSnapshot, Collection, Photo, QueuedMutation, Roll, Tag } from '../domain/types'
import type { ArchiveDatabase } from './archive-database'

export type MutationSender = (mutations: readonly QueuedMutation[]) => Promise<void>

export async function flushQueuedMutations(
  database: ArchiveDatabase,
  send: MutationSender
): Promise<number> {
  const { mutations, rawMutationIds } = await database.getQueuedMutationBatch()
  if (!mutations.length) return 0
  await send(mutations)
  await database.clearQueuedMutations(rawMutationIds)
  return mutations.length
}

export function createConfiguredSupabaseClient(): SupabaseClient | null {
  const url = import.meta.env.VITE_SUPABASE_URL
  const publicKey = import.meta.env.VITE_SUPABASE_ANON_KEY
  if (!url || !publicKey) return null
  return createClient(url, publicKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  })
}

export function createSupabaseMutationSender(client: SupabaseClient): MutationSender {
  return async (mutations) => {
    const photoMutations = mutations.filter((mutation) => mutation.type !== 'collection.upsert')
    if (photoMutations.length) {
      const { error } = await client.rpc('apply_photo_mutations', { p_mutations: photoMutations })
      if (error) throw error
    }
    for (const mutation of mutations) {
      if (mutation.type !== 'collection.upsert') continue
      const { error: collectionError } = await client.from('collections').upsert({
        id: mutation.entityId,
        user_id: mutation.ownerId,
        name: mutation.name,
        notes: mutation.notes,
        created_at: mutation.collectionCreatedAt,
        updated_at: mutation.updatedAt
      })
      if (collectionError) throw collectionError
      const { error: orderError } = await client.rpc('save_collection_order', {
        p_collection_id: mutation.entityId,
        p_photo_ids: [...mutation.photoIds]
      })
      if (orderError) throw orderError
    }
  }
}

function rollRow(roll: Roll) {
  return {
    id: roll.id,
    user_id: roll.ownerId,
    code: roll.code,
    title: roll.title,
    film_stock: roll.filmStock,
    format: roll.format,
    iso: roll.iso,
    shot_from: roll.shotFrom || null,
    shot_to: roll.shotTo || null,
    location: roll.location,
    camera: roll.camera,
    lens: roll.lens,
    development_date: roll.developmentDate || null,
    development_process: roll.developmentProcess,
    scan_date: roll.scanDate || null,
    scan_method: roll.scanMethod,
    lab: roll.lab,
    source_location: roll.sourceLocation,
    notes: roll.notes,
    import_status: roll.importStatus,
    created_at: roll.createdAt,
    updated_at: roll.updatedAt,
    deleted_at: roll.deletedAt
  }
}

function photoRow(photo: Photo, previewPath: string) {
  return {
    id: photo.id,
    user_id: photo.ownerId,
    roll_id: photo.rollId,
    frame_number: photo.frameNumber,
    original_filename: photo.originalFilename,
    preview_path: previewPath,
    favorite: photo.favorite,
    caption: photo.caption,
    notes: photo.notes,
    position: photo.position,
    created_at: photo.createdAt,
    updated_at: photo.updatedAt,
    deleted_at: photo.deletedAt
  }
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [header, encoded] = dataUrl.split(',', 2)
  if (!header || !encoded) throw new Error('预览图数据无效。')
  const mime = header.match(/^data:([^;]+)/)?.[1] ?? 'image/jpeg'
  const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
  return new Blob([bytes], { type: mime })
}

export async function publishDraftRoll(
  client: SupabaseClient,
  roll: Roll,
  photos: readonly Photo[]
): Promise<void> {
  const draft = { ...roll, importStatus: 'draft' as const }
  const { error: rollError } = await client.from('rolls').upsert(rollRow(draft))
  if (rollError) throw rollError

  for (const photo of photos) {
    const previewPath = `${roll.ownerId}/${roll.id}/${photo.id}.jpg`
    const { error: uploadError } = await client.storage
      .from('previews')
      .upload(previewPath, dataUrlToBlob(photo.previewUrl), {
        contentType: 'image/jpeg',
        upsert: true
      })
    if (uploadError) throw uploadError

    const { error: photoError } = await client.from('photos').upsert(photoRow(photo, previewPath))
    if (photoError) throw photoError
  }

  const { error: readyError } = await client.from('rolls').update({
    import_status: 'ready',
    updated_at: new Date().toISOString()
  }).eq('id', roll.id)
  if (readyError) throw readyError
}

interface RemoteRollRow {
  id: string; user_id: string; code: string; title: string; film_stock: string; format: Roll['format'];
  iso: number | null; shot_from: string | null; shot_to: string | null; location: string; camera: string;
  lens: string; development_date: string | null; development_process: string; scan_date: string | null;
  scan_method: string; lab: string; source_location: string; notes: string; import_status: Roll['importStatus'];
  created_at: string; updated_at: string; deleted_at: string | null
}

interface RemotePhotoRow {
  id: string; user_id: string; roll_id: string; frame_number: string; original_filename: string;
  preview_path: string; favorite: boolean; caption: string; notes: string; position: number;
  created_at: string; updated_at: string; deleted_at: string | null
}

interface RemoteTagRow { id: string; user_id: string; name: string; color: string }
interface RemotePhotoTagRow { user_id: string; photo_id: string; tag_id: string }
interface RemoteCollectionRow { id: string; user_id: string; name: string; notes: string; created_at: string; updated_at: string }
interface RemoteCollectionPhotoRow { user_id: string; collection_id: string; photo_id: string; position: number }
interface RemoteCloudConnectionRow {
  id: string; user_id: string; provider: CloudConnection['provider']; account_label: string;
  status: CloudConnection['status']; granted_scopes: string[]; last_synced_at: string | null;
  created_at: string; updated_at: string
}
interface RemoteRollSourceRow {
  roll_id: string; user_id: string; connection_id: string; provider: RollSource['provider']; folder_id: string;
  folder_path: string; folder_web_url: string | null; recursive: true; sync_status: RollSource['syncStatus'];
  last_synced_at: string | null
}
interface RemotePhotoAssetRow {
  id: string; user_id: string; photo_id: string; connection_id: string; provider_file_id: string;
  filename: string; relative_path: string; extension: string; mime_type: string; asset_role: PhotoAsset['assetRole'];
  size_bytes: number; remote_modified_at: string; remote_revision: string; web_url: string | null;
  source_status: PhotoAsset['sourceStatus']; preview_status: PhotoAsset['previewStatus'];
  preview_error: string; missing_since: string | null
}
interface RemoteSyncRunRow {
  id: string; user_id: string; roll_id: string; status: SyncRun['status']; diff_json: SyncRun['diff'];
  expires_at: string; created_at: string; completed_at: string | null
}

const SNAPSHOT_PAGE_SIZE = 1000

interface SnapshotPage<T> {
  data: T[] | null
  error: unknown
}

interface SnapshotQuery<T> extends PromiseLike<SnapshotPage<T>> {
  order(column: string, options: { ascending: boolean }): SnapshotQuery<T>
  range(from: number, to: number): PromiseLike<SnapshotPage<T>>
}

async function loadAllRows<T>(createQuery: () => SnapshotQuery<T>, orderBy: readonly string[]): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; ; from += SNAPSHOT_PAGE_SIZE) {
    let query = createQuery()
    for (const column of orderBy) query = query.order(column, { ascending: true })
    const page = await query.range(from, from + SNAPSHOT_PAGE_SIZE - 1)
    if (page.error) throw page.error
    const pageRows = page.data ?? []
    rows.push(...pageRows)
    if (pageRows.length < SNAPSHOT_PAGE_SIZE) return rows
  }
}

function isOwnedPreviewPath(path: string, ownerId: string): boolean {
  const segments = path.split('/')
  return segments.length > 1
    && segments[0] === ownerId
    && segments.slice(1).every((segment) => segment !== '' && segment !== '.' && segment !== '..')
}

export interface RemoteArchive {
  loadSnapshot(ownerId: string): Promise<ArchiveSnapshot>
  publishRoll(roll: Roll, photos: readonly Photo[]): Promise<void>
  updateRoll(roll: Roll): Promise<void>
  flushMutations(database: ArchiveDatabase): Promise<number>
  saveTag(tag: Tag): Promise<void>
  saveCollection(collection: Collection): Promise<void>
  saveCollectionOrder(collectionId: string, photoIds: readonly string[]): Promise<void>
  softDeleteRoll(rollId: string): Promise<void>
  restoreRoll(rollId: string): Promise<void>
}

export class SupabaseRemoteArchive implements RemoteArchive {
  constructor(
    private readonly client: SupabaseClient,
    private readonly now: () => number = Date.now
  ) {}

  async loadSnapshot(ownerId: string): Promise<ArchiveSnapshot> {
    const loadedAt = this.now()
    const [
      rollResult,
      photoResult,
      tagResult,
      photoTagResult,
      collectionResult,
      collectionPhotoResult,
      cloudConnectionResult,
      rollSourceResult,
      photoAssetResult,
      syncRunResult
    ] = await Promise.all([
      loadAllRows<RemoteRollRow>(() => this.client.from('rolls').select('*').eq('user_id', ownerId) as unknown as SnapshotQuery<RemoteRollRow>, ['id']),
      loadAllRows<RemotePhotoRow>(() => this.client.from('photos').select('*').eq('user_id', ownerId) as unknown as SnapshotQuery<RemotePhotoRow>, ['id']),
      loadAllRows<RemoteTagRow>(() => this.client.from('tags').select('id,user_id,name,color').eq('user_id', ownerId) as unknown as SnapshotQuery<RemoteTagRow>, ['id']),
      loadAllRows<RemotePhotoTagRow>(() => this.client.from('photo_tags').select('user_id,photo_id,tag_id').eq('user_id', ownerId) as unknown as SnapshotQuery<RemotePhotoTagRow>, ['photo_id', 'tag_id']),
      loadAllRows<RemoteCollectionRow>(() => this.client.from('collections').select('*').eq('user_id', ownerId) as unknown as SnapshotQuery<RemoteCollectionRow>, ['id']),
      loadAllRows<RemoteCollectionPhotoRow>(() => this.client.from('collection_photos').select('user_id,collection_id,photo_id,position').eq('user_id', ownerId) as unknown as SnapshotQuery<RemoteCollectionPhotoRow>, ['collection_id', 'position', 'photo_id']),
      loadAllRows<RemoteCloudConnectionRow>(() => this.client.from('cloud_connections').select('*').eq('user_id', ownerId) as unknown as SnapshotQuery<RemoteCloudConnectionRow>, ['id']),
      loadAllRows<RemoteRollSourceRow>(() => this.client.from('roll_sources').select('*').eq('user_id', ownerId) as unknown as SnapshotQuery<RemoteRollSourceRow>, ['roll_id']),
      loadAllRows<RemotePhotoAssetRow>(() => this.client.from('photo_assets').select('*').eq('user_id', ownerId) as unknown as SnapshotQuery<RemotePhotoAssetRow>, ['id']),
      loadAllRows<RemoteSyncRunRow>(() => this.client.from('sync_runs').select('*').eq('user_id', ownerId) as unknown as SnapshotQuery<RemoteSyncRunRow>, ['created_at', 'id'])
    ])

    const remoteRolls = rollResult.filter((row) => row.user_id === ownerId)
    const rollIds = new Set(remoteRolls.map((row) => row.id))
    const remotePhotos = photoResult.filter((row) =>
      row.user_id === ownerId
      && rollIds.has(row.roll_id)
      && (row.preview_path === '' || isOwnedPreviewPath(row.preview_path, ownerId))
    )
    const photoIds = new Set(remotePhotos.map((row) => row.id))
    const photosById = new Map(remotePhotos.map((row) => [row.id, row]))
    const remoteTags = tagResult.filter((row) => row.user_id === ownerId)
    const tagIds = new Set(remoteTags.map((row) => row.id))
    const remoteCollections = collectionResult.filter((row) => row.user_id === ownerId)
    const collectionIds = new Set(remoteCollections.map((row) => row.id))
    const remoteCloudConnections = cloudConnectionResult
      .filter((row) => row.user_id === ownerId)
    const connectionIds = new Set(remoteCloudConnections.map((row) => row.id))
    const remoteRollSources = rollSourceResult
      .filter((row) => row.user_id === ownerId && rollIds.has(row.roll_id) && connectionIds.has(row.connection_id))
    const sourceConnectionByRoll = new Map(remoteRollSources.map((row) => [row.roll_id, row.connection_id]))
    const remotePhotoAssets = photoAssetResult
      .filter((row) => {
        if (row.user_id !== ownerId || !photoIds.has(row.photo_id) || !connectionIds.has(row.connection_id)) return false
        const photo = photosById.get(row.photo_id)
        return photo !== undefined && sourceConnectionByRoll.get(photo.roll_id) === row.connection_id
      })
    const previewPaths = remotePhotos.map((photo) => photo.preview_path).filter((path) => path !== '')
    const signed = previewPaths.length
      ? await this.client.storage.from('previews').createSignedUrls(previewPaths, 7 * 24 * 60 * 60)
      : { data: [], error: null }
    if (signed.error) throw signed.error
    const signedUrls = new Map((signed.data ?? []).map((item) => [item.path, item.signedUrl]))
    const latestSyncRunByRoll = new Map<string, RemoteSyncRunRow>()
    for (const row of syncRunResult) {
      if (row.user_id !== ownerId || !sourceConnectionByRoll.has(row.roll_id)) continue
      const current = latestSyncRunByRoll.get(row.roll_id)
      if (!current || row.created_at > current.created_at || (row.created_at === current.created_at && row.id > current.id)) {
        latestSyncRunByRoll.set(row.roll_id, row)
      }
    }
    const remoteSyncRuns = [...latestSyncRunByRoll.values()].sort((left, right) => left.roll_id.localeCompare(right.roll_id))

    const tagsByPhoto = new Map<string, string[]>()
    for (const relation of photoTagResult) {
      if (relation.user_id !== ownerId || !photoIds.has(relation.photo_id) || !tagIds.has(relation.tag_id)) continue
      tagsByPhoto.set(relation.photo_id, [...(tagsByPhoto.get(relation.photo_id) ?? []), relation.tag_id])
    }
    const photosByCollection = new Map<string, RemoteCollectionPhotoRow[]>()
    for (const relation of collectionPhotoResult) {
      if (relation.user_id !== ownerId || !collectionIds.has(relation.collection_id) || !photoIds.has(relation.photo_id)) continue
      photosByCollection.set(relation.collection_id, [...(photosByCollection.get(relation.collection_id) ?? []), relation])
    }

    return {
      rolls: remoteRolls.map((row) => ({
        id: row.id, ownerId: row.user_id, code: row.code, title: row.title, filmStock: row.film_stock,
        format: row.format, iso: row.iso, shotFrom: row.shot_from ?? '', shotTo: row.shot_to ?? '',
        location: row.location, camera: row.camera, lens: row.lens, developmentDate: row.development_date ?? '',
        developmentProcess: row.development_process, scanDate: row.scan_date ?? '', scanMethod: row.scan_method,
        lab: row.lab, sourceLocation: row.source_location, notes: row.notes, importStatus: row.import_status,
        createdAt: row.created_at, updatedAt: row.updated_at, deletedAt: row.deleted_at
      })),
      photos: remotePhotos.map((row) => ({
        id: row.id, ownerId: row.user_id, rollId: row.roll_id, frameNumber: row.frame_number,
        originalFilename: row.original_filename, previewUrl: signedUrls.get(row.preview_path) ?? '',
        favorite: row.favorite, caption: row.caption, notes: row.notes, position: row.position,
        tagIds: tagsByPhoto.get(row.id) ?? [], createdAt: row.created_at, updatedAt: row.updated_at,
        deletedAt: row.deleted_at
      })),
      tags: remoteTags.map((row) => ({
        id: row.id, ownerId: row.user_id, name: row.name, color: row.color
      })),
      collections: remoteCollections.map((row) => ({
        id: row.id, ownerId: row.user_id, name: row.name, notes: row.notes,
        photoIds: (photosByCollection.get(row.id) ?? []).sort((left, right) => left.position - right.position).map((item) => item.photo_id),
        createdAt: row.created_at, updatedAt: row.updated_at
      })),
      cloudConnections: remoteCloudConnections.map((row) => ({
        id: row.id, ownerId: row.user_id, provider: row.provider, accountLabel: row.account_label,
        status: row.status, grantedScopes: row.granted_scopes, lastSyncedAt: row.last_synced_at,
        createdAt: row.created_at, updatedAt: row.updated_at
      })),
      rollSources: remoteRollSources.map((row) => ({
        rollId: row.roll_id, ownerId: row.user_id, connectionId: row.connection_id, provider: row.provider,
        folderId: row.folder_id, folderPath: row.folder_path, folderWebUrl: row.folder_web_url,
        recursive: row.recursive, syncStatus: row.sync_status, lastSyncedAt: row.last_synced_at
      })),
      photoAssets: remotePhotoAssets.map((row) => ({
        id: row.id, ownerId: row.user_id, photoId: row.photo_id, connectionId: row.connection_id,
        providerFileId: row.provider_file_id, filename: row.filename, relativePath: row.relative_path,
        extension: row.extension, mimeType: row.mime_type, assetRole: row.asset_role, sizeBytes: row.size_bytes,
        remoteModifiedAt: row.remote_modified_at, remoteRevision: row.remote_revision, webUrl: row.web_url,
        sourceStatus: row.source_status, previewStatus: row.preview_status, previewError: row.preview_error,
        missingSince: row.missing_since
      })),
      syncRuns: remoteSyncRuns.map((row) => ({
        id: row.id, ownerId: row.user_id, rollId: row.roll_id,
        status: row.status === 'planned' && Date.parse(row.expires_at) <= loadedAt ? 'expired' : row.status,
        diff: row.diff_json,
        expiresAt: row.expires_at, createdAt: row.created_at, completedAt: row.completed_at
      }))
    }
  }

  publishRoll(roll: Roll, photos: readonly Photo[]): Promise<void> {
    return publishDraftRoll(this.client, roll, photos)
  }

  async updateRoll(roll: Roll): Promise<void> {
    const row = rollRow(roll)
    const { id: _id, user_id: _userId, code: _code, import_status: _importStatus,
      created_at: _createdAt, deleted_at: _deletedAt, ...metadata } = row
    const { error } = await this.client.from('rolls').update(metadata)
      .eq('id', roll.id)
      .eq('user_id', roll.ownerId)
    if (error) throw error
  }

  flushMutations(database: ArchiveDatabase): Promise<number> {
    return flushQueuedMutations(database, createSupabaseMutationSender(this.client))
  }

  async saveTag(tag: Tag): Promise<void> {
    const { error } = await this.client.from('tags').upsert({
      id: tag.id, user_id: tag.ownerId, name: tag.name, color: tag.color
    })
    if (error) throw error
  }

  async saveCollection(collection: Collection): Promise<void> {
    const { error } = await this.client.from('collections').upsert({
      id: collection.id, user_id: collection.ownerId, name: collection.name, notes: collection.notes,
      created_at: collection.createdAt, updated_at: collection.updatedAt
    })
    if (error) throw error
    await this.saveCollectionOrder(collection.id, collection.photoIds)
  }

  async saveCollectionOrder(collectionId: string, photoIds: readonly string[]): Promise<void> {
    const { error } = await this.client.rpc('save_collection_order', {
      p_collection_id: collectionId,
      p_photo_ids: [...photoIds]
    })
    if (error) throw error
  }

  async softDeleteRoll(rollId: string): Promise<void> {
    const { error } = await this.client.from('rolls').update({
      deleted_at: new Date().toISOString(), updated_at: new Date().toISOString()
    }).eq('id', rollId)
    if (error) throw error
  }

  async restoreRoll(rollId: string): Promise<void> {
    const { error } = await this.client.from('rolls').update({
      deleted_at: null, updated_at: new Date().toISOString()
    }).eq('id', rollId)
    if (error) throw error
  }
}
