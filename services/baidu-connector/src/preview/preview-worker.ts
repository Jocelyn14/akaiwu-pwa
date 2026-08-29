import { randomUUID } from 'node:crypto'
import type { PhotoAsset } from '@frame-index/baidu-contracts'
import { BaiduProviderError, type BaiduProvider } from '../baidu/provider.js'
import type { QueryExecutor } from '../repositories/connections.js'
import type { PreviewStorage } from '../storage/preview-storage.js'
import {
  BaiduReauthRequiredError,
  type CredentialAccess,
} from '../routes/credential-access.js'
import type { RasterDecoder } from './raster-decoder.js'
import type { RawDecoder } from './raw-decoder.js'
import {
  CONVERSION_TIMEOUT_MS,
  PREVIEW_LEASE_MS,
  PreviewPipelineError,
  type PreviewErrorCode,
  type TempSource,
} from './temp-source.js'

export interface PreviewTask {
  id: string
  ownerId: string
  photoId: string
  connectionId: string
  providerFileId: string
  remoteRevision: string
  extension: string
  assetRole: PhotoAsset['assetRole']
  previousPreviewPath: string
  claimId: string
}

export interface PreviewQueue {
  nextPending(): Promise<PreviewTask | null>
  canPublish(task: PreviewTask): Promise<boolean>
  markReady(task: PreviewTask, path: string): Promise<boolean>
  markFailed(task: PreviewTask, error: PreviewErrorCode, sourceFailure: boolean): Promise<void>
  release(task: PreviewTask): Promise<void>
}

export interface PreviewRetryQueue {
  retryFailed(userId: string, photoId: string): Promise<number>
}

interface PreviewTaskRow {
  id: string
  user_id: string
  photo_id: string
  connection_id: string
  provider_file_id: string
  remote_revision: string
  extension: string
  asset_role: PhotoAsset['assetRole']
  preview_path: string
  preview_claim_id: string
}

function toTask(row: PreviewTaskRow): PreviewTask {
  return {
    id: row.id,
    ownerId: row.user_id,
    photoId: row.photo_id,
    connectionId: row.connection_id,
    providerFileId: row.provider_file_id,
    remoteRevision: row.remote_revision,
    extension: row.extension,
    assetRole: row.asset_role,
    previousPreviewPath: row.preview_path,
    claimId: row.preview_claim_id,
  }
}

export class PostgresPreviewRepository implements PreviewQueue, PreviewRetryQueue {
  constructor(private readonly database: QueryExecutor) {}

  async nextPending(): Promise<PreviewTask | null> {
    const claimId = randomUUID()
    const result = await this.database.query<PreviewTaskRow>(
      `with lease_gate as (
         select pg_try_advisory_xact_lock(104729, 512082) as locked
       ), candidate as (
         select asset.id, asset.user_id, asset.photo_id
           from public.photo_assets asset
           join public.photos photo
             on photo.id = asset.photo_id and photo.user_id = asset.user_id
           join lease_gate on lease_gate.locked
          where asset.preview_status = 'pending'
            and asset.source_status = 'active'
            and photo.deleted_at is null
            and (asset.preview_claim_expires_at is null or asset.preview_claim_expires_at <= now())
            and not exists (
              select 1
                from public.photo_assets better
               where better.user_id = asset.user_id
                 and better.photo_id = asset.photo_id
                 and better.source_status = 'active'
                 and better.preview_status = 'ready'
                 and case better.asset_role
                       when 'preview' then 1
                       when 'master' then 2
                       when 'raw' then 3
                       else 4
                     end < case asset.asset_role
                       when 'preview' then 1
                       when 'master' then 2
                       when 'raw' then 3
                       else 4
                     end
            )
            and not exists (
              select 1 from public.photo_assets active_claim
               where active_claim.preview_claim_expires_at > now()
            )
          order by case asset.asset_role
                     when 'preview' then 1
                     when 'master' then 2
                     when 'raw' then 3
                     else 4
                   end,
                   asset.remote_modified_at,
                   asset.id
          for update of asset skip locked
          limit 1
       ), claimed as (
         update public.photo_assets asset
            set preview_claim_id = $1::uuid,
                preview_claim_expires_at = now() + ($2 * interval '1 millisecond')
           from candidate
          where asset.user_id = candidate.user_id
            and asset.photo_id = candidate.photo_id
            and asset.preview_status = 'pending'
            and asset.source_status = 'active'
            and (asset.preview_claim_expires_at is null or asset.preview_claim_expires_at <= now())
         returning asset.id, asset.user_id, asset.photo_id, asset.connection_id,
                   asset.provider_file_id, asset.remote_revision, asset.extension,
                   asset.asset_role, asset.preview_claim_id
       ), selected_claim as (
         select claimed.*
           from claimed
           join candidate on candidate.id = claimed.id
       )
       select selected_claim.*, photo.preview_path
         from selected_claim
         join public.photos photo
           on photo.id = selected_claim.photo_id and photo.user_id = selected_claim.user_id`,
      [claimId, PREVIEW_LEASE_MS],
    )
    return result.rows[0] ? toTask(result.rows[0]) : null
  }

