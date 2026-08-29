import type { CloudConnection } from '@frame-index/baidu-contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { createConnectorApp } from '../app.js'
import { FakeBaiduProvider } from '../baidu/fake-provider.js'
import { BaiduProviderError, type BaiduProvider } from '../baidu/provider.js'
import type {
  ConnectedCredentialInput,
  ConnectedAccountInput,
  ConnectionRepository,
  StoredCredential,
  StoredCredentialInput,
} from '../repositories/connections.js'
import { openCredential } from '../security/credentials.js'
import { InMemoryOAuthStateStore } from '../oauth/state-store.js'

const key = Buffer.alloc(32, 4)

class MemoryRepositories implements ConnectionRepository {
  readonly connections = new Map<string, CloudConnection>()
  readonly credentials = new Map<string, StoredCredential>()

  async findForUser(userId: string): Promise<CloudConnection | null> {
    return this.connections.get(userId) ?? null
  }

  async saveConnected(input: ConnectedAccountInput): Promise<CloudConnection> {
    const previous = this.connections.get(input.userId)
    const connection: CloudConnection = {
      id: previous?.id ?? `connection-${input.userId}`,
      ownerId: input.userId,
      provider: 'baidu',
      accountLabel: input.accountLabel,
      status: 'connected',
      grantedScopes: input.grantedScopes,
      lastSyncedAt: previous?.lastSyncedAt ?? null,
      createdAt: previous?.createdAt ?? input.updatedAt,
      updatedAt: input.updatedAt,
    }
    this.connections.set(input.userId, connection)
    return connection
  }

  async markNeedsReauth(userId: string, updatedAt: string): Promise<void> {
    const previous = this.connections.get(userId)
    if (previous) {
      this.connections.set(userId, { ...previous, status: 'needs_reauth', updatedAt })
    }
  }

  async saveForUser(userId: string, input: StoredCredentialInput): Promise<void> {
    const connection = this.connections.get(userId)
    if (!connection) throw new Error('Connection ownership is required')
    this.credentials.set(userId, {
      connectionId: connection.id,
      ...input,
    })
  }

  async saveConnectedWithCredential(input: ConnectedCredentialInput): Promise<CloudConnection> {
    const previous = this.connections.get(input.userId)
    const connection: CloudConnection = {
      id: previous?.id ?? `connection-${input.userId}`,
      ownerId: input.userId,
      provider: 'baidu',
      accountLabel: input.accountLabel,
      status: 'connected',
      grantedScopes: input.grantedScopes,
      lastSyncedAt: previous?.lastSyncedAt ?? null,
      createdAt: previous?.createdAt ?? input.updatedAt,
      updatedAt: input.updatedAt,
    }
    this.connections.set(input.userId, connection)
    this.credentials.set(input.userId, {
      connectionId: connection.id,
      ...input.credential,
    })
    return connection
  }

  async findCredentialForUser(userId: string): Promise<StoredCredential | null> {
    return this.credentials.get(userId) ?? null
  }

  async replaceCredentialIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    input: StoredCredentialInput,
  ): Promise<boolean> {
    const current = this.credentials.get(userId)
    if (
      !current ||
      current.connectionId !== connectionId ||
      current.encryptedRefreshToken !== expectedEncryptedRefreshToken
    ) return false
    this.credentials.set(userId, { connectionId, ...input })
    return true
  }

  async markNeedsReauthIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    updatedAt: string,
  ): Promise<boolean> {
    const current = this.credentials.get(userId)
    if (
      !current ||
      current.connectionId !== connectionId ||
      current.encryptedRefreshToken !== expectedEncryptedRefreshToken
    ) return false
    await this.markNeedsReauth(userId, updatedAt)
    return true
  }
}

