import type {
  PhotoAsset,
  RemoteFolder,
  RollSource,
  SyncDiff,
  SyncRun,
} from '@frame-index/baidu-contracts'
import type {
  ApplyPhoto,
  ApplySyncRepository,
  ApplySyncTransaction,
  AssetUpsert,
  NewPhoto,
} from '../sync/apply-sync.js'
import type { ExistingSyncState } from '../sync/plan-sync.js'
import type { QueryExecutor } from './connections.js'

export interface TransactionalQueryExecutor extends QueryExecutor {
  transaction<T>(work: (transaction: QueryExecutor) => Promise<T>): Promise<T>
}

export interface RemoteRollMetadata {
  code: string
  title: string
  filmStock: string
  format: '35mm' | '120' | 'large-format' | 'other'
  iso: number | null
  shotFrom: string | null
  shotTo: string | null
  location: string
  camera: string
  lens: string
  developmentDate: string | null
  developmentProcess: string
  scanDate: string | null
  scanMethod: string
  lab: string
  sourceLocation: string
  notes: string
  importStatus: 'draft'
}

export interface CreateRemoteRollInput {
  userId: string
  rollId: string
  connectionId: string
  roll: RemoteRollMetadata
  folder: RemoteFolder
  diff: SyncDiff
  createdAt: string
  expiresAt: string
}

export interface SavePlanInput {
  userId: string
  rollId: string
  planningToken: string
  diff: SyncDiff
  createdAt: string
  expiresAt: string
}

export type RollSourceRecord = RollSource

export interface SourceRepository extends ApplySyncRepository {
  createRemoteRoll(input: CreateRemoteRollInput): Promise<SyncRun>
  abandonDraft(userId: string, rollId: string): Promise<boolean>
  findSource(userId: string, rollId: string): Promise<RollSourceRecord | null>
  findExistingState(userId: string, rollId: string): Promise<ExistingSyncState>
  beginPlanning(userId: string, rollId: string): Promise<string | null>
  cancelPlanning(userId: string, rollId: string, planningToken: string): Promise<void>
  savePlan(input: SavePlanInput): Promise<SyncRun>
}

export class SourceConflictError extends Error {
  constructor() {
    super('Remote folder is already linked to an active roll')
    this.name = 'SourceConflictError'
  }
}

export class StaleSyncPlanError extends Error {
  constructor() {
    super('Sync planning was superseded')
    this.name = 'StaleSyncPlanError'
  }
}

interface SourceRow {
  roll_id: string
  user_id: string
  connection_id: string
  provider: 'baidu'
  folder_id: string
  folder_path: string
  folder_web_url: string | null
  recursive: boolean
  sync_status: RollSource['syncStatus']
  last_synced_at: Date | string | null
}

interface SyncRunRow {
  id: string
  user_id: string
  roll_id: string
  status: SyncRun['status']
  diff_json: SyncDiff
  expires_at: Date | string
  created_at: Date | string
  completed_at: Date | string | null
}

interface PhotoRow {
  id: string
  user_id: string
  roll_id: string
  frame_number: string
  original_filename: string
  preview_path: string
  favorite: boolean
  caption: string
  notes: string
  position: number
  tag_ids: string[] | null
  deleted_at: Date | string | null
}

