import type { CloudConnection, RemoteFolder } from '@frame-index/baidu-contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { createConnectorApp } from '../app.js'
import { FakeBaiduProvider } from '../baidu/fake-provider.js'
import {
  BaiduProviderError,
  type BaiduProvider,
  type FolderPage,
  type TokenSet,
} from '../baidu/provider.js'
import { HttpBaiduProvider } from '../baidu/http-provider.js'
import type {
  ConnectedCredentialInput,
  ConnectedAccountInput,
  ConnectionRepository,
  StoredCredential,
  StoredCredentialInput,
} from '../repositories/connections.js'
import { openCredential, sealCredential } from '../security/credentials.js'
import { BaiduCredentialAccess } from './credential-access.js'

const now = new Date('2026-08-26T02:00:00.000Z')
const key = Buffer.alloc(32, 6)

class FolderRepositories implements ConnectionRepository {
  connection: CloudConnection = {
    id: 'connection-alice',
    ownerId: 'alice',
    provider: 'baidu',
    accountLabel: 'Alice Netdisk',
    status: 'connected',
    grantedScopes: ['basic', 'netdisk'],
    lastSyncedAt: null,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  }
  credential: StoredCredential

  constructor(expiresAt: string) {
    this.credential = {
      connectionId: this.connection.id,
      encryptedAccessToken: sealCredential('fake-access-token', key, 1),
      encryptedRefreshToken: sealCredential('fake-refresh-token', key, 1),
      tokenExpiresAt: expiresAt,
      keyVersion: 1,
      updatedAt: now.toISOString(),
    }
  }

  async findForUser(userId: string): Promise<CloudConnection | null> {
    return userId === 'alice' ? this.connection : null
  }

  async saveConnected(input: ConnectedAccountInput): Promise<CloudConnection> {
    this.connection = {
      ...this.connection,
      ownerId: input.userId,
      accountLabel: input.accountLabel,
      status: 'connected',
      grantedScopes: input.grantedScopes,
      updatedAt: input.updatedAt,
    }
    return this.connection
  }

  async markNeedsReauth(userId: string, updatedAt: string): Promise<void> {
    if (userId === 'alice') {
      this.connection = { ...this.connection, status: 'needs_reauth', updatedAt }
    }
  }

  async findCredentialForUser(userId: string): Promise<StoredCredential | null> {
    return userId === 'alice' ? this.credential : null
  }

  async saveForUser(userId: string, input: StoredCredentialInput): Promise<void> {
    if (userId !== 'alice') throw new Error('Connection ownership is required')
    this.credential = { connectionId: this.connection.id, ...input }
  }

  async saveConnectedWithCredential(input: ConnectedCredentialInput): Promise<CloudConnection> {
    await this.saveConnected(input)
    await this.saveForUser(input.userId, input.credential)
    return this.connection
  }

  async replaceCredentialIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    input: StoredCredentialInput,
  ): Promise<boolean> {
    if (
      userId !== 'alice' ||
      connectionId !== this.connection.id ||
      this.credential.encryptedRefreshToken !== expectedEncryptedRefreshToken
    ) return false
    await this.saveForUser(userId, input)
    this.connection = { ...this.connection, status: 'connected', updatedAt: input.updatedAt }
    return true
  }

  async markNeedsReauthIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    updatedAt: string,
  ): Promise<boolean> {
    if (
      userId !== 'alice' ||
      connectionId !== this.connection.id ||
      this.credential.encryptedRefreshToken !== expectedEncryptedRefreshToken
    ) return false
    await this.markNeedsReauth(userId, updatedAt)
    return true
  }
}

function providerWith(overrides: Partial<BaiduProvider> = {}): BaiduProvider {
  return Object.assign(
    new FakeBaiduProvider('http://connector.internal', { now: () => now }),
    overrides,
  )
}