function buildHarness(options: { failAtomicPersistence?: boolean; provider?: BaiduProvider; redirectUri?: string } = {}) {
  let current = new Date('2026-08-26T02:00:00.000Z')
  const repositories = new MemoryRepositories()
  const app = createConnectorApp({
    async verifyUser(token) {
      if (token === 'alice-token') return { userId: 'alice' }
      if (token === 'bob-token') return { userId: 'bob' }
      throw new Error('Invalid token')
    },
    connections: repositories,
    credentials: {
      findForUser: (userId) => repositories.findCredentialForUser(userId),
      saveForUser: async (userId, input) => {
        if (options.failAtomicPersistence) throw new Error('private credential write failed')
        await repositories.saveForUser(userId, input)
      },
      saveConnectedWithCredential: async (input) => {
        if (options.failAtomicPersistence) throw new Error('private credential write failed')
        return repositories.saveConnectedWithCredential(input)
      },
      replaceCredentialIfCurrent: (userId, connectionId, expectedEncryptedRefreshToken, input) =>
        repositories.replaceCredentialIfCurrent(
          userId,
          connectionId,
          expectedEncryptedRefreshToken,
          input,
        ),
      markNeedsReauthIfCurrent: (
        userId,
        connectionId,
        expectedEncryptedRefreshToken,
        updatedAt,
      ) => repositories.markNeedsReauthIfCurrent(
        userId,
        connectionId,
        expectedEncryptedRefreshToken,
        updatedAt,
      ),
    },
    clock: { now: () => current },
    provider: options.provider ?? new FakeBaiduProvider('http://connector.internal', { now: () => current }),
    oauthStates: new InMemoryOAuthStateStore(),
    publicUrl: 'https://frame.example',
    redirectUri: options.redirectUri ?? 'http://connector.internal/api/baidu/oauth/callback',
    credentialKeys: new Map([[1, key]]),
    activeCredentialKeyVersion: 1,
    enableFakeConsent: true,
  })
  return {
    app,
    repositories,
    advance(milliseconds: number) {
      current = new Date(current.getTime() + milliseconds)
    },
  }
}

const apps: ReturnType<typeof createConnectorApp>[] = []

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

async function start(app: ReturnType<typeof createConnectorApp>, token = 'alice-token') {
  const response = await app.inject({
    method: 'POST',
    url: '/api/baidu/oauth/start',
    headers: { authorization: `Bearer ${token}` },
  })
  expect(response.statusCode).toBe(200)
  return { response, authorizeUrl: new URL(response.json().authorizeUrl as string) }
}

function callbackCookie(response: Awaited<ReturnType<typeof start>>['response']): string {
  const value = response.headers['set-cookie']
  expect(value).toEqual(expect.stringContaining('HttpOnly'))
  expect(value).toEqual(expect.stringContaining('Secure'))
  expect(value).toEqual(expect.stringContaining('SameSite=Lax'))
  expect(value).toEqual(expect.stringContaining('Max-Age=600'))
  return typeof value === 'string' ? value.split(';', 1)[0] : 'baidu_oauth_nonce=missing'
}