interface AssetRow {
  id: string
  user_id: string
  photo_id: string
  connection_id: string
  provider_file_id: string
  filename: string
  relative_path: string
  extension: string
  mime_type: string
  asset_role: PhotoAsset['assetRole']
  size_bytes: number | string
  remote_modified_at: Date | string
  remote_revision: string
  web_url: string | null
  source_status: PhotoAsset['sourceStatus']
  preview_status: PhotoAsset['previewStatus']
  preview_error: string
  missing_since: Date | string | null
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function nullableIso(value: Date | string | null): string | null {
  return value === null ? null : iso(value)
}

function toSource(row: SourceRow): RollSourceRecord {
  if (!row.recursive) throw new Error('Non-recursive source is unsupported')
  return {
    rollId: row.roll_id,
    ownerId: row.user_id,
    connectionId: row.connection_id,
    provider: row.provider,
    folderId: row.folder_id,
    folderPath: row.folder_path,
    folderWebUrl: row.folder_web_url,
    recursive: true,
    syncStatus: row.sync_status,
    lastSyncedAt: nullableIso(row.last_synced_at),
  }
}

function toRun(row: SyncRunRow): SyncRun {
  return {
    id: row.id,
    ownerId: row.user_id,
    rollId: row.roll_id,
    status: row.status,
    diff: row.diff_json,
    expiresAt: iso(row.expires_at),
    createdAt: iso(row.created_at),
    completedAt: nullableIso(row.completed_at),
  }
}

function toPhoto(row: PhotoRow): ApplyPhoto {
  return {
    id: row.id,
    ownerId: row.user_id,
    rollId: row.roll_id,
    frameNumber: row.frame_number,
    originalFilename: row.original_filename,
    previewPath: row.preview_path,
    favorite: row.favorite,
    caption: row.caption,
    notes: row.notes,
    position: row.position,
    tagIds: row.tag_ids ?? [],
    deletedAt: nullableIso(row.deleted_at),
  }
}

function toAsset(row: AssetRow): PhotoAsset {
  return {
    id: row.id,
    ownerId: row.user_id,
    photoId: row.photo_id,
    connectionId: row.connection_id,
    providerFileId: row.provider_file_id,
    filename: row.filename,
    relativePath: row.relative_path,
    extension: row.extension,
    mimeType: row.mime_type,
    assetRole: row.asset_role,
    sizeBytes: Number(row.size_bytes),
    remoteModifiedAt: iso(row.remote_modified_at),
    remoteRevision: row.remote_revision,
    webUrl: row.web_url,
    sourceStatus: row.source_status,
    previewStatus: row.preview_status,
    previewError: row.preview_error,
    missingSince: nullableIso(row.missing_since),
  }
}

const runColumns = `id, user_id, roll_id, status, diff_json,
                    expires_at, created_at, completed_at`
const qualifiedRunColumns = `run.id, run.user_id, run.roll_id, run.status, run.diff_json,
                             run.expires_at, run.created_at, run.completed_at`

export class PostgresSourceRepository implements SourceRepository {
  constructor(private readonly database: TransactionalQueryExecutor) {}

  async cleanupAbandonedDrafts(cutoff: string, limit: number): Promise<number> {
    const result = await this.database.query<{ id: string }>(
      `with candidates as materialized (
         select roll.id
           from public.rolls roll
           join public.roll_sources source
             on source.roll_id = roll.id and source.user_id = roll.user_id
          where roll.import_status = 'draft'
            and roll.updated_at < $1
            and not exists (
              select 1 from public.photos photo
               where photo.user_id = roll.user_id and photo.roll_id = roll.id
            )
            and not exists (
              select 1 from public.sync_runs run
               where run.user_id = roll.user_id
                 and run.roll_id = roll.id
                 and run.status in ('applying', 'completed')
            )
          order by roll.updated_at, roll.id
          for update of roll, source skip locked
          limit $2
       )
       delete from public.rolls roll
        using candidates
        where roll.id = candidates.id
      returning roll.id`,
      [cutoff, limit],
    )
    return result.rows.length
  }