  async canPublish(task: PreviewTask): Promise<boolean> {
    const result = await this.database.query<{ id: string }>(
      `select asset.id
         from public.photo_assets asset
         join public.photos photo
           on photo.id = asset.photo_id and photo.user_id = asset.user_id
        where asset.id = $1 and asset.user_id = $2 and asset.photo_id = $3
          and asset.connection_id = $4 and asset.remote_revision = $5
          and asset.preview_claim_id = $6::uuid
          and asset.preview_claim_expires_at > now()
          and asset.preview_status = 'pending' and asset.source_status = 'active'
          and not exists (
            select 1
              from public.photo_assets better
             where better.user_id = asset.user_id
               and better.photo_id = asset.photo_id
               and better.source_status = 'active'
               and better.preview_status = 'ready'
               and case better.asset_role
                     when 'preview' then 1
                     when 'master' then 2
                     when 'raw' then 3
                     else 4
                   end < case asset.asset_role
                     when 'preview' then 1
                     when 'master' then 2
                     when 'raw' then 3
                     else 4
                   end
          )
          and photo.deleted_at is null`,
      [
        task.id,
        task.ownerId,
        task.photoId,
        task.connectionId,
        task.remoteRevision,
        task.claimId,
      ],
    )
    return result.rows.length === 1
  }

  async markReady(task: PreviewTask, path: string): Promise<boolean> {
    const result = await this.database.query<{ id: string }>(
      `with selected as (
         select asset.id, asset.user_id, asset.photo_id
           from public.photo_assets asset
           join public.photos photo
             on photo.id = asset.photo_id and photo.user_id = asset.user_id
          where asset.id = $1 and asset.user_id = $2 and asset.photo_id = $3
            and asset.preview_status = 'pending'
            and asset.source_status = 'active'
            and asset.connection_id = $4
            and asset.remote_revision = $5
            and asset.preview_claim_id = $6::uuid
            and asset.preview_claim_expires_at > now()
            and photo.deleted_at is null
            and not exists (
              select 1
                from public.photo_assets better
               where better.user_id = asset.user_id
                 and better.photo_id = asset.photo_id
                 and better.source_status = 'active'
                 and better.preview_status = 'ready'
                 and case better.asset_role
                       when 'preview' then 1
                       when 'master' then 2
                       when 'raw' then 3
                       else 4
                     end < case asset.asset_role
                       when 'preview' then 1
                       when 'master' then 2
                       when 'raw' then 3
                       else 4
                     end
            )
          for update of asset
       ), updated_photo as (
         update public.photos photo
            set preview_path = $7, updated_at = now()
           from selected
          where photo.id = selected.photo_id and photo.user_id = selected.user_id
            and photo.deleted_at is null
         returning photo.id
       ), updated_assets as (
         update public.photo_assets asset
            set preview_status = 'ready', preview_error = '',
                preview_claim_id = null, preview_claim_expires_at = null
          where asset.user_id = $2 and asset.photo_id = $3
            and asset.preview_claim_id = $6::uuid
            and asset.preview_claim_expires_at > now()
            and asset.preview_status = 'pending'
            and asset.source_status = 'active'
            and exists (select 1 from updated_photo)
         returning asset.id
       )
       select id from updated_photo`,
      [
        task.id,
        task.ownerId,
        task.photoId,
        task.connectionId,
        task.remoteRevision,
        task.claimId,
        path,
      ],
    )
    return result.rows.length === 1
  }