describe('OAuth state lifecycle', () => {
  it('accepts a user-bound state only once and only within ten minutes', () => {
    const states = new InMemoryOAuthStateStore(() => 'fixed-state')
    const issuedAt = new Date('2026-08-26T02:00:00.000Z')

    const state = states.issue('alice', 'browser-nonce', issuedAt)

    expect(
      states.consume(state, 'browser-nonce', new Date('2026-08-26T02:09:59.999Z'), 'alice'),
    ).toEqual({ userId: 'alice' })
    expect(states.consume(state, 'browser-nonce', issuedAt, 'alice')).toBeNull()

    const expired = states.issue('alice', 'browser-nonce', issuedAt)
    expect(
      states.consume(expired, 'browser-nonce', new Date('2026-08-26T02:10:00.000Z'), 'alice'),
    ).toBeNull()
  })

  it('rejects and burns a state presented by a different authenticated user', () => {
    const states = new InMemoryOAuthStateStore(() => 'user-bound-state')
    const now = new Date('2026-08-26T02:00:00.000Z')
    const state = states.issue('alice', 'browser-nonce', now)

    expect(states.consume(state, 'browser-nonce', now, 'bob')).toBeNull()
    expect(states.consume(state, 'browser-nonce', now, 'alice')).toBeNull()
  })

  it('purges abandoned expired states before issuing a replacement', () => {
    const generated = ['reusable-state', 'reusable-state', 'fallback-state']
    const states = new InMemoryOAuthStateStore(() => generated.shift() ?? 'unexpected-state')
    const issuedAt = new Date('2026-08-26T02:00:00.000Z')

    expect(states.issue('alice', 'first-browser', issuedAt)).toBe('reusable-state')
    expect(states.issue('alice', 'second-browser', new Date('2026-08-26T02:10:00.001Z')))
      .toBe('reusable-state')
  })
})