  async createRemoteRoll(input: CreateRemoteRollInput): Promise<SyncRun> {
    return this.database.transaction(async (transaction) => {
      const active = await transaction.query<{ roll_id: string }>(
        `select source.roll_id
           from public.roll_sources source
           join public.rolls roll on roll.id = source.roll_id and roll.user_id = source.user_id
          where source.user_id = $1
            and source.connection_id = $2
            and source.folder_id = $3
            and roll.deleted_at is null
          limit 1
          for update of source`,
        [input.userId, input.connectionId, input.folder.id],
      )
      if (active.rows.length > 0) throw new SourceConflictError()

      await transaction.query(
        `delete from public.roll_sources source
          using public.rolls roll
          where source.roll_id = roll.id
            and source.user_id = roll.user_id
            and source.user_id = $1
            and source.connection_id = $2
            and source.folder_id = $3
            and roll.deleted_at is not null`,
        [input.userId, input.connectionId, input.folder.id],
      )
      await transaction.query(
        `insert into public.rolls
                (id, user_id, code, title, film_stock, format, iso, shot_from, shot_to,
                 location, camera, lens, development_date, development_process,
                 scan_date, scan_method, lab, source_location, notes, import_status,
                 created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
                 $14, $15, $16, $17, $18, $19, 'draft', $20, $20)`,
        [
          input.rollId, input.userId, input.roll.code, input.roll.title,
          input.roll.filmStock, input.roll.format, input.roll.iso, input.roll.shotFrom,
          input.roll.shotTo, input.roll.location, input.roll.camera, input.roll.lens,
          input.roll.developmentDate, input.roll.developmentProcess, input.roll.scanDate,
          input.roll.scanMethod, input.roll.lab, input.roll.sourceLocation, input.roll.notes,
          input.createdAt,
        ],
      )
      const source = await transaction.query<{ roll_id: string }>(
        `insert into public.roll_sources
                (roll_id, user_id, connection_id, provider, folder_id, folder_path,
                 folder_web_url, recursive, sync_status)
         values ($1, $2, $3, 'baidu', $4, $5, $6, true, 'idle')
         on conflict (connection_id, folder_id) do nothing
         returning roll_id`,
        [
          input.rollId, input.userId, input.connectionId, input.folder.id,
          input.folder.path, input.folder.webUrl,
        ],
      )
      if (source.rows.length === 0) throw new SourceConflictError()
      return insertInitialPlan(transaction, input)
    })
  }

  async abandonDraft(userId: string, rollId: string): Promise<boolean> {
    const result = await this.database.query<{ id: string }>(
      `delete from public.rolls roll
        where roll.user_id = $1
          and roll.id = $2
          and roll.import_status = 'draft'
          and not exists (
            select 1 from public.photos photo
             where photo.user_id = roll.user_id and photo.roll_id = roll.id
          )
          and not exists (
            select 1 from public.sync_runs run
             where run.user_id = roll.user_id
               and run.roll_id = roll.id
               and run.status in ('applying', 'completed')
          )
      returning roll.id`,
      [userId, rollId],
    )
    return result.rows.length > 0
  }

  async findSource(userId: string, rollId: string): Promise<RollSourceRecord | null> {
    const result = await this.database.query<SourceRow>(
      `select roll_id, user_id, connection_id, provider, folder_id, folder_path,
              folder_web_url, recursive, sync_status, last_synced_at
         from public.roll_sources
        where user_id = $1 and roll_id = $2
        limit 1`,
      [userId, rollId],
    )
    return result.rows[0] ? toSource(result.rows[0]) : null
  }

  async findExistingState(userId: string, rollId: string): Promise<ExistingSyncState> {
    return loadState(this.database, userId, rollId)
  }

  async beginPlanning(userId: string, rollId: string): Promise<string | null> {
    const result = await this.database.query<{ planning_token: string }>(
      `update public.roll_sources
          set sync_status = 'planning', planning_token = gen_random_uuid()
        where user_id = $1 and roll_id = $2 and sync_status <> 'applying'
      returning planning_token`,
      [userId, rollId],
    )
    return result.rows[0]?.planning_token ?? null
  }

  async cancelPlanning(userId: string, rollId: string, planningToken: string): Promise<void> {
    await this.database.query(
      `update public.roll_sources
          set sync_status = 'idle', planning_token = null
        where user_id = $1 and roll_id = $2
          and sync_status = 'planning' and planning_token = $3`,
      [userId, rollId, planningToken],
    )
  }

  async savePlan(input: SavePlanInput): Promise<SyncRun> {
    const result = await this.database.transaction((database) => insertPlannedSnapshot(database, input))
    if (!result) throw new StaleSyncPlanError()
    return result
  }