  async markFailed(
    task: PreviewTask,
    error: PreviewErrorCode,
    sourceFailure: boolean,
  ): Promise<void> {
    await this.database.query(
      `with failed as (
        update public.photo_assets asset
          set source_status = case
                when $8 and source_status = 'active' then 'unreadable'
                else source_status
              end,
              preview_status = 'failed', preview_error = $7,
              preview_claim_id = null, preview_claim_expires_at = null
        where id = $1 and user_id = $2 and photo_id = $3
          and connection_id = $4 and remote_revision = $5
          and preview_claim_id = $6::uuid
          and preview_status = 'pending'
          and exists (
            select 1 from public.photos photo
             where photo.id = asset.photo_id and photo.user_id = $2
               and photo.deleted_at is null
          )
       returning id
       )
       update public.photo_assets
          set preview_claim_id = null, preview_claim_expires_at = null
        where user_id = $2 and photo_id = $3
          and preview_claim_id = $6::uuid`,
      [
        task.id,
        task.ownerId,
        task.photoId,
        task.connectionId,
        task.remoteRevision,
        task.claimId,
        error,
        sourceFailure,
      ],
    )
  }

  async release(task: PreviewTask): Promise<void> {
    await this.database.query(
      `update public.photo_assets
          set preview_claim_id = null, preview_claim_expires_at = null
        where user_id = $2 and photo_id = $3
          and preview_claim_id = $6::uuid
          and preview_status = 'pending'`,
      [
        task.id,
        task.ownerId,
        task.photoId,
        task.connectionId,
        task.remoteRevision,
        task.claimId,
      ],
    )
  }

  async retryFailed(userId: string, photoId: string): Promise<number> {
    const result = await this.database.query<{ id: string }>(
      `update public.photo_assets asset
          set source_status = case
                when source_status = 'unreadable' then 'active'
                else source_status
              end,
              preview_status = 'pending', preview_error = '',
              preview_claim_id = null, preview_claim_expires_at = null
        where asset.user_id = $1 and asset.photo_id = $2
          and asset.preview_status = 'failed'
          and exists (
            select 1 from public.photos photo
             where photo.id = asset.photo_id and photo.user_id = $1
               and photo.deleted_at is null
          )
      returning asset.id`,
      [userId, photoId],
    )
    return result.rows.length
  }
}

interface PreviewWorkerDependencies {
  queue: PreviewQueue
  storage: PreviewStorage
  provider: BaiduProvider
  access: Pick<CredentialAccess, 'runProviderCall'>
  tempSources: TempSource
  rasterDecoder: RasterDecoder
  rawDecoder: Pick<RawDecoder, 'decode'>
  processingTimeoutMs?: number
  scheduleTimeout?: (callback: () => void, delayMs: number) => () => void
  cleanupTimeoutMs?: number
  scheduleCleanupTimeout?: (callback: () => void, delayMs: number) => () => void
}

const CLEANUP_TIMEOUT_MS = 5_000

function scheduleTimeout(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs)
  return () => clearTimeout(timer)
}

function pathSegment(value: string): string {
  if (value.length === 0) throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
  return encodeURIComponent(value).replaceAll('.', '%2E')
}

export function previewPath(task: PreviewTask): string {
  return [
    pathSegment(task.ownerId),
    'baidu',
    pathSegment(task.providerFileId),
    `${pathSegment(task.remoteRevision)}.jpg`,
  ].join('/')
}

function stagingPreviewPath(task: PreviewTask): string {
  return [
    pathSegment(task.ownerId),
    'baidu',
    pathSegment(task.providerFileId),
    'staging',
    `${pathSegment(task.claimId)}.jpg`,
  ].join('/')
}

function stableError(error: unknown): PreviewErrorCode {
  if (error instanceof BaiduReauthRequiredError) return 'BAIDU_REAUTH_REQUIRED'
  return error instanceof PreviewPipelineError ? error.code : 'SOURCE_UNAVAILABLE'
}

export class PreviewWorker {
  private inFlight: Promise<boolean> | null = null

  constructor(private readonly deps: PreviewWorkerDependencies) {}