function buildApp(repositories: FolderRepositories, provider: BaiduProvider) {
  return createConnectorApp({
    async verifyUser(token) {
      if (token === 'alice-token') return { userId: 'alice' }
      throw new Error('Invalid token')
    },
    connections: repositories,
    credentials: {
      findForUser: (userId) => repositories.findCredentialForUser(userId),
      saveForUser: (userId, input) => repositories.saveForUser(userId, input),
      saveConnectedWithCredential: (input) => repositories.saveConnectedWithCredential(input),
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
    clock: { now: () => now },
    provider,
    publicUrl: 'https://frame.example',
    redirectUri: 'http://connector.internal/api/baidu/oauth/callback',
    credentialKeys: new Map([[1, key]]),
    activeCredentialKeyVersion: 1,
  })
}

const apps: ReturnType<typeof createConnectorApp>[] = []
afterEach(async () => Promise.all(apps.splice(0).map((app) => app.close())))

async function folders(app: ReturnType<typeof createConnectorApp>, cursor?: string) {
  const suffix = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
  return app.inject({
    method: 'GET',
    url: `/api/baidu/folders?parent_id=root${suffix}`,
    headers: { authorization: 'Bearer alice-token' },
  })
}

describe('folder route', () => {
  it.each([
    '/api/baidu/folders?parent_id=%20%20',
    `/api/baidu/folders?parent_id=${'x'.repeat(2049)}`,
    '/api/baidu/folders?parent_id=root&cursor=%20',
    `/api/baidu/folders?parent_id=root&cursor=${'x'.repeat(257)}`,
    '/api/baidu/folders?parent_id=root&parent_id=other',
  ])('rejects malformed scalar folder query values: %s', async (url) => {
    const repositories = new FolderRepositories('2026-08-26T03:00:00.000Z')
    const app = buildApp(repositories, providerWith())
    apps.push(app)

    const response = await app.inject({
      method: 'GET',
      url,
      headers: { authorization: 'Bearer alice-token' },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({ error: 'Request Error' })
  })
  it('does not mark a connection needs_reauth when the preview deadline aborts refresh', async () => {
    const repositories = new FolderRepositories('2026-08-26T02:00:30.000Z')
    let refreshStarted: () => void = () => undefined
    const didStart = new Promise<void>((resolve) => { refreshStarted = resolve })
    const access = new BaiduCredentialAccess({
      provider: providerWith({
        async refreshToken(_refreshToken, signal): Promise<TokenSet> {
          refreshStarted()
          await new Promise<void>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('deadline')), { once: true })
          })
          throw new Error('unreachable')
        },
      }),
      connections: repositories,
      credentials: {
        findForUser: (userId) => repositories.findCredentialForUser(userId),
        saveForUser: (userId, input) => repositories.saveForUser(userId, input),
        saveConnectedWithCredential: (input) => repositories.saveConnectedWithCredential(input),
        replaceCredentialIfCurrent: (userId, connectionId, expected, input) =>
          repositories.replaceCredentialIfCurrent(userId, connectionId, expected, input),
        markNeedsReauthIfCurrent: (userId, connectionId, expected, updatedAt) =>
          repositories.markNeedsReauthIfCurrent(userId, connectionId, expected, updatedAt),
      },
      clock: { now: () => now },
      credentialKeys: new Map([[1, key]]),
      activeCredentialKeyVersion: 1,
    })
    const deadline = new AbortController()

    const pending = access.get('alice', deadline.signal)
    await didStart
    deadline.abort()

    await expect(pending).rejects.toThrow()
    expect(repositories.connection.status).toBe('connected')
  })

  it('returns the deterministic two-page folder fixture without credential fields', async () => {
    const repositories = new FolderRepositories('2026-08-26T03:00:00.000Z')
    const app = buildApp(repositories, providerWith())
    apps.push(app)

    const first = await folders(app)
    const second = await folders(app, 'page-2')

    expect(first.statusCode).toBe(200)
    expect(first.json()).toEqual({
      items: [
        {
          id: 'folder-film',
          name: 'Film',
          path: '/Film',
          webUrl: 'https://pan.baidu.com/disk/main#/index?path=%2FFilm',
        },
        { id: 'folder-scans', name: 'Scans', path: '/Scans', webUrl: null },
      ],
      nextCursor: 'page-2',
    })
    expect(second.json()).toEqual({
      items: [
        {
          id: 'folder-archive',
          name: 'Archive',
          path: '/Archive',
          webUrl: 'https://pan.baidu.com/disk/main#/index?path=%2FArchive',
        },
      ],
      nextCursor: null,
    })
    expect(first.body).not.toContain('fake-access-token')
    expect(first.body).not.toContain('encryptedAccessToken')
  })

  it('refreshes credentials expiring within sixty seconds before listing folders', async () => {
    const repositories = new FolderRepositories('2026-08-26T02:00:30.000Z')
    const app = buildApp(repositories, providerWith())
    apps.push(app)

    const response = await folders(app)

    expect(response.statusCode).toBe(200)
    expect(openCredential(repositories.credential.encryptedAccessToken, new Map([[1, key]]))).toBe(
      'fake-refreshed-access-token',
    )
    expect(openCredential(repositories.credential.encryptedRefreshToken, new Map([[1, key]]))).toBe(
      'fake-refreshed-refresh-token',
    )
    expect(repositories.credential.tokenExpiresAt).toBe('2026-08-26T04:00:00.000Z')
  })

  it('retains the existing refresh token when a refresh response omits rotation', async () => {
    const repositories = new FolderRepositories('2026-08-26T02:00:30.000Z')
    const app = buildApp(
      repositories,
      providerWith({
        async refreshToken(): Promise<TokenSet> {
          return {
            accessToken: 'replacement-access-token',
            expiresAt: new Date('2026-08-26T04:00:00.000Z'),
            scopes: ['basic', 'netdisk'],
          } as TokenSet
        },
      }),
    )
    apps.push(app)

    const response = await folders(app)

    expect(response.statusCode).toBe(200)
    expect(openCredential(repositories.credential.encryptedRefreshToken, new Map([[1, key]]))).toBe(
      'fake-refresh-token',
    )
  })

  it('serializes refresh per connection so a stale loser cannot require reauthorization', async () => {
    const repositories = new FolderRepositories('2026-08-26T02:00:30.000Z')
    let refreshCalls = 0
    const app = buildApp(
      repositories,
      providerWith({
        async refreshToken(): Promise<TokenSet> {
          refreshCalls += 1
          if (refreshCalls > 1) {
            throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'stale refresh rejected')
          }
          return {
            accessToken: 'winner-access-token',
            refreshToken: 'winner-refresh-token',
            expiresAt: new Date('2026-08-26T04:00:00.000Z'),
            scopes: ['basic', 'netdisk'],
          }
        },
      }),
    )
    apps.push(app)

    const responses = await Promise.all([folders(app), folders(app)])

    expect(responses.map((response) => response.statusCode)).toEqual([200, 200])
    expect(refreshCalls).toBe(1)
    expect(repositories.connection.status).toBe('connected')
    expect(openCredential(repositories.credential.encryptedAccessToken, new Map([[1, key]]))).toBe(
      'winner-access-token',
    )
  })

  it('does not overwrite a concurrent winner that has the same update timestamp', async () => {
    const repositories = new FolderRepositories('2026-08-26T02:00:30.000Z')
    const app = buildApp(
      repositories,
      providerWith({
        async refreshToken(): Promise<TokenSet> {
          repositories.credential = {
            ...repositories.credential,
            encryptedAccessToken: sealCredential('concurrent-winner-access', key, 1),
            encryptedRefreshToken: sealCredential('concurrent-winner-refresh', key, 1),
            tokenExpiresAt: '2026-08-26T05:00:00.000Z',
          }
          return {
            accessToken: 'stale-loser-access',
            refreshToken: 'stale-loser-refresh',
            expiresAt: new Date('2026-08-26T04:00:00.000Z'),
            scopes: ['basic', 'netdisk'],
          }
        },
      }),
    )
    apps.push(app)

    const response = await folders(app)

    expect(response.statusCode).toBe(200)
    expect(openCredential(repositories.credential.encryptedAccessToken, new Map([[1, key]]))).toBe(
      'concurrent-winner-access',
    )
    expect(repositories.connection.status).toBe('connected')
  })

  it('marks the connection needs_reauth only when refresh authorization is definitively invalid', async () => {
    const repositories = new FolderRepositories('2026-08-26T02:00:30.000Z')
    const app = buildApp(
      repositories,
      providerWith({
        async refreshToken(): Promise<TokenSet> {
          throw new BaiduProviderError('BAIDU_AUTH_INVALID', 'raw provider secret')
        },
      }),
    )
    apps.push(app)

    const response = await folders(app)

    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({ error: 'BAIDU_REAUTH_REQUIRED' })
    expect(repositories.connection.status).toBe('needs_reauth')
    expect(response.body).not.toContain('raw provider secret')
  })

  it('keeps the connection connected when refresh fails transiently', async () => {
    const repositories = new FolderRepositories('2026-08-26T02:00:30.000Z')
    const app = buildApp(repositories, providerWith({
      async refreshToken(): Promise<TokenSet> {
        throw new BaiduProviderError('BAIDU_PROVIDER_UNAVAILABLE', 'private timeout detail')
      },
    }))
    apps.push(app)

    const response = await folders(app)

    expect(response.statusCode).toBe(502)
    expect(response.json()).toEqual({ error: 'BAIDU_PROVIDER_UNAVAILABLE' })
    expect(repositories.connection.status).toBe('connected')
  })

  it('does not turn a provider failure into an empty successful page', async () => {
    const repositories = new FolderRepositories('2026-08-26T03:00:00.000Z')
    const app = buildApp(
      repositories,
      providerWith({
        async folders(): Promise<FolderPage> {
          throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'provider errno 31034')
        },
      }),
    )
    apps.push(app)

    const response = await folders(app)

    expect(response.statusCode).toBe(502)
    expect(response.json()).toEqual({ error: 'BAIDU_PROVIDER_ERROR' })
    expect(repositories.connection.status).toBe('connected')
    expect(response.body).not.toContain('31034')
  })

  it('persists needs_reauth when an unexpired access token is revoked during listing', async () => {
    const repositories = new FolderRepositories('2026-08-26T03:00:00.000Z')
    const app = buildApp(repositories, providerWith({
      async folders(): Promise<FolderPage> {
        throw new BaiduProviderError('BAIDU_AUTH_INVALID', 'private revoked-token detail')
      },
    }))
    apps.push(app)

    const response = await folders(app)

    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({ error: 'BAIDU_REAUTH_REQUIRED' })
    expect(repositories.connection.status).toBe('needs_reauth')
    expect(response.body).not.toContain('private revoked-token detail')
  })

  it('does not mark a concurrent replacement credential needs_reauth', async () => {
    const repositories = new FolderRepositories('2026-08-26T03:00:00.000Z')
    let calls = 0
    const app = buildApp(repositories, providerWith({
      async folders(): Promise<FolderPage> {
        calls += 1
        if (calls === 1) {
          repositories.credential = {
            ...repositories.credential,
            encryptedAccessToken: sealCredential('concurrent-access', key, 1),
            encryptedRefreshToken: sealCredential('concurrent-refresh', key, 1),
            tokenExpiresAt: '2026-08-26T05:00:00.000Z',
          }
          throw new BaiduProviderError('BAIDU_AUTH_INVALID', 'stale access token')
        }
        return { items: [], nextCursor: null }
      },
    }))
    apps.push(app)

    const response = await folders(app)

    expect(response.statusCode).toBe(200)
    expect(calls).toBe(2)
    expect(repositories.connection.status).toBe('connected')
  })

  it('preserves an upstream rate-limit contract and Retry-After header', async () => {
    const repositories = new FolderRepositories('2026-08-26T03:00:00.000Z')
    const app = buildApp(repositories, providerWith({
      async folders(): Promise<FolderPage> {
        throw new BaiduProviderError('BAIDU_RATE_LIMITED', 'private provider detail', 2)
      },
    }))
    apps.push(app)

    const response = await folders(app)

    expect(response.statusCode).toBe(429)
    expect(response.headers['retry-after']).toBe('2')
    expect(response.json()).toEqual({ error: 'BAIDU_RATE_LIMITED' })
    expect(repositories.connection.status).toBe('connected')
    expect(response.body).not.toContain('private provider detail')
  })

  it('does not mark credentials needs_reauth when refresh is rate limited', async () => {
    const repositories = new FolderRepositories('2026-08-26T02:00:30.000Z')
    const app = buildApp(repositories, providerWith({
      async refreshToken(): Promise<TokenSet> {
        throw new BaiduProviderError('BAIDU_RATE_LIMITED', 'private provider detail', 3)
      },
    }))
    apps.push(app)

    const response = await folders(app)

    expect(response.statusCode).toBe(429)
    expect(response.headers['retry-after']).toBe('3')
    expect(response.json()).toEqual({ error: 'BAIDU_RATE_LIMITED' })
    expect(repositories.connection.status).toBe('connected')
  })
})

