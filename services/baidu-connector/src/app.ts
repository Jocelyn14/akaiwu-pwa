import type { CloudConnection } from '@frame-index/baidu-contracts'
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify'
import { AuthVerificationUnavailable, extractBearerToken } from './auth/verify-user.js'
import type { BaiduProvider } from './baidu/provider.js'
import type { OAuthStateStore } from './oauth/state-store.js'
import type {
  ConnectionDisconnector,
  ConnectionRepository,
  CredentialRepository,
  MutableConnectionRepository,
  MutableCredentialRepository,
} from './repositories/connections.js'
import type { SourceRepository } from './repositories/sources.js'
import { registerFolderRoutes } from './routes/folders.js'
import { BaiduCredentialAccess } from './routes/credential-access.js'
import { registerOAuthRoutes } from './routes/oauth.js'
import { registerPreviewRoutes, type PreviewRetryRepository } from './routes/previews.js'
import { registerSyncRoutes } from './routes/sync.js'

export interface ConnectorDependencies {
  verifyUser(token: string): Promise<{ userId: string }>
  connections: ConnectionRepository & Partial<MutableConnectionRepository>
  credentials: CredentialRepository & Partial<MutableCredentialRepository & ConnectionDisconnector>
  clock: { now(): Date }
  provider?: BaiduProvider
  oauthStates?: OAuthStateStore
  publicUrl?: string
  redirectUri?: string
  credentialKeys?: Map<number, Buffer>
  activeCredentialKeyVersion?: number
  enableFakeConsent?: boolean
  sources?: SourceRepository
  previewRetries?: PreviewRetryRepository
  userRateLimit?: UserRateLimitConfig
  audit?: (event: AuditEvent) => void
}

export interface UserRateLimitConfig {
  maxRequests: number
  windowMs: number
  maxUsers: number
}

export interface AuditEvent {
  occurredAt: string
  requestId: string
  actorId: string | null
  action: string
  outcome: 'succeeded' | 'rejected' | 'failed' | 'rate_limited'
  statusCode: number
}

interface RateBucket {
  startedAt: number
  requests: number
}

class UserRateLimiter {
  private readonly buckets = new Map<string, RateBucket>()

  constructor(private readonly config: UserRateLimitConfig) {}

  consume(userId: string, now: number): { allowed: boolean; retryAfterSeconds: number } {
    let bucket = this.buckets.get(userId)
    if (bucket && now - bucket.startedAt >= this.config.windowMs) {
      this.buckets.delete(userId)
      bucket = undefined
    }
    if (!bucket) {
      this.removeExpired(now)
      if (this.buckets.size >= this.config.maxUsers) {
        return { allowed: false, retryAfterSeconds: Math.ceil(this.config.windowMs / 1_000) }
      }
      bucket = { startedAt: now, requests: 0 }
      this.buckets.set(userId, bucket)
    }
    if (bucket.requests >= this.config.maxRequests) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(
          (bucket.startedAt + this.config.windowMs - now) / 1_000,
        )),
      }
    }
    bucket.requests += 1
    return { allowed: true, retryAfterSeconds: 0 }
  }

  private removeExpired(now: number): void {
    for (const [userId, bucket] of this.buckets) {
      if (now - bucket.startedAt >= this.config.windowMs) this.buckets.delete(userId)
    }
  }
}

const auditActions = new Map<string, string>([
  ['GET /api/health', 'connector.health_checked'],
  ['GET /api/baidu/connection', 'security.connection_viewed'],
  ['DELETE /api/baidu/connection', 'security.connection_disconnected'],
  ['POST /api/baidu/oauth/start', 'security.oauth_started'],
  ['POST /api/baidu/oauth/complete', 'security.oauth_completed'],
  ['GET /api/baidu/folders', 'sync.folder_browsed'],
  ['DELETE /api/rolls/:rollId/source', 'sync.source_removed'],
  ['POST /api/rolls/:rollId/source', 'sync.source_created'],
  ['POST /api/rolls/:rollId/sync/plan', 'sync.planned'],
  ['POST /api/rolls/:rollId/sync/apply', 'sync.applied'],
  ['POST /api/photos/:photoId/preview/retry', 'preview.retried'],
])

export function auditActionFor(method: string, routeUrl: string): string {
  return auditActions.get(`${method.toUpperCase()} ${routeUrl}`) ?? 'connector.request'
}

function publicConnection(connection: CloudConnection): CloudConnection {
  return {
    id: connection.id,
    ownerId: connection.ownerId,
    provider: connection.provider,
    accountLabel: connection.accountLabel,
    status: connection.status,
    grantedScopes: connection.grantedScopes,
    lastSyncedAt: connection.lastSyncedAt,
    createdAt: connection.createdAt,
    updatedAt: connection.updatedAt,
  }
}

function isMutableConnectionRepository(
  repository: ConnectionRepository,
): repository is MutableConnectionRepository {
  const candidate = repository as Partial<MutableConnectionRepository>
  return (
    typeof candidate.saveConnected === 'function' &&
    typeof candidate.markNeedsReauth === 'function'
  )
}

function isMutableCredentialRepository(
  repository: CredentialRepository,
): repository is MutableCredentialRepository {
  const candidate = repository as Partial<MutableCredentialRepository>
  return (
    typeof candidate.saveForUser === 'function' &&
    typeof candidate.saveConnectedWithCredential === 'function' &&
    typeof candidate.replaceCredentialIfCurrent === 'function' &&
    typeof candidate.markNeedsReauthIfCurrent === 'function'
  )
}