  runNext(signal?: AbortSignal): Promise<boolean> {
    if (this.inFlight) return this.inFlight
    this.inFlight = this.processNext(signal).finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  private async processNext(signal?: AbortSignal): Promise<boolean> {
    const task = await this.deps.queue.nextPending()
    if (!task) return false

    const deadline = new AbortController()
    const abort = () => deadline.abort()
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    const cancelDeadline = (this.deps.scheduleTimeout ?? scheduleTimeout)(
      abort,
      this.deps.processingTimeoutMs ?? CONVERSION_TIMEOUT_MS,
    )

    const path = previewPath(task)
    const stagingPath = stagingPreviewPath(task)
    let shouldCleanupStaging = false
    let ready = false
    let sourceFailure = true
    try {
      if (deadline.signal.aborted) throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
      const bytes = await this.createPreview(task, deadline.signal)
      sourceFailure = false
      shouldCleanupStaging = true
      await this.deps.storage.upload(stagingPath, bytes, {
        signal: deadline.signal,
        overwrite: false,
      })
      if (!await this.deps.storage.exists(stagingPath, deadline.signal)) {
        throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
      }
      if (deadline.signal.aborted || !await this.deps.queue.canPublish(task)) {
        throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
      }
      try {
        await this.deps.storage.upload(path, bytes, {
          signal: deadline.signal,
          overwrite: false,
        })
      } catch (error) {
        if (deadline.signal.aborted || !await this.deps.storage.exists(path, deadline.signal)) {
          throw error
        }
      }
      if (!await this.deps.storage.exists(path, deadline.signal)) {
        throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
      }
      if (deadline.signal.aborted) throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
      ready = await this.deps.queue.markReady(task, path)
      if (!ready) throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
    } catch (error) {
      if (deadline.signal.aborted) {
        await this.deps.queue.release(task)
      } else {
        const errorCode = stableError(error)
        await this.deps.queue.markFailed(
          task,
          errorCode,
          sourceFailure && errorCode === 'SOURCE_UNAVAILABLE',
        )
      }
      return true
    } finally {
      cancelDeadline()
      signal?.removeEventListener('abort', abort)
      if (shouldCleanupStaging) await this.removeBestEffort(stagingPath)
    }

    if (
      task.previousPreviewPath.length > 0 &&
      task.previousPreviewPath !== path &&
      task.previousPreviewPath.startsWith(`${pathSegment(task.ownerId)}/`)
    ) {
      await this.removeBestEffort(task.previousPreviewPath)
    }
    return true
  }

  private async removeBestEffort(path: string): Promise<void> {
    const controller = new AbortController()
    const cancelTimeout = (this.deps.scheduleCleanupTimeout ?? scheduleTimeout)(
      () => controller.abort(),
      this.deps.cleanupTimeoutMs ?? CLEANUP_TIMEOUT_MS,
    )
    try {
      await this.deps.storage.remove(path, controller.signal)
    } catch {
      // Cleanup does not change the committed winner and remains best-effort.
    } finally {
      cancelTimeout()
    }
  }

  private async createPreview(task: PreviewTask, signal?: AbortSignal): Promise<Buffer> {
    const preview = await this.deps.access.runProviderCall(
      task.ownerId,
      async (access) => {
        if (access.connectionId !== task.connectionId) {
          throw new PreviewPipelineError('BAIDU_REAUTH_REQUIRED')
        }

        try {
          const thumbnail = await this.deps.provider.preview(
            access.accessToken,
            task.providerFileId,
            signal,
          )
          if (thumbnail) {
            return await this.deps.tempSources.withFile(
              thumbnail,
              '.jpg',
              (path) => this.deps.rasterDecoder.decode(path, signal),
              { signal },
            )
          }
        } catch (error) {
          if (
            signal?.aborted ||
            (error instanceof BaiduProviderError && error.code === 'BAIDU_AUTH_INVALID') ||
            (error instanceof PreviewPipelineError && error.code === 'BAIDU_REAUTH_REQUIRED')
          ) throw error
        }

        const source = await this.deps.provider.source(
          access.accessToken,
          task.providerFileId,
          signal,
        )
        const extension = task.extension.startsWith('.') ? task.extension : `.${task.extension}`
        return this.deps.tempSources.withFile(source, extension, (path) =>
          task.assetRole === 'raw'
            ? this.deps.rawDecoder.decode(path, signal)
            : this.deps.rasterDecoder.decode(path, signal),
          { signal },
        )
      },
      signal,
    )
    if (!preview) throw new PreviewPipelineError('BAIDU_REAUTH_REQUIRED')
    return preview
  }
}