  async transaction<T>(work: (transaction: ApplySyncTransaction) => Promise<T>): Promise<T> {
    return this.database.transaction((database) => work(new PostgresApplyTransaction(database)))
  }

  async failRun(
    runId: string,
    userId: string,
    rollId: string,
  ): Promise<void> {
    await this.database.query(
      `with failed as (
         update public.sync_runs
            set status = 'failed'
          where id = $1 and user_id = $2 and roll_id = $3 and status = 'planned'
         returning roll_id
       )
       update public.roll_sources
          set sync_status = 'error'
        where user_id = $2 and roll_id in (select roll_id from failed)`,
      [runId, userId, rollId],
    )
  }
}

async function insertInitialPlan(
  database: QueryExecutor,
  input: Omit<SavePlanInput, 'planningToken'>,
): Promise<SyncRun> {
  const result = await database.query<SyncRunRow>(
    `insert into public.sync_runs
            (user_id, roll_id, status, diff_json, expires_at, created_at)
     select $1, $2, 'planned', $3::jsonb, $4, $5
      where exists (
        select 1 from public.roll_sources
         where user_id = $1 and roll_id = $2
      )
     returning ${runColumns}`,
    [input.userId, input.rollId, JSON.stringify(input.diff), input.expiresAt, input.createdAt],
  )
  const row = result.rows[0]
  if (!row) throw new Error('Owned roll source was not found')
  return toRun(row)
}

async function insertPlannedSnapshot(
  database: QueryExecutor,
  input: SavePlanInput,
): Promise<SyncRun | null> {
  const result = await database.query<SyncRunRow>(
    `with source_locked as materialized (
       select user_id, roll_id
         from public.roll_sources
        where user_id = $1 and roll_id = $2
          and sync_status = 'planning' and planning_token = $3
        for update
     ), expired as (
       update public.sync_runs run
          set status = 'expired'
         from source_locked source
        where run.user_id = source.user_id and run.roll_id = source.roll_id
          and run.status = 'planned'
     ), inserted as (
       insert into public.sync_runs
              (user_id, roll_id, status, diff_json, expires_at, created_at)
       select user_id, roll_id, 'planned', $4::jsonb, $5, $6
         from source_locked
       returning ${runColumns}
     ), source_updated as (
       update public.roll_sources source
          set sync_status = 'idle', planning_token = null
         from inserted run
        where source.user_id = run.user_id and source.roll_id = run.roll_id
          and source.planning_token = $3
     )
     select * from inserted`,
    [
      input.userId, input.rollId, input.planningToken, JSON.stringify(input.diff),
      input.expiresAt, input.createdAt,
    ],
  )
  return result.rows[0] ? toRun(result.rows[0]) : null
}

async function loadState(
  database: QueryExecutor,
  userId: string,
  rollId: string,
): Promise<ExistingSyncState> {
  const [photoResult, assetResult] = await Promise.all([
    database.query<PhotoRow>(
      `select photo.id, photo.user_id, photo.roll_id, photo.frame_number,
              photo.original_filename, photo.preview_path, photo.favorite,
              photo.caption, photo.notes, photo.position, photo.deleted_at,
              coalesce(array_agg(tag.tag_id) filter (where tag.tag_id is not null), '{}') tag_ids
         from public.photos photo
         left join public.photo_tags tag
           on tag.photo_id = photo.id and tag.user_id = photo.user_id
        where photo.user_id = $1 and photo.roll_id = $2
        group by photo.id
        order by photo.position`,
      [userId, rollId],
    ),
    database.query<AssetRow>(
      `select asset.id, asset.user_id, asset.photo_id, asset.connection_id,
              asset.provider_file_id, asset.filename, asset.relative_path, asset.extension,
              asset.mime_type, asset.asset_role, asset.size_bytes, asset.remote_modified_at,
              asset.remote_revision, asset.web_url, asset.source_status,
              asset.preview_status, asset.preview_error, asset.missing_since
         from public.photo_assets asset
         join public.photos photo
           on photo.id = asset.photo_id and photo.user_id = asset.user_id
        where asset.user_id = $1 and photo.roll_id = $2`,
      [userId, rollId],
    ),
  ])
  return {
    photos: photoResult.rows.map(toPhoto),
    assets: assetResult.rows.map(toAsset),
  }
}

class PostgresApplyTransaction implements ApplySyncTransaction {
  constructor(private readonly database: QueryExecutor) {}

