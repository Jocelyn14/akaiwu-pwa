import type { RemoteFolder } from '@frame-index/baidu-contracts'
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
} from 'fastify'
import type { BaiduProvider } from '../baidu/provider.js'
import {
  SourceConflictError,
  StaleSyncPlanError,
  type RemoteRollMetadata,
  type SourceRepository,
} from '../repositories/sources.js'
import { applySync, SyncApplyError } from '../sync/apply-sync.js'
import {
  listRemoteFilesRecursively,
  planSync,
  SyncSafetyLimitError,
} from '../sync/plan-sync.js'
import type { CredentialAccess } from './credential-access.js'
import { sendBaiduProviderError } from './provider-errors.js'

interface SyncRouteDependencies {
  provider: BaiduProvider
  sources: SourceRepository
  clock: { now(): Date }
  access: CredentialAccess
  authenticate(request: FastifyRequest, reply: FastifyReply): Promise<string | null>
}

interface RollParams {
  rollId: string
}

interface SourceBody {
  roll: unknown
  folder: unknown
}

interface ApplyBody {
  syncRunId?: unknown
}

const formats = new Set<RemoteRollMetadata['format']>([
  '35mm', '120', 'large-format', 'other',
])
const stringFields = [
  'code', 'title', 'filmStock', 'location', 'camera', 'lens', 'developmentProcess',
  'scanMethod', 'lab', 'sourceLocation', 'notes',
] as const
const nullableDateFields = [
  'shotFrom', 'shotTo', 'developmentDate', 'scanDate',
] as const
const requiredStringFields = ['code', 'title', 'filmStock'] as const
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const datePattern = /^(\d{4})-(\d{2})-(\d{2})$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseFolder(value: unknown): RemoteFolder | null {
  if (!isRecord(value)) return null
  if (
    typeof value.id !== 'string' || value.id.trim().length === 0 ||
    typeof value.name !== 'string' || value.name.trim().length === 0 ||
    typeof value.path !== 'string' || !value.path.startsWith('/') ||
    !(value.webUrl === null || typeof value.webUrl === 'string')
  ) return null
  return { id: value.id, name: value.name, path: value.path, webUrl: value.webUrl }
}

function parseRoll(value: unknown): RemoteRollMetadata | null {
  if (!isRecord(value)) return null
  for (const field of stringFields) {
    if (typeof value[field] !== 'string') return null
  }
  const dates = nullableDateFields.map((field) => parseOptionalDate(value[field]))
  if (dates.some((date) => date === undefined)) return null
  const [shotFrom, shotTo, developmentDate, scanDate] = dates as [
    string | null, string | null, string | null, string | null,
  ]
  for (const field of requiredStringFields) {
    if ((value[field] as string).trim().length === 0) return null
  }
  if (!formats.has(value.format as RemoteRollMetadata['format'])) return null
  if (!(value.iso === null || (Number.isInteger(value.iso) && Number(value.iso) > 0))) return null
  if (
    shotFrom !== null && shotTo !== null && shotTo < shotFrom
  ) return null
  return {
    code: value.code as string,
    title: value.title as string,
    filmStock: value.filmStock as string,
    format: value.format as RemoteRollMetadata['format'],
    iso: value.iso as number | null,
    shotFrom,
    shotTo,
    location: value.location as string,
    camera: value.camera as string,
    lens: value.lens as string,
    developmentDate,
    developmentProcess: value.developmentProcess as string,
    scanDate,
    scanMethod: value.scanMethod as string,
    lab: value.lab as string,
    sourceLocation: value.sourceLocation as string,
    notes: value.notes as string,
    importStatus: 'draft',
  }
}

function parseOptionalDate(value: unknown): string | null | undefined {
  if (value === null || value === '') return null
  return isCalendarDate(value) ? value : undefined
}

function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = datePattern.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const parsed = new Date(Date.UTC(year, month - 1, day))
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  )
}

function expiresAt(createdAt: Date): string {
  return new Date(createdAt.getTime() + 24 * 60 * 60 * 1000).toISOString()
}

async function snapshot(
  userId: string,
  folderPath: string,
  deps: SyncRouteDependencies,
) {
  return deps.access.runProviderCall(userId, async (access) => ({
    ...access,
    files: await listRemoteFilesRecursively({
      provider: deps.provider,
      accessToken: access.accessToken,
      folderPath,
    }),
  }))
}

