import type { CloudConnection } from '@frame-index/baidu-contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { auditActionFor, createConnectorApp, type AuditEvent } from './app.js'
import { AuthVerificationUnavailable } from './auth/verify-user.js'
import type {
  ConnectionDisconnector,
  ConnectionRepository,
  CredentialRepository,
  QueryExecutor,
} from './repositories/connections.js'
import {
  PostgresConnectionRepository,
  PostgresCredentialRepository,
} from './repositories/connections.js'

const aliceConnection: CloudConnection = {
  id: '11111111-1111-4111-8111-111111111111',
  ownerId: 'alice',
  provider: 'baidu',
  accountLabel: 'Alice Netdisk',
  status: 'connected',
  grantedScopes: ['basic', 'netdisk'],
  lastSyncedAt: null,
  createdAt: '2026-08-26T01:00:00.000Z',
  updatedAt: '2026-08-26T01:00:00.000Z',
}

class OwnerScopedConnections implements ConnectionRepository {
  constructor(private readonly connections: CloudConnection[]) {}

  async findForUser(userId: string): Promise<CloudConnection | null> {
    return this.connections.find((connection) => connection.ownerId === userId) ?? null
  }
}

const credentials: CredentialRepository = {
  async findForUser() {
    throw new Error('Public routes must not access credentials')
  },
}

function buildApp(
  connections: ConnectionRepository = new OwnerScopedConnections([aliceConnection]),
) {
  return createConnectorApp({
    async verifyUser(token) {
      if (token === 'alice-token') return { userId: 'alice' }
      if (token === 'bob-token') return { userId: 'bob' }
      throw new Error('Invalid token')
    },
    connections,
    credentials,
    clock: { now: () => new Date('2026-08-26T02:00:00.000Z') },
  })
}

const apps: ReturnType<typeof buildApp>[] = []

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

describe('connector authentication boundary', () => {
  it('returns 401 when the bearer token is missing', async () => {
    const app = buildApp()
    apps.push(app)

    const response = await app.inject({ method: 'GET', url: '/api/health' })

    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({ error: 'Unauthorized' })
  })

  it('returns 401 when the bearer token cannot be verified', async () => {
    const app = buildApp()
    apps.push(app)

    const response = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { authorization: 'Bearer invalid-token' },
    })

    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({ error: 'Unauthorized' })
  })

  it('returns a redacted 503 when Supabase Auth cannot verify the token', async () => {
    const app = createConnectorApp({
      async verifyUser() {
        throw new AuthVerificationUnavailable()
      },
      connections: new OwnerScopedConnections([]),
      credentials,
      clock: { now: () => new Date('2026-08-26T02:00:00.000Z') },
    })
    apps.push(app)

    const response = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { authorization: 'Bearer unverified-token' },
    })

    expect(response.statusCode).toBe(503)
    expect(response.json()).toEqual({ error: 'Authentication Unavailable' })
    expect(response.body).not.toContain('unverified-token')
  })

  it('returns authenticated health without echoing the bearer token', async () => {
    const app = buildApp()
    apps.push(app)

    const response = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { authorization: 'Bearer alice-token' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ ok: true, now: '2026-08-26T02:00:00.000Z' })
    expect(response.body).not.toContain('alice-token')
  })
})

describe('connector abuse controls and audit trail', () => {
  it('bounds requests per authenticated user and emits a secret-free rate-limit event', async () => {
    const events: AuditEvent[] = []
    const app = createConnectorApp({
      async verifyUser() { return { userId: 'alice' } },
      connections: new OwnerScopedConnections([]),
      credentials,
      clock: { now: () => new Date('2026-08-26T02:00:00.000Z') },
      userRateLimit: { maxRequests: 2, windowMs: 60_000, maxUsers: 10 },
      audit(event) { events.push(event) },
    })
    apps.push(app)

    const request = () => app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { authorization: 'Bearer never-log-this-token' },
    })
    expect((await request()).statusCode).toBe(200)
    expect((await request()).statusCode).toBe(200)
    const limited = await request()

    expect(limited.statusCode).toBe(429)
    expect(limited.headers['retry-after']).toBe('60')
    expect(limited.json()).toEqual({ error: 'BAIDU_RATE_LIMITED' })
    expect(events.at(-1)).toMatchObject({
      action: 'security.rate_limited',
      actorId: 'alice',
      outcome: 'rate_limited',
      statusCode: 429,
    })
    expect(JSON.stringify(events)).not.toContain('never-log-this-token')
  })

  it('assigns stable audit actions to connection, sync, and preview operations', () => {
    expect(auditActionFor('DELETE', '/api/baidu/connection')).toBe('security.connection_disconnected')
    expect(auditActionFor('POST', '/api/rolls/:rollId/source')).toBe('sync.source_created')
    expect(auditActionFor('POST', '/api/rolls/:rollId/sync/plan')).toBe('sync.planned')
    expect(auditActionFor('POST', '/api/rolls/:rollId/sync/apply')).toBe('sync.applied')
    expect(auditActionFor('POST', '/api/photos/:photoId/preview/retry')).toBe('preview.retried')
  })
})