describe('HTTP provider adapter', () => {
  it('loads the connected account from the NAS uinfo endpoint', async () => {
    const calls: URL[] = []
    const provider = new HttpBaiduProvider(httpConfig, async (input) => {
      const url = new URL(String(input))
      calls.push(url)
      return new Response(JSON.stringify({
        errno: 0,
        uk: 42,
        baidu_name: 'Jo',
        netdisk_name: 'Jo 的百度网盘',
      }), { status: 200 })
    })

    await expect(provider.account('access-token')).resolves.toEqual({
      id: '42',
      label: 'Jo',
    })
    expect(calls[0].pathname).toBe('/rest/2.0/xpan/nas')
    expect(calls[0].searchParams.get('method')).toBe('uinfo')
  })

  const httpConfig = {
    authorizeUrl: 'https://openapi.baidu.com/oauth/2.0/authorize',
    tokenUrl: 'https://openapi.baidu.com/oauth/2.0/token',
    fileApiUrl: 'https://pan.baidu.com/rest/2.0/xpan/file',
    multimediaApiUrl: 'https://pan.baidu.com/rest/2.0/xpan/multimedia',
    clientId: 'server-client-id',
    clientSecret: 'server-client-secret',
    requestTimeoutMs: 100,
    maxRetries: 2,
    maxRetryDelayMs: 50,
  }

  it('maps folders into the shared contract and rejects a non-zero provider errno', async () => {
    const responses = [
      new Response(
        JSON.stringify({
          errno: 0,
          list: [
            {
              fs_id: 42,
              server_filename: 'Negatives',
              path: '/Negatives',
              isdir: 1,
            },
          ],
          has_more: 0,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
      new Response(JSON.stringify({ errno: 31034, list: [], has_more: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ]
    const provider = new HttpBaiduProvider(
      httpConfig,
      async () => responses.shift()!,
    )

    await expect(provider.folders('access-token', 'root', null)).resolves.toEqual({
      items: [
        {
          id: '/Negatives',
          name: 'Negatives',
          path: '/Negatives',
          webUrl: 'https://pan.baidu.com/disk/main#/index?category=all&path=%2FNegatives',
        } satisfies RemoteFolder,
      ],
      nextCursor: null,
    })
    await expect(provider.folders('access-token', 'root', null)).rejects.toMatchObject({
      code: 'BAIDU_PROVIDER_ERROR',
    })
  })

  it('accepts the current Baidu list response without a legacy has_more field', async () => {
    const provider = new HttpBaiduProvider(
      httpConfig,
      async () => new Response(JSON.stringify({
        errno: 0,
        list: [{
          fs_id: 42,
          server_filename: 'Negatives',
          path: '/Negatives',
          isdir: 1,
        }],
        request_id: 123,
        guid: 456,
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )

    await expect(provider.folders('access-token', 'root', null)).resolves.toMatchObject({
      items: [{ id: '/Negatives', name: 'Negatives' }],
      nextCursor: null,
    })
  })

  it('uses Baidu absolute paths for root and nested folder browsing', async () => {
    const requestedDirectories: string[] = []
    const provider = new HttpBaiduProvider(httpConfig, async (input) => {
      requestedDirectories.push(new URL(String(input)).searchParams.get('dir') ?? '')
      return new Response(JSON.stringify({ errno: 0, list: [], has_more: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    await provider.folders('access-token', 'root', null)
    await provider.folders('access-token', '/Negatives/2026', null)

    expect(requestedDirectories).toEqual(['/', '/Negatives/2026'])
  })

  it('uses the absolute folder path as the Baidu file-list dir parameter', async () => {
    let requestedUrl = ''
    const provider = new HttpBaiduProvider(httpConfig, async (input) => {
      requestedUrl = String(input)
      return new Response(JSON.stringify({ errno: 0, list: [], has_more: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })

    await provider.files('access-token', '/Negatives', null)

    expect(new URL(requestedUrl).searchParams.get('dir')).toBe('/Negatives')
  })

  it('preserves Baidu 64-bit file IDs without JavaScript number rounding', async () => {
    const provider = new HttpBaiduProvider(httpConfig, async () =>
      new Response(`{"errno":0,"has_more":0,"list":[{"fs_id":9223372036854775807,"server_filename":"001.jpg","path":"/Negatives/001.jpg","isdir":0,"server_mtime":1774000000,"size":123,"md5":"revision-1"}]}`, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )

    await expect(provider.files('access-token', '/Negatives', null)).resolves.toMatchObject({
      items: [{ id: '9223372036854775807' }],
    })
  })

  it('retains the submitted refresh token when the provider omits a rotated token', async () => {
    const provider = new HttpBaiduProvider(httpConfig, async () =>
      new Response(
        JSON.stringify({
          access_token: 'new-access-token',
          expires_in: 7200,
          scope: 'basic netdisk',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )

    await expect(provider.refreshToken('existing-refresh-token')).resolves.toMatchObject({
      accessToken: 'new-access-token',
      refreshToken: 'existing-refresh-token',
    })
  })

  it('streams a provider thumbnail and original through Baidu file metadata links', async () => {
    const calls: string[] = []
    const provider = new HttpBaiduProvider(httpConfig, async (input) => {
      const url = new URL(String(input))
      calls.push(url.toString())
      if (url.searchParams.get('method') === 'filemetas') {
        return new Response(JSON.stringify({
          errno: 0,
          list: [{
            fs_id: 42,
            thumbs: { url3: 'https://pan.baidu.com/thumbnail/42' },
            dlink: 'https://pan.baidu.com/download/42',
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.pathname === '/thumbnail/42') return new Response('thumbnail-bytes')
      if (url.pathname === '/download/42') return new Response('source-bytes')
      throw new Error(`unexpected URL ${url}`)
    })

    const thumbnail = await provider.preview('access-token', '42')
    const source = await provider.source('access-token', '42')

    expect(thumbnail).not.toBeNull()
    await expect(new Response(thumbnail).text()).resolves.toBe('thumbnail-bytes')
    await expect(new Response(source).text()).resolves.toBe('source-bytes')
    const metadataCalls = calls.filter((url) => new URL(url).searchParams.get('method') === 'filemetas')
    expect(metadataCalls).toHaveLength(2)
    expect(new URL(metadataCalls[0]).searchParams.get('fsids')).toBe('[42]')
    expect(calls.some((url) => new URL(url).pathname === '/thumbnail/42')).toBe(true)
    expect(calls.some((url) => new URL(url).pathname === '/download/42')).toBe(true)
  })

  it('returns null when Baidu has no provider thumbnail but still exposes the source', async () => {
    const provider = new HttpBaiduProvider(httpConfig, async (input) => {
      const url = new URL(String(input))
      if (url.searchParams.get('method') === 'filemetas') {
        return new Response(JSON.stringify({
          errno: 0,
          list: [{ fs_id: 42, dlink: 'https://pan.baidu.com/download/42' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response('source-bytes')
    })

    await expect(provider.preview('access-token', '42')).resolves.toBeNull()
    await expect(new Response(await provider.source('access-token', '42')).text())
      .resolves.toBe('source-bytes')
  })

  it('honors Retry-After with a capped delay and bounded retries for Baidu 429 responses', async () => {
    const delays: number[] = []
    let attempts = 0
    const provider = new HttpBaiduProvider(
      httpConfig,
      async () => {
        attempts += 1
        if (attempts < 3) {
          return new Response('', { status: 429, headers: { 'retry-after': '1' } })
        }
        return new Response(JSON.stringify({ errno: 0, list: [], has_more: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      },
      { now: () => now },
      async (delayMs) => { delays.push(delayMs) },
    )

    await expect(provider.folders('access-token', 'root', null)).resolves.toEqual({
      items: [], nextCursor: null,
    })
    expect(attempts).toBe(3)
    expect(delays).toEqual([50, 50])
  })

  it('surfaces a stable rate-limit error after bounded 429 retries are exhausted', async () => {
    const delays: number[] = []
    let attempts = 0
    const provider = new HttpBaiduProvider(
      httpConfig,
      async () => {
        attempts += 1
        return new Response('', { status: 429, headers: { 'retry-after': '1' } })
      },
      { now: () => now },
      async (delayMs) => { delays.push(delayMs) },
    )

    await expect(provider.folders('access-token', 'root', null)).rejects.toMatchObject({
      code: 'BAIDU_RATE_LIMITED',
      retryAfterSeconds: 1,
    })
    expect(attempts).toBe(3)
    expect(delays).toEqual([50, 50])
  })

  it('aborts a hanging provider request at the configured timeout', async () => {
    const provider = new HttpBaiduProvider(
      { ...httpConfig, requestTimeoutMs: 10 },
      async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('internal timeout detail')))
        }),
    )

    await expect(provider.folders('secret-access-token', '/', null)).rejects.toMatchObject({
      code: 'BAIDU_PROVIDER_UNAVAILABLE',
      message: 'Baidu request failed',
    })
  }, 1000)

  it('classifies an OAuth invalid_grant response as definitive reauthorization failure', async () => {
    const provider = new HttpBaiduProvider(
      httpConfig,
      async () => new Response(JSON.stringify({
        error: 'invalid_grant',
        error_description: 'private provider detail',
      }), { status: 400, headers: { 'content-type': 'application/json' } }),
    )

    await expect(provider.refreshToken('expired-refresh-token')).rejects.toMatchObject({
      code: 'BAIDU_AUTH_INVALID',
    })
  })

  it('classifies a token-endpoint 401 as definitive reauthorization failure', async () => {
    const provider = new HttpBaiduProvider(
      httpConfig,
      async () => new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    )

    await expect(provider.refreshToken('expired-refresh-token')).rejects.toMatchObject({
      code: 'BAIDU_AUTH_INVALID',
    })
  })

  it('cancels non-429 HTTP error bodies before returning a stable provider failure', async () => {
    let cancelled = false
    const body = new ReadableStream({
      pull() {},
      cancel() { cancelled = true },
    })
    const provider = new HttpBaiduProvider(httpConfig, async () => new Response(body, {
      status: 503,
    }))

    await expect(provider.folders('access-token', '/', null)).rejects.toMatchObject({
      code: 'BAIDU_PROVIDER_UNAVAILABLE',
    })
    expect(cancelled).toBe(true)
  })

  it('propagates the shared preview deadline into token refresh requests', async () => {
    let requestSignal: AbortSignal | undefined
    let rejectRequest: (error: Error) => void = () => undefined
    let requestStarted: () => void = () => undefined
    const didStart = new Promise<void>((resolve) => { requestStarted = resolve })
    const provider = new HttpBaiduProvider(
      { ...httpConfig, requestTimeoutMs: 1_000 },
      async (_input, init) => {
        requestSignal = init?.signal ?? undefined
        requestStarted()
        return new Promise<Response>((_resolve, reject) => { rejectRequest = reject })
      },
    )
    const deadline = new AbortController()
    const pending = provider.refreshToken('existing-refresh-token', deadline.signal)
    await didStart

    deadline.abort()
    const wasAborted = requestSignal?.aborted
    rejectRequest(new Error('test cleanup'))
    await expect(pending).rejects.toMatchObject({ code: 'BAIDU_PROVIDER_UNAVAILABLE' })

    expect(wasAborted).toBe(true)
  })

  it.each([
    {
      name: 'missing folder discriminator',
      payload: { errno: 0, list: [{ fs_id: 1, server_filename: 'x', path: '/x' }], has_more: 0 },
    },
    { name: 'invalid has_more flag', payload: { errno: 0, list: [], has_more: 2 } },
    { name: 'non-progressing next page', payload: { errno: 0, list: [], has_more: 1 } },
    {
      name: 'error-shaped empty response',
      payload: { error: 'invalid_grant', error_description: 'private detail', list: [], has_more: 0 },
    },
    {
      name: 'provider error-message response',
      payload: { error_msg: 'private provider detail', list: [], has_more: 0 },
    },
  ])('rejects $name instead of manufacturing an empty page', async ({ payload }) => {
    const provider = new HttpBaiduProvider(
      httpConfig,
      async () =>
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )

    await expect(provider.folders('access-token', '/', null)).rejects.toMatchObject({
      code: payload.error === 'invalid_grant' ? 'BAIDU_AUTH_INVALID' : 'BAIDU_PROVIDER_ERROR',
    })
  })
})