export function registerSyncRoutes(
  app: FastifyInstance,
  deps: SyncRouteDependencies,
): void {
  app.delete<{ Params: RollParams }>(
    '/api/rolls/:rollId/source',
    async (request, reply) => {
      const userId = await deps.authenticate(request, reply)
      if (!userId) return
      if (!uuidPattern.test(request.params.rollId)) {
        return reply.code(400).send({ error: 'Request Error' })
      }
      await deps.sources.abandonDraft(userId, request.params.rollId)
      return reply.code(204).send()
    },
  )

  app.post<{ Params: RollParams; Body: SourceBody }>(
    '/api/rolls/:rollId/source',
    async (request, reply) => {
      const userId = await deps.authenticate(request, reply)
      if (!userId) return
      const roll = parseRoll(request.body?.roll)
      const folder = parseFolder(request.body?.folder)
      if (!roll || !folder || !uuidPattern.test(request.params.rollId)) {
        return reply.code(400).send({ error: 'Request Error' })
      }

      try {
        const remote = await snapshot(userId, folder.path, deps)
        if (!remote) return reply.code(401).send({ error: 'BAIDU_REAUTH_REQUIRED' })
        const createdAt = deps.clock.now()
        const diff = planSync({
          existing: { photos: [], assets: [] },
          remote: remote.files,
          now: createdAt.toISOString(),
        })
        const run = await deps.sources.createRemoteRoll({
          userId,
          rollId: request.params.rollId,
          connectionId: remote.connectionId,
          roll,
          folder,
          diff,
          createdAt: createdAt.toISOString(),
          expiresAt: expiresAt(createdAt),
        })
        return reply.code(201).send(run)
      } catch (error) {
        const providerError = sendBaiduProviderError(reply, error)
        if (providerError) return providerError
        if (error instanceof SyncSafetyLimitError) {
          return reply.code(413).send({ error: error.code })
        }
        if (error instanceof SourceConflictError) {
          return reply.code(409).send({ error: 'SOURCE_ALREADY_LINKED' })
        }
        return reply.code(502).send({ error: 'SOURCE_UNAVAILABLE' })
      }
    },
  )

  app.post<{ Params: RollParams }>(
    '/api/rolls/:rollId/sync/plan',
    async (request, reply) => {
      const userId = await deps.authenticate(request, reply)
      if (!userId) return
      if (!uuidPattern.test(request.params.rollId)) {
        return reply.code(400).send({ error: 'Request Error' })
      }
      const source = await deps.sources.findSource(userId, request.params.rollId)
      if (!source) return reply.code(404).send({ error: 'SOURCE_NOT_FOUND' })
      const planningToken = await deps.sources.beginPlanning(userId, source.rollId)
      if (!planningToken) return reply.code(409).send({ error: 'SYNC_BUSY' })

      try {
        const remote = await snapshot(userId, source.folderPath, deps)
        if (!remote || remote.connectionId !== source.connectionId) {
          return reply.code(401).send({ error: 'BAIDU_REAUTH_REQUIRED' })
        }
        const existing = await deps.sources.findExistingState(userId, source.rollId)
        const createdAt = deps.clock.now()
        const diff = planSync({ existing, remote: remote.files, now: createdAt.toISOString() })
        return deps.sources.savePlan({
          userId,
          rollId: source.rollId,
          planningToken,
          diff,
          createdAt: createdAt.toISOString(),
          expiresAt: expiresAt(createdAt),
        })
      } catch (error) {
        const providerError = sendBaiduProviderError(reply, error)
        if (providerError) return providerError
        if (error instanceof SyncSafetyLimitError) {
          return reply.code(413).send({ error: error.code })
        }
        if (error instanceof StaleSyncPlanError) {
          return reply.code(409).send({ error: 'SYNC_PLAN_SUPERSEDED' })
        }
        return reply.code(502).send({ error: 'SOURCE_UNAVAILABLE' })
      } finally {
        try {
          await deps.sources.cancelPlanning(userId, source.rollId, planningToken)
        } catch {
          // A successful plan already cleared the token; cleanup is best effort on failures.
        }
      }
    },
  )

  app.post<{ Params: RollParams; Body: ApplyBody }>(
    '/api/rolls/:rollId/sync/apply',
    async (request, reply) => {
      const userId = await deps.authenticate(request, reply)
      if (!userId) return
      if (
        !uuidPattern.test(request.params.rollId) ||
        typeof request.body?.syncRunId !== 'string' ||
        !uuidPattern.test(request.body.syncRunId)
      ) {
        return reply.code(400).send({ error: 'Request Error' })
      }
      try {
        return await applySync(request.body.syncRunId, userId, {
          repository: deps.sources,
          rollId: request.params.rollId,
          now: () => deps.clock.now(),
        })
      } catch (error) {
        if (error instanceof SyncApplyError) {
          const status = error.code === 'SYNC_RUN_NOT_FOUND'
            ? 404
            : error.code === 'SYNC_PLAN_EXPIRED' ? 410 : 409
          return reply.code(status).send({ error: error.code })
        }
        throw error
      }
    },
  )
}