describe('connection route', () => {
  it("never returns another user's connection", async () => {
    const app = buildApp()
    apps.push(app)

    const response = await app.inject({
      method: 'GET',
      url: '/api/baidu/connection',
      headers: { authorization: 'Bearer bob-token' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ connection: null })
  })

  it('returns only public connection fields even if a repository row is polluted', async () => {
    const pollutedConnection = {
      ...aliceConnection,
      access_token: 'plain-access-secret',
      refresh_token: 'plain-refresh-secret',
      client_secret: 'provider-client-secret',
      encrypted_access_token: 'encrypted-access-secret',
      encrypted_refresh_token: 'encrypted-refresh-secret',
    }
    const app = buildApp({
      async findForUser() {
        return pollutedConnection
      },
    })
    apps.push(app)

    const response = await app.inject({
      method: 'GET',
      url: '/api/baidu/connection',
      headers: { authorization: 'Bearer alice-token' },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ connection: aliceConnection })
    for (const forbidden of [
      'access_token',
      'refresh_token',
      'client_secret',
      'encrypted_access_token',
      'encrypted_refresh_token',
      'plain-access-secret',
      'plain-refresh-secret',
      'provider-client-secret',
      'encrypted-access-secret',
      'encrypted-refresh-secret',
    ]) {
      expect(response.body).not.toContain(forbidden)
    }
  })

  it('returns a generic 500 response when the repository exposes an internal error', async () => {
    const app = buildApp({
      async findForUser() {
        throw new Error('password authentication failed for user connector at db.internal')
      },
    })
    apps.push(app)

    const response = await app.inject({
      method: 'GET',
      url: '/api/baidu/connection',
      headers: { authorization: 'Bearer alice-token' },
    })

    expect(response.statusCode).toBe(500)
    expect(response.json()).toEqual({ error: 'Internal Server Error' })
    expect(response.body).not.toContain('password authentication failed')
    expect(response.body).not.toContain('db.internal')
  })

  it('preserves a thrown 4xx status while redacting its internal message', async () => {
    const app = buildApp({
      async findForUser() {
        throw Object.assign(new Error('invalid connection for private tenant alice'), {
          statusCode: 422,
        })
      },
    })
    apps.push(app)

    const response = await app.inject({
      method: 'GET',
      url: '/api/baidu/connection',
      headers: { authorization: 'Bearer alice-token' },
    })

    expect(response.statusCode).toBe(422)
    expect(response.json()).toEqual({ error: 'Request Error' })
    expect(response.body).not.toContain('private tenant')
    expect(response.body).not.toContain('alice')
  })

  it('disconnects only the authenticated owner while preserving source records', async () => {
    const state = {
      connection: { ...aliceConnection },
      hasCredential: true,
      sourceRows: ['roll-source-1'],
      photoAssets: ['asset-1'],
      previewPaths: ['alice/roll/photo.jpg'],
      marks: ['favorite', 'tag-1'],
    }
    const connections: ConnectionRepository = {
      async findForUser(userId) {
        return userId === 'alice' ? state.connection : null
      },
    }
    const credentialsWithDisconnect: CredentialRepository & ConnectionDisconnector = {
      async findForUser() {
        return null
      },
      async disconnectForUser(userId) {
        if (userId !== 'alice') return
        state.hasCredential = false
        state.connection = { ...state.connection, status: 'disconnected' }
      },
    }
    const app = createConnectorApp({
      async verifyUser(token) {
        if (token === 'alice-token') return { userId: 'alice' }
        if (token === 'bob-token') return { userId: 'bob' }
        throw new Error('invalid token')
      },
      connections,
      credentials: credentialsWithDisconnect,
      clock: { now: () => new Date('2026-08-26T02:00:00.000Z') },
    })
    apps.push(app)

    const forbidden = await app.inject({
      method: 'DELETE', url: '/api/baidu/connection',
      headers: { authorization: 'Bearer bob-token' },
    })
    expect(forbidden.statusCode).toBe(204)
    expect(state.hasCredential).toBe(true)

    const response = await app.inject({
      method: 'DELETE', url: '/api/baidu/connection',
      headers: { authorization: 'Bearer alice-token' },
    })
    expect(response.statusCode).toBe(204)
    expect(response.body).toBe('')
    expect(state).toMatchObject({
      hasCredential: false,
      connection: { status: 'disconnected' },
      sourceRows: ['roll-source-1'],
      photoAssets: ['asset-1'],
      previewPaths: ['alice/roll/photo.jpg'],
      marks: ['favorite', 'tag-1'],
    })

    const repeated = await app.inject({
      method: 'DELETE', url: '/api/baidu/connection',
      headers: { authorization: 'Bearer alice-token' },
    })
    expect(repeated.statusCode).toBe(204)
  })
})

describe('Postgres repositories', () => {
  it('scopes the public connection query to the authenticated user parameter', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = []
    const database: QueryExecutor = {
      async query<Row>(text: string, values: readonly unknown[]) {
        calls.push({ text, values })
        return {
          rows: [{
            id: aliceConnection.id,
            user_id: aliceConnection.ownerId,
            provider: 'baidu',
            account_label: aliceConnection.accountLabel,
            status: aliceConnection.status,
            granted_scopes: aliceConnection.grantedScopes,
            last_synced_at: null,
            created_at: new Date(aliceConnection.createdAt),
            updated_at: new Date(aliceConnection.updatedAt),
          }] as Row[],
        }
      },
    }

    const result = await new PostgresConnectionRepository(database).findForUser('alice')

    expect(result).toEqual(aliceConnection)
    expect(calls).toHaveLength(1)
    expect(calls[0].text).toContain('user_id = $1')
    expect(calls[0].values).toEqual(['alice'])
  })

  it('does not query private credentials when connection ownership is unproven', async () => {
    const database: QueryExecutor = {
      async query() {
        throw new Error('Private credentials must remain inaccessible')
      },
    }
    const repository = new PostgresCredentialRepository(database, {
      async findForUser() {
        return null
      },
    })

    await expect(repository.findForUser('bob')).resolves.toBeNull()
  })

  it('queries private credentials by connection ID only after ownership is proven', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = []
    const database: QueryExecutor = {
      async query<Row>(text: string, values: readonly unknown[]) {
        calls.push({ text, values })
        return {
          rows: [{
            connection_id: aliceConnection.id,
            encrypted_access_token: 'sealed-access',
            encrypted_refresh_token: 'sealed-refresh',
            token_expires_at: new Date('2026-08-27T00:00:00.000Z'),
            key_version: 2,
            updated_at: new Date('2026-08-26T01:30:00.000Z'),
          }] as Row[],
        }
      },
    }
    const repository = new PostgresCredentialRepository(database, {
      async findForUser(userId) {
        return userId === 'alice' ? aliceConnection : null
      },
    })

    const result = await repository.findForUser('alice')

    expect(result).toEqual({
      connectionId: aliceConnection.id,
      encryptedAccessToken: 'sealed-access',
      encryptedRefreshToken: 'sealed-refresh',
      tokenExpiresAt: '2026-08-27T00:00:00.000Z',
      keyVersion: 2,
      updatedAt: '2026-08-26T01:30:00.000Z',
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].text).toContain('private.cloud_credentials')
    expect(calls[0].text).toContain('connection_id = $1')
    expect(calls[0].values).toEqual([aliceConnection.id])
  })

  it('atomically deletes only an owned credential and marks only that connection disconnected', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = []
    const database: QueryExecutor = {
      async query<Row>(text: string, values: readonly unknown[]) {
        calls.push({ text, values })
        return { rows: [] as Row[] }
      },
    }
    const repository = new PostgresCredentialRepository(database, new OwnerScopedConnections([aliceConnection]))

    await repository.disconnectForUser('alice', '2026-08-26T02:00:00.000Z')

    expect(calls).toHaveLength(1)
    expect(calls[0].text).toContain('private.cloud_credentials')
    expect(calls[0].text).toContain("connection.user_id = $1")
    expect(calls[0].text).toContain("connection.provider = 'baidu'")
    expect(calls[0].text).not.toContain('roll_sources')
    expect(calls[0].text).not.toContain('photo_assets')
    expect(calls[0].values).toEqual(['alice', '2026-08-26T02:00:00.000Z'])
  })
})