describe('OAuth routes', () => {
  it('completes an authenticated one-time OOB authorization without a callback cookie', async () => {
    const harness = buildHarness({ redirectUri: 'oob' })
    apps.push(harness.app)
    const { response: startResponse, authorizeUrl } = await start(harness.app)
    const startBody = startResponse.json() as { flow: string; state: string }

    expect(startBody.flow).toBe('manual')
    expect(startBody.state).toBe(authorizeUrl.searchParams.get('state'))
    expect(authorizeUrl.searchParams.get('redirect_uri')).toBe('oob')
    expect(startResponse.headers['set-cookie']).toBeUndefined()

    const complete = await harness.app.inject({
      method: 'POST',
      url: '/api/baidu/oauth/complete',
      headers: { authorization: 'Bearer alice-token' },
      payload: { code: 'fake-code', state: startBody.state },
    })

    expect(complete.statusCode).toBe(204)
    expect(harness.repositories.connections.get('alice')).toMatchObject({
      ownerId: 'alice',
      status: 'connected',
    })

    const replay = await harness.app.inject({
      method: 'POST',
      url: '/api/baidu/oauth/complete',
      headers: { authorization: 'Bearer alice-token' },
      payload: { code: 'fake-code', state: startBody.state },
    })
    expect(replay.statusCode).toBe(403)
  })

  it('does not register deterministic consent when fake mode is disabled', async () => {
    const harness = buildHarness()
    apps.push(harness.app)
    const disabled = createConnectorApp({
      async verifyUser() { return { userId: 'alice' } },
      connections: harness.repositories,
      credentials: {
        findForUser: (userId) => harness.repositories.findCredentialForUser(userId),
        saveForUser: (userId, input) => harness.repositories.saveForUser(userId, input),
        saveConnectedWithCredential: (input) => harness.repositories.saveConnectedWithCredential(input),
        replaceCredentialIfCurrent: (userId, connectionId, expected, input) =>
          harness.repositories.replaceCredentialIfCurrent(userId, connectionId, expected, input),
        markNeedsReauthIfCurrent: (userId, connectionId, expected, updatedAt) =>
          harness.repositories.markNeedsReauthIfCurrent(userId, connectionId, expected, updatedAt),
      },
      clock: { now: () => new Date('2026-08-26T02:00:00.000Z') },
      provider: new FakeBaiduProvider('http://connector.internal'),
      oauthStates: new InMemoryOAuthStateStore(),
      publicUrl: 'https://frame.example',
      redirectUri: 'http://connector.internal/api/baidu/oauth/callback',
      credentialKeys: new Map([[1, key]]),
      activeCredentialKeyVersion: 1,
      enableFakeConsent: false,
    })
    apps.push(disabled)

    const response = await disabled.inject({
      method: 'GET',
      url: '/api/baidu/oauth/fake-consent?state=blocked',
    })

    expect(response.statusCode).toBe(404)
  })
  it('exchanges the code and persists only encrypted credentials before redirecting', async () => {
    const harness = buildHarness()
    apps.push(harness.app)
    const { response: startResponse, authorizeUrl } = await start(harness.app)
    const cookie = callbackCookie(startResponse)
    const state = authorizeUrl.searchParams.get('state')

    expect(startResponse.statusCode).toBe(200)
    expect(authorizeUrl.pathname).toBe('/api/baidu/oauth/fake-consent')
    expect(state).toBeTruthy()

    const consent = await harness.app.inject({
      method: 'GET',
      url: `${authorizeUrl.pathname}${authorizeUrl.search}`,
    })
    expect(consent.statusCode).toBe(302)
    const callback = await harness.app.inject({
      method: 'GET',
      url: consent.headers.location!,
      headers: { cookie },
    })

    expect(callback.statusCode).toBe(302)
    expect(callback.headers.location).toBe('https://frame.example/?baidu=connected')
    expect(harness.repositories.connections.get('alice')).toMatchObject({
      ownerId: 'alice',
      accountLabel: 'Deterministic Baidu Account',
      status: 'connected',
      grantedScopes: ['basic', 'netdisk'],
    })
    const stored = harness.repositories.credentials.get('alice')!
    expect(stored.encryptedAccessToken).not.toContain('fake-access-token')
    expect(stored.encryptedRefreshToken).not.toContain('fake-refresh-token')
    expect(openCredential(stored.encryptedAccessToken, new Map([[1, key]]))).toBe(
      'fake-access-token',
    )
    expect(openCredential(stored.encryptedRefreshToken, new Map([[1, key]]))).toBe(
      'fake-refresh-token',
    )
    expect(callback.body).not.toContain('fake-access-token')
    expect(callback.headers['set-cookie']).toEqual(expect.stringContaining('Max-Age=0'))

    const replay = await harness.app.inject({
      method: 'GET',
      url: `/api/baidu/oauth/callback?code=fake-code&state=${encodeURIComponent(state!)}`,
      headers: { cookie },
    })
    expect(replay.statusCode).toBe(400)
  })

  it('returns the stable rate-limit contract when Baidu throttles code exchange', async () => {
    const provider = Object.assign(new FakeBaiduProvider('http://connector.internal'), {
      async exchangeCode() {
        throw new BaiduProviderError('BAIDU_RATE_LIMITED', 'private provider detail', 5)
      },
    })
    const harness = buildHarness({ provider })
    apps.push(harness.app)
    const { response: startResponse, authorizeUrl } = await start(harness.app)
    const cookie = callbackCookie(startResponse)
    const consent = await harness.app.inject({
      method: 'GET', url: `${authorizeUrl.pathname}${authorizeUrl.search}`,
    })

    const callback = await harness.app.inject({
      method: 'GET', url: consent.headers.location!, headers: { cookie },
    })

    expect(callback.statusCode).toBe(429)
    expect(callback.headers['retry-after']).toBe('5')
    expect(callback.json()).toEqual({ error: 'BAIDU_RATE_LIMITED' })
    expect(callback.body).not.toContain('private provider detail')
  })

  it('burns a state when the callback nonce cookie is missing', async () => {
    const harness = buildHarness()
    apps.push(harness.app)
    const { response: startResponse, authorizeUrl } = await start(harness.app)
    const cookie = callbackCookie(startResponse)
    const state = authorizeUrl.searchParams.get('state')!
    const url = `/api/baidu/oauth/callback?code=fake-code&state=${encodeURIComponent(state)}`

    const missing = await harness.app.inject({ method: 'GET', url })
    const replay = await harness.app.inject({ method: 'GET', url, headers: { cookie } })

    expect(missing.statusCode).toBe(400)
    expect(missing.headers['set-cookie']).toEqual(expect.stringContaining('Max-Age=0'))
    expect(replay.statusCode).toBe(400)
    expect(harness.repositories.connections.size).toBe(0)
  })

  it('burns a state when the callback nonce cookie is wrong', async () => {
    const harness = buildHarness()
    apps.push(harness.app)
    const { response: startResponse, authorizeUrl } = await start(harness.app)
    const cookie = callbackCookie(startResponse)
    const state = authorizeUrl.searchParams.get('state')!
    const url = `/api/baidu/oauth/callback?code=fake-code&state=${encodeURIComponent(state)}`

    const wrong = await harness.app.inject({
      method: 'GET',
      url,
      headers: { cookie: 'baidu_oauth_nonce=wrong-browser-session' },
    })
    const replay = await harness.app.inject({ method: 'GET', url, headers: { cookie } })

    expect(wrong.statusCode).toBe(400)
    expect(replay.statusCode).toBe(400)
    expect(harness.repositories.connections.size).toBe(0)
  })

  it('rejects a callback state presented with a different authenticated user', async () => {
    const harness = buildHarness()
    apps.push(harness.app)
    const { response: startResponse, authorizeUrl } = await start(harness.app)
    const cookie = callbackCookie(startResponse)
    const state = authorizeUrl.searchParams.get('state')!

    const response = await harness.app.inject({
      method: 'GET',
      url: `/api/baidu/oauth/callback?code=fake-code&state=${encodeURIComponent(state)}`,
      headers: { authorization: 'Bearer bob-token', cookie },
    })

    expect(response.statusCode).toBe(403)
    expect(harness.repositories.connections.size).toBe(0)
  })

  it('rejects a state after its ten-minute lifetime', async () => {
    const harness = buildHarness()
    apps.push(harness.app)
    const { response: startResponse, authorizeUrl } = await start(harness.app)
    const cookie = callbackCookie(startResponse)
    const state = authorizeUrl.searchParams.get('state')!
    harness.advance(10 * 60 * 1000 + 1)

    const response = await harness.app.inject({
      method: 'GET',
      url: `/api/baidu/oauth/callback?code=fake-code&state=${encodeURIComponent(state)}`,
      headers: { cookie },
    })

    expect(response.statusCode).toBe(400)
    expect(harness.repositories.connections.size).toBe(0)
  })

  it('leaves both connection and credentials unchanged when atomic persistence fails', async () => {
    const harness = buildHarness({ failAtomicPersistence: true })
    apps.push(harness.app)
    const priorConnection: CloudConnection = {
      id: 'connection-alice',
      ownerId: 'alice',
      provider: 'baidu',
      accountLabel: 'Prior account',
      status: 'needs_reauth',
      grantedScopes: ['basic'],
      lastSyncedAt: null,
      createdAt: '2026-08-25T00:00:00.000Z',
      updatedAt: '2026-08-25T00:00:00.000Z',
    }
    const priorCredential: StoredCredential = {
      connectionId: priorConnection.id,
      encryptedAccessToken: 'prior-sealed-access',
      encryptedRefreshToken: 'prior-sealed-refresh',
      tokenExpiresAt: '2026-08-25T01:00:00.000Z',
      keyVersion: 1,
      updatedAt: '2026-08-25T00:00:00.000Z',
    }
    harness.repositories.connections.set('alice', priorConnection)
    harness.repositories.credentials.set('alice', priorCredential)
    const { response: startResponse, authorizeUrl } = await start(harness.app)
    const cookie = callbackCookie(startResponse)
    const state = authorizeUrl.searchParams.get('state')!

    const response = await harness.app.inject({
      method: 'GET',
      url: `/api/baidu/oauth/callback?code=fake-code&state=${encodeURIComponent(state)}`,
      headers: { cookie },
    })

    expect(response.statusCode).toBe(500)
    expect(harness.repositories.connections.get('alice')).toEqual(priorConnection)
    expect(harness.repositories.credentials.get('alice')).toEqual(priorCredential)
  })
})