  async lockRun(runId: string, userId: string, rollId: string): Promise<SyncRun | null> {
    const result = await this.database.query<SyncRunRow>(
      `with source_locked as materialized (
         select user_id, roll_id
           from public.roll_sources
          where user_id = $2 and roll_id = $3
          for update
       )
       select ${qualifiedRunColumns}
         from public.sync_runs run
         join source_locked source
           on source.user_id = run.user_id and source.roll_id = run.roll_id
        where run.id = $1
        for update of run`,
      [runId, userId, rollId],
    )
    return result.rows[0] ? toRun(result.rows[0]) : null
  }

  async beginApply(runId: string, userId: string, rollId: string): Promise<boolean> {
    const result = await this.database.query<{ roll_id: string }>(
      `with latest as (
         select id
           from public.sync_runs
          where user_id = $2 and roll_id = $3 and status = 'planned'
          order by created_at desc, id desc
          limit 1
       ), run_started as (
         update public.sync_runs
            set status = 'applying'
          where id = $1 and user_id = $2 and roll_id = $3 and status = 'planned'
            and id = (select id from latest)
          returning roll_id
       )
       update public.roll_sources source
          set sync_status = 'applying'
        where source.user_id = $2 and source.roll_id = $3 and source.sync_status = 'idle'
          and exists (select 1 from run_started)
      returning source.roll_id`,
      [runId, userId, rollId],
    )
    return result.rows.length === 1
  }

  loadState(userId: string, rollId: string): Promise<ExistingSyncState> {
    return loadState(this.database, userId, rollId)
  }

  async insertPhoto(input: NewPhoto): Promise<ApplyPhoto> {
    const result = await this.database.query<PhotoRow>(
      `insert into public.photos
              (user_id, roll_id, frame_number, original_filename, preview_path,
               favorite, caption, notes, position, created_at, updated_at)
       select $1, $2, $3, $4, '', false, '', '', $5, $6, $6
        where exists (
          select 1 from public.roll_sources where user_id = $1 and roll_id = $2
        )
       returning id, user_id, roll_id, frame_number, original_filename, preview_path,
                 favorite, caption, notes, position, deleted_at, '{}'::text[] tag_ids`,
      [
        input.userId, input.rollId, input.frameNumber, input.originalFilename,
        input.position, input.createdAt,
      ],
    )
    const row = result.rows[0]
    if (!row) throw new Error('Owned roll source was not found')
    return toPhoto(row)
  }