function isConnectionDisconnector(
  repository: CredentialRepository,
): repository is CredentialRepository & ConnectionDisconnector {
  return typeof (repository as Partial<ConnectionDisconnector>).disconnectForUser === 'function'
}

export function createConnectorApp(deps: ConnectorDependencies): FastifyInstance {
  const app = Fastify()
  const actors = new WeakMap<FastifyRequest, string>()
  const limiter = deps.userRateLimit ? new UserRateLimiter(deps.userRateLimit) : null

  function audit(event: AuditEvent): void {
    try {
      deps.audit?.(event)
    } catch {
      // Audit transport failures must not expose request data or alter the response.
    }
  }

  app.addHook('onResponse', async (request, reply) => {
    const actorId = actors.get(request)
    if (!actorId) return
    const statusCode = reply.statusCode
    audit({
      occurredAt: deps.clock.now().toISOString(),
      requestId: String(request.id),
      actorId,
      action: statusCode === 429
        ? 'security.rate_limited'
        : auditActionFor(request.method, request.routeOptions.url ?? request.url),
      outcome: statusCode === 429
        ? 'rate_limited'
        : statusCode < 400
          ? 'succeeded'
          : statusCode < 500
            ? 'rejected'
            : 'failed',
      statusCode,
    })
  })

  app.setErrorHandler((error, _request, reply) => {
    const statusCode =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? error.statusCode
        : undefined
    if (
      typeof statusCode === 'number' &&
      Number.isInteger(statusCode) &&
      statusCode >= 400 &&
      statusCode < 500
    ) {
      return reply.code(statusCode).send({ error: 'Request Error' })
    }
    return reply.code(500).send({ error: 'Internal Server Error' })
  })

  async function authenticate(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<string | null> {
    const token = extractBearerToken(request.headers.authorization)
    if (!token) {
      await reply.code(401).send({ error: 'Unauthorized' })
      return null
    }

    try {
      const userId = (await deps.verifyUser(token)).userId
      actors.set(request, userId)
      if (limiter) {
        const limit = limiter.consume(userId, deps.clock.now().getTime())
        if (!limit.allowed) {
          await reply
            .header('retry-after', String(limit.retryAfterSeconds))
            .code(429)
            .send({ error: 'BAIDU_RATE_LIMITED' })
          return null
        }
      }
      return userId
    } catch (error) {
      if (error instanceof AuthVerificationUnavailable) {
        await reply.code(503).send({ error: 'Authentication Unavailable' })
        return null
      }
      await reply.code(401).send({ error: 'Unauthorized' })
      return null
    }
  }

  app.get('/api/health', async (request, reply) => {
    const userId = await authenticate(request, reply)
    if (!userId) return
    return { ok: true, now: deps.clock.now().toISOString() }
  })

  app.get('/api/baidu/connection', async (request, reply) => {
    const userId = await authenticate(request, reply)
    if (!userId) return
    const connection = await deps.connections.findForUser(userId)
    return { connection: connection ? publicConnection(connection) : null }
  })

  app.delete('/api/baidu/connection', async (request, reply) => {
    const userId = await authenticate(request, reply)
    if (!userId) return
    if (!isConnectionDisconnector(deps.credentials)) {
      throw new Error('Connection disconnector is unavailable')
    }
    await deps.credentials.disconnectForUser(userId, deps.clock.now().toISOString())
    return reply.code(204).send()
  })

  if (deps.previewRetries) {
    registerPreviewRoutes(app, { previews: deps.previewRetries, authenticate })
  }

  let credentialAccess: BaiduCredentialAccess | null = null
  if (
    deps.provider &&
    deps.credentialKeys &&
    deps.activeCredentialKeyVersion !== undefined &&
    isMutableConnectionRepository(deps.connections) &&
    isMutableCredentialRepository(deps.credentials)
  ) {
    credentialAccess = new BaiduCredentialAccess({
      provider: deps.provider,
      connections: deps.connections,
      credentials: deps.credentials,
      clock: deps.clock,
      credentialKeys: deps.credentialKeys,
      activeCredentialKeyVersion: deps.activeCredentialKeyVersion,
    })
  }

  if (deps.provider && deps.sources && credentialAccess) {
    registerSyncRoutes(app, {
      provider: deps.provider,
      sources: deps.sources,
      clock: deps.clock,
      access: credentialAccess,
      authenticate,
    })
  }

  if (
    deps.provider &&
    deps.publicUrl &&
    deps.redirectUri &&
    deps.credentialKeys &&
    deps.activeCredentialKeyVersion !== undefined &&
    credentialAccess &&
    isMutableConnectionRepository(deps.connections) &&
    isMutableCredentialRepository(deps.credentials)
  ) {
    const routeDependencies = {
      provider: deps.provider,
      connections: deps.connections,
      credentials: deps.credentials,
      clock: deps.clock,
      credentialKeys: deps.credentialKeys,
      activeCredentialKeyVersion: deps.activeCredentialKeyVersion,
      authenticate,
    }
    registerFolderRoutes(app, { provider: deps.provider, access: credentialAccess, authenticate })
    if (deps.oauthStates) {
      registerOAuthRoutes(app, {
        ...routeDependencies,
        states: deps.oauthStates,
        publicUrl: deps.publicUrl,
        redirectUri: deps.redirectUri,
        enableFakeConsent: deps.enableFakeConsent === true,
      })
    }
  }

  return app
}