  async upsertAsset(input: AssetUpsert): Promise<void> {
    const extension = input.file.name.split('.').at(-1)?.toLowerCase() ?? ''
    // Provider references have one owner. Reuse may detach one from a soft-deleted
    // roll; restoring that roll later keeps its logical photo and cached preview only.
    const result = await this.database.query<{ id: string }>(
      `insert into public.photo_assets
              (user_id, photo_id, connection_id, provider_file_id, filename,
               relative_path, extension, mime_type, asset_role, size_bytes,
               remote_modified_at, remote_revision, web_url, source_status,
               preview_status, preview_error, missing_since)
       select $1, $3, source.connection_id, $4, $5, $6, $7, $8, $9, $10,
              $11, $12, $13, 'active', 'pending', '', null
         from public.roll_sources source
        where source.user_id = $1 and source.roll_id = $2
       on conflict (connection_id, provider_file_id) do update
         set photo_id = excluded.photo_id,
             filename = excluded.filename,
             relative_path = excluded.relative_path,
             extension = excluded.extension,
             mime_type = excluded.mime_type,
             asset_role = excluded.asset_role,
             size_bytes = excluded.size_bytes,
             remote_modified_at = excluded.remote_modified_at,
             web_url = excluded.web_url,
             preview_status = case
               when public.photo_assets.photo_id is distinct from excluded.photo_id
                 or public.photo_assets.remote_revision is distinct from excluded.remote_revision
                 then 'pending'
               else public.photo_assets.preview_status
             end,
             preview_error = case
               when public.photo_assets.photo_id is distinct from excluded.photo_id
                 or public.photo_assets.remote_revision is distinct from excluded.remote_revision
                 then ''
               else public.photo_assets.preview_error
             end,
             preview_claim_id = case
               when public.photo_assets.photo_id is distinct from excluded.photo_id
                 or public.photo_assets.remote_revision is distinct from excluded.remote_revision
                 then null
               else public.photo_assets.preview_claim_id
             end,
             preview_claim_expires_at = case
               when public.photo_assets.photo_id is distinct from excluded.photo_id
                 or public.photo_assets.remote_revision is distinct from excluded.remote_revision
                 then null
               else public.photo_assets.preview_claim_expires_at
             end,
             remote_revision = excluded.remote_revision,
             source_status = 'active',
             missing_since = null
         where public.photo_assets.user_id = excluded.user_id
           and exists (
             select 1
               from public.photos owned_photo
               join public.rolls prior_roll
                 on prior_roll.id = owned_photo.roll_id
                and prior_roll.user_id = owned_photo.user_id
              where owned_photo.id = public.photo_assets.photo_id
                and owned_photo.user_id = $1
                and (
                  owned_photo.roll_id = $2
                  or prior_roll.deleted_at is not null
                )
           )
       returning id`,
      [
        input.userId, input.rollId, input.photoId, input.file.id, input.file.name,
        input.file.path, extension, input.file.mimeType, input.file.role,
        input.file.sizeBytes, input.file.modifiedAt, input.file.revision, input.file.webUrl,
      ],
    )
    if (result.rows.length !== 1) throw new Error('Owned roll source was not found')
  }

  async markMissing(
    userId: string,
    rollId: string,
    providerFileIds: string[],
    missingAt: string,
  ): Promise<void> {
    if (providerFileIds.length === 0) return
    await this.database.query(
      `update public.photo_assets asset
          set source_status = 'missing', missing_since = coalesce(asset.missing_since, $4),
              preview_claim_id = null, preview_claim_expires_at = null
         from public.photos photo
        where asset.photo_id = photo.id
          and asset.user_id = $1
          and photo.user_id = $1
          and photo.roll_id = $2
          and asset.provider_file_id = any($3::text[])`,
      [userId, rollId, providerFileIds, missingAt],
    )
  }

  async completeRun(runId: string, userId: string, completedAt: string): Promise<SyncRun> {
    const result = await this.database.query<SyncRunRow>(
      `with completed as (
         update public.sync_runs
            set status = 'completed', completed_at = $3
          where id = $1 and user_id = $2 and status = 'applying'
         returning ${runColumns}
       ), source_updated as (
         update public.roll_sources
            set sync_status = 'idle', last_synced_at = $3
          where user_id = $2 and roll_id in (select roll_id from completed)
       ), roll_updated as (
         update public.rolls
            set import_status = 'ready', updated_at = $3
          where user_id = $2 and id in (select roll_id from completed)
       ), connection_updated as (
         update public.cloud_connections
            set last_synced_at = $3, updated_at = $3
          where user_id = $2 and id in (
            select connection_id from public.roll_sources
             where user_id = $2 and roll_id in (select roll_id from completed)
          )
       )
       select * from completed`,
      [runId, userId, completedAt],
    )
    const row = result.rows[0]
    if (!row) throw new Error('Planned sync run was not completed')
    return toRun(row)
  }

  async expireRun(runId: string, userId: string): Promise<void> {
    await this.database.query(
      `update public.sync_runs
          set status = 'expired'
        where id = $1 and user_id = $2 and status = 'planned'`,
      [runId, userId],
    )
  }
}
