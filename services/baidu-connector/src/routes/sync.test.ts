import type {
  CloudConnection,
  PhotoAsset,
  RemoteFolder,
  SyncDiff,
  SyncRun,
} from '@frame-index/baidu-contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { createConnectorApp } from '../app.js'
import { FakeBaiduProvider } from '../baidu/fake-provider.js'
import { BaiduProviderError, type BaiduProvider, type FilePage, type TokenSet } from '../baidu/provider.js'
import type {
  ConnectedAccountInput,
  ConnectedCredentialInput,
  StoredCredential,
  StoredCredentialInput,
} from '../repositories/connections.js'
import type {
  CreateRemoteRollInput,
  RollSourceRecord,
  SourceRepository,
} from '../repositories/sources.js'
import { SyncSafetyLimitError } from '../sync/plan-sync.js'
import { sealCredential } from '../security/credentials.js'
import type {
  ApplySyncTransaction,
} from '../sync/apply-sync.js'
import type { ExistingPhoto } from '../sync/plan-sync.js'

const now = new Date('2026-08-26T02:00:00.000Z')
const key = Buffer.alloc(32, 8)
const rollId = '10000000-0000-4000-8000-000000000001'
const syncRunId = '40000000-0000-4000-8000-000000000001'
const emptyDiff: SyncDiff = {
  added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [],
}

class MemorySources implements SourceRepository, ApplySyncTransaction {
  source: RollSourceRecord | null = null
  state = { photos: [] as ExistingPhoto[], assets: [] as PhotoAsset[] }
  run: SyncRun | null = null
  createInput: CreateRemoteRollInput | null = null
  abandonCalls: Array<{ userId: string; rollId: string }> = []
  planningToken: string | null = null

  async createRemoteRoll(input: CreateRemoteRollInput): Promise<SyncRun> {
    this.createInput = input
    this.source = {
      rollId: input.rollId,
      ownerId: input.userId,
      connectionId: input.connectionId,
      provider: 'baidu',
      folderId: input.folder.id,
      folderPath: input.folder.path,
      folderWebUrl: input.folder.webUrl,
      recursive: true,
      syncStatus: 'idle',
      lastSyncedAt: null,
    }
    this.run = {
      id: 'run-first', ownerId: input.userId, rollId: input.rollId, status: 'planned',
      diff: input.diff, expiresAt: input.expiresAt, createdAt: input.createdAt, completedAt: null,
    }
    return structuredClone(this.run)
  }

  async findSource(userId: string, rollId: string) {
    return this.source?.ownerId === userId && this.source.rollId === rollId
      ? structuredClone(this.source)
      : null
  }

  async abandonDraft(userId: string, requestedRollId: string): Promise<boolean> {
    this.abandonCalls.push({ userId, rollId: requestedRollId })
    if (this.source?.ownerId !== userId || this.source.rollId !== requestedRollId) return false
    this.source = null
    this.run = null
    return true
  }

  async findExistingState() {
    return structuredClone(this.state)
  }

  async beginPlanning(userId: string, requestedRollId: string): Promise<string | null> {
    if (this.source?.ownerId !== userId || this.source.rollId !== requestedRollId) return null
    this.planningToken = '50000000-0000-4000-8000-000000000001'
    this.source = { ...this.source, syncStatus: 'planning' }
    return this.planningToken
  }

  async cancelPlanning(userId: string, requestedRollId: string, token: string): Promise<void> {
    if (
      this.source?.ownerId === userId && this.source.rollId === requestedRollId &&
      this.planningToken === token
    ) {
      this.planningToken = null
      this.source = { ...this.source, syncStatus: 'idle' }
    }
  }

  async savePlan(input: Parameters<SourceRepository['savePlan']>[0]): Promise<SyncRun> {
    if (input.planningToken !== this.planningToken) throw new Error('stale plan')
    this.run = {
      id: 'run-next', ownerId: input.userId, rollId: input.rollId, status: 'planned',
      diff: input.diff, expiresAt: input.expiresAt, createdAt: input.createdAt, completedAt: null,
    }
    this.planningToken = null
    if (this.source) this.source = { ...this.source, syncStatus: 'idle' }
    return structuredClone(this.run)
  }

  async transaction<T>(work: (transaction: ApplySyncTransaction) => Promise<T>): Promise<T> {
    return work(this)
  }

  async lockRun(runId: string) { return this.run?.id === runId ? structuredClone(this.run) : null }
  async beginApply(runId: string): Promise<boolean> {
    if (!this.run || this.run.id !== runId || this.run.status !== 'planned') return false
    this.run = { ...this.run, status: 'applying' }
    if (this.source) this.source = { ...this.source, syncStatus: 'applying' }
    return true
  }
  async loadState() { return structuredClone(this.state) }
  async insertPhoto(): Promise<ExistingPhoto> { throw new Error('not needed') }
  async upsertAsset(): Promise<void> { throw new Error('not needed') }
  async markMissing(): Promise<void> {}
  async completeRun(_runId: string, _userId: string, completedAt: string): Promise<SyncRun> {
    if (!this.run) throw new Error('missing run')
    this.run = { ...this.run, status: 'completed', completedAt }
    return structuredClone(this.run)
  }
  async expireRun(): Promise<void> {}
  async failRun(): Promise<void> {}
}

class SyncRepositories {
  connection: CloudConnection = {
    id: 'connection-alice', ownerId: 'alice', provider: 'baidu',
    accountLabel: 'Alice', status: 'connected', grantedScopes: ['netdisk'],
    lastSyncedAt: null, createdAt: now.toISOString(), updatedAt: now.toISOString(),
  }
  credential: StoredCredential

  constructor(expiresAt = '2026-08-26T04:00:00.000Z') {
    this.credential = {
      connectionId: this.connection.id,
      encryptedAccessToken: sealCredential('access-token', key, 1),
      encryptedRefreshToken: sealCredential('fake-refresh-token', key, 1),
      tokenExpiresAt: expiresAt,
      keyVersion: 1,
      updatedAt: now.toISOString(),
    }
  }

  async findForUser(userId: string) { return userId === 'alice' ? this.connection : null }
  async findCredentialForUser(userId: string) { return userId === 'alice' ? this.credential : null }
  async saveConnected(input: ConnectedAccountInput) {
    this.connection = { ...this.connection, ownerId: input.userId, accountLabel: input.accountLabel,
      grantedScopes: input.grantedScopes, status: 'connected', updatedAt: input.updatedAt }
    return this.connection
  }
  async markNeedsReauth(userId: string, updatedAt: string) {
    if (userId === 'alice') this.connection = { ...this.connection, status: 'needs_reauth', updatedAt }
  }
  async saveForUser(userId: string, input: StoredCredentialInput) {
    if (userId !== 'alice') throw new Error('Connection ownership is required')
    this.credential = { connectionId: this.connection.id, ...input }
  }
  async saveConnectedWithCredential(input: ConnectedCredentialInput) {
    await this.saveConnected(input)
    await this.saveForUser(input.userId, input.credential)
    return this.connection
  }
  async replaceCredentialIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    input: StoredCredentialInput,
  ) {
    if (userId !== 'alice' || connectionId !== this.connection.id ||
      expectedEncryptedRefreshToken !== this.credential.encryptedRefreshToken) return false
    await this.saveForUser(userId, input)
    return true
  }
  async markNeedsReauthIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    updatedAt: string,
  ) {
    if (userId !== 'alice' || connectionId !== this.connection.id ||
      expectedEncryptedRefreshToken !== this.credential.encryptedRefreshToken) return false
    await this.markNeedsReauth(userId, updatedAt)
    return true
  }
}

function buildApp(
  sources: MemorySources,
  repositories = new SyncRepositories(),
  providerOverrides: Partial<BaiduProvider> = {},
) {
  const rootPage: FilePage = {
    items: [{
      id: 'jpeg-001', name: '001.jpg', path: '/Film/001.jpg', mimeType: 'image/jpeg',
      sizeBytes: 100, modifiedAt: now.toISOString(), revision: 'v1', webUrl: null,
    }],
    folders: [{ id: 'raw-folder', name: 'RAW', path: '/Film/RAW', webUrl: null }],
    nextCursor: 'page-2',
  }
  const provider = Object.assign(new FakeBaiduProvider(
    'http://connector.internal',
    { now: () => now },
  ), {
    async files(_token: string, folderPath: string, cursor: string | null): Promise<FilePage> {
      if (folderPath === '/Film' && cursor === null) return rootPage
      if (folderPath === '/Film' && cursor === 'page-2') {
        return { items: [], folders: [], nextCursor: null }
      }
      if (folderPath === '/Film/RAW' && cursor === null) {
        return {
          items: [{
            id: 'raw-001', name: '001.dng', path: '/Film/RAW/001.dng',
            mimeType: 'image/x-adobe-dng', sizeBytes: 5000, modifiedAt: now.toISOString(),
            revision: 'raw-v1', webUrl: null,
          }],
          folders: [], nextCursor: null,
        }
      }
      throw new Error('unexpected page')
    },
  }, providerOverrides)

  return createConnectorApp({
    async verifyUser(token) {
      if (token === 'alice-token') return { userId: 'alice' }
      throw new Error('invalid')
    },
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
    provider,
    sources,
    publicUrl: 'https://frame.example',
    redirectUri: 'http://connector.internal/api/baidu/oauth/callback',
    credentialKeys: new Map([[1, key]]),
    activeCredentialKeyVersion: 1,
  })
}

const apps: ReturnType<typeof createConnectorApp>[] = []
afterEach(async () => Promise.all(apps.splice(0).map((app) => app.close())))

const folder: RemoteFolder = {
  id: 'folder-film', name: 'Film', path: '/Film', webUrl: null,
}
const roll = {
  code: 'ROLL-001', title: 'Summer', filmStock: 'Portra 400', format: '35mm' as const,
  iso: 400, shotFrom: '2026-08-01', shotTo: '2026-08-02', location: 'Shanghai',
  camera: 'M6', lens: '35mm', developmentDate: '2026-08-10',
  developmentProcess: 'C-41', scanDate: '2026-08-20', scanMethod: 'Lab scan',
  lab: 'Lab', sourceLocation: '/Film', notes: 'remote roll',
}

describe('manual sync routes', () => {
  it('idempotently abandons only the authenticated owner draft source', async () => {
    const sources = new MemorySources()
    sources.source = {
      rollId, ownerId: 'alice', connectionId: 'connection-alice', provider: 'baidu',
      folderId: 'folder-film', folderPath: '/Film', folderWebUrl: null, recursive: true,
      syncStatus: 'idle', lastSyncedAt: null,
    }
    const app = buildApp(sources)
    apps.push(app)

    const first = await app.inject({
      method: 'DELETE', url: `/api/rolls/${rollId}/source`,
      headers: { authorization: 'Bearer alice-token' },
    })
    const second = await app.inject({
      method: 'DELETE', url: `/api/rolls/${rollId}/source`,
      headers: { authorization: 'Bearer alice-token' },
    })
    const unauthorized = await app.inject({
      method: 'DELETE', url: `/api/rolls/${rollId}/source`,
      headers: { authorization: 'Bearer mallory-token' },
    })

    expect([first.statusCode, second.statusCode, unauthorized.statusCode]).toEqual([204, 204, 401])
    expect(sources.abandonCalls).toEqual([
      { userId: 'alice', rollId },
      { userId: 'alice', rollId },
    ])
  })

  it('recursively snapshots a remote folder and stores an immutable 24-hour first plan', async () => {
    const sources = new MemorySources()
    const app = buildApp(sources)
    apps.push(app)

    const response = await app.inject({
      method: 'POST', url: `/api/rolls/${rollId}/source`,
      headers: { authorization: 'Bearer alice-token' },
      payload: { roll, folder },
    })

    expect(response.statusCode).toBe(201)
    expect(response.json()).toMatchObject({
      id: 'run-first', ownerId: 'alice', rollId, status: 'planned',
      expiresAt: '2026-08-27T02:00:00.000Z',
      diff: {
        added: [{
          displayName: '001',
          assets: [{ id: 'jpeg-001', role: 'preview' }, { id: 'raw-001', role: 'raw' }],
        }],
      },
    })
    expect(sources.createInput?.roll.importStatus).toBe('draft')
  })

  it('normalizes blank optional dates from the import form before persistence', async () => {
    const sources = new MemorySources()
    const app = buildApp(sources)
    apps.push(app)

    const response = await app.inject({
      method: 'POST', url: `/api/rolls/${rollId}/source`,
      headers: { authorization: 'Bearer alice-token' },
      payload: {
        roll: {
          ...roll,
          shotFrom: '', shotTo: '', developmentDate: '', scanDate: '',
        },
        folder,
      },
    })

    expect(response.statusCode).toBe(201)
    expect(sources.createInput?.roll).toMatchObject({
      shotFrom: null, shotTo: null, developmentDate: null, scanDate: null,
    })
  })

  it('applies only the named stored plan for the authenticated roll owner', async () => {
    const sources = new MemorySources()
    sources.source = {
      rollId, ownerId: 'alice', connectionId: 'connection-alice', provider: 'baidu',
      folderId: 'folder-film', folderPath: '/Film', folderWebUrl: null, recursive: true,
      syncStatus: 'idle', lastSyncedAt: null,
    }
    sources.run = {
      id: syncRunId, ownerId: 'alice', rollId, status: 'planned', diff: emptyDiff,
      expiresAt: '2026-08-27T02:00:00.000Z', createdAt: now.toISOString(), completedAt: null,
    }
    const app = buildApp(sources)
    apps.push(app)

    const response = await app.inject({
      method: 'POST', url: `/api/rolls/${rollId}/sync/apply`,
      headers: { authorization: 'Bearer alice-token' },
      payload: { syncRunId },
    })

    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ id: syncRunId, status: 'completed' })
  })

  it('refreshes an expired credential before snapshotting the persisted folder path', async () => {
    const sources = new MemorySources()
    sources.source = {
      rollId, ownerId: 'alice', connectionId: 'connection-alice', provider: 'baidu',
      folderId: 'folder-film', folderPath: '/Film', folderWebUrl: null, recursive: true,
      syncStatus: 'idle', lastSyncedAt: null,
    }
    const repositories = new SyncRepositories('2026-08-26T01:59:59.000Z')
    const app = buildApp(sources, repositories)
    apps.push(app)

    const response = await app.inject({
      method: 'POST', url: `/api/rolls/${rollId}/sync/plan`,
      headers: { authorization: 'Bearer alice-token' },
    })

    expect(response.statusCode).toBe(200)
    expect(repositories.credential.tokenExpiresAt).toBe('2026-08-26T04:00:00.000Z')
    expect(sources.run?.status).toBe('planned')
  })

  it('returns the stable rate-limit contract when Baidu throttles sync planning', async () => {
    const sources = new MemorySources()
    sources.source = {
      rollId, ownerId: 'alice', connectionId: 'connection-alice', provider: 'baidu',
      folderId: 'folder-film', folderPath: '/Film', folderWebUrl: null, recursive: true,
      syncStatus: 'idle', lastSyncedAt: null,
    }
    const app = buildApp(sources, new SyncRepositories(), {
      async files(): Promise<FilePage> {
        throw new BaiduProviderError('BAIDU_RATE_LIMITED', 'private provider detail', 4)
      },
    })
    apps.push(app)

    const response = await app.inject({
      method: 'POST', url: `/api/rolls/${rollId}/sync/plan`,
      headers: { authorization: 'Bearer alice-token' },
    })

    expect(response.statusCode).toBe(429)
    expect(response.headers['retry-after']).toBe('4')
    expect(response.json()).toEqual({ error: 'BAIDU_RATE_LIMITED' })
    expect(response.body).not.toContain('private provider detail')
  })

  it('persists needs_reauth when an unexpired access token is revoked during sync', async () => {
    const sources = new MemorySources()
    const repositories = new SyncRepositories()
    sources.source = {
      rollId, ownerId: 'alice', connectionId: 'connection-alice', provider: 'baidu',
      folderId: 'folder-film', folderPath: '/Film', folderWebUrl: null, recursive: true,
      syncStatus: 'idle', lastSyncedAt: null,
    }
    const app = buildApp(sources, repositories, {
      async files(): Promise<FilePage> {
        throw new BaiduProviderError('BAIDU_AUTH_INVALID', 'private revoked-token detail')
      },
    })
    apps.push(app)

    const response = await app.inject({
      method: 'POST', url: `/api/rolls/${rollId}/sync/plan`,
      headers: { authorization: 'Bearer alice-token' },
    })

    expect(response.statusCode).toBe(401)
    expect(response.json()).toEqual({ error: 'BAIDU_REAUTH_REQUIRED' })
    expect(repositories.connection.status).toBe('needs_reauth')
  })

  it('returns a stable user-visible error when recursive listing exceeds a safety ceiling', async () => {
    const sources = new MemorySources()
    sources.source = {
      rollId, ownerId: 'alice', connectionId: 'connection-alice', provider: 'baidu',
      folderId: 'folder-film', folderPath: '/Film', folderWebUrl: null, recursive: true,
      syncStatus: 'idle', lastSyncedAt: null,
    }
    const app = buildApp(sources, new SyncRepositories(), {
      async files(): Promise<FilePage> {
        throw new SyncSafetyLimitError('maxFiles')
      },
    })
    apps.push(app)

    const response = await app.inject({
      method: 'POST', url: `/api/rolls/${rollId}/sync/plan`,
      headers: { authorization: 'Bearer alice-token' },
    })

    expect(response.statusCode).toBe(413)
    expect(response.json()).toEqual({ error: 'SYNC_LIMIT_EXCEEDED' })
  })

  it('shares one refresh lock between folder browsing and manual sync', async () => {
    const sources = new MemorySources()
    sources.source = {
      rollId, ownerId: 'alice', connectionId: 'connection-alice', provider: 'baidu',
      folderId: 'folder-film', folderPath: '/Film', folderWebUrl: null, recursive: true,
      syncStatus: 'idle', lastSyncedAt: null,
    }
    const repositories = new SyncRepositories('2026-08-26T02:00:30.000Z')
    let refreshCalls = 0
    const app = buildApp(sources, repositories, {
      async refreshToken(): Promise<TokenSet> {
        refreshCalls += 1
        return {
          accessToken: 'shared-access-token', refreshToken: 'shared-refresh-token',
          expiresAt: new Date('2026-08-26T04:00:00.000Z'), scopes: ['netdisk'],
        }
      },
    })
    apps.push(app)

    const [foldersResponse, syncResponse] = await Promise.all([
      app.inject({
        method: 'GET', url: '/api/baidu/folders?parent_id=root',
        headers: { authorization: 'Bearer alice-token' },
      }),
      app.inject({
        method: 'POST', url: `/api/rolls/${rollId}/sync/plan`,
        headers: { authorization: 'Bearer alice-token' },
      }),
    ])

    expect([foldersResponse.statusCode, syncResponse.statusCode]).toEqual([200, 200])
    expect(refreshCalls).toBe(1)
  })

  it.each([
    { name: 'non-UUID roll id', id: 'roll-1', payload: { roll, folder } },
    { name: 'blank required metadata', id: rollId, payload: { roll: { ...roll, title: '  ' }, folder } },
    { name: 'invalid calendar date', id: rollId, payload: { roll: { ...roll, shotFrom: '2026-02-30' }, folder } },
    { name: 'reversed shot range', id: rollId, payload: { roll: { ...roll, shotFrom: '2026-08-03', shotTo: '2026-08-02' }, folder } },
    { name: 'non-absolute folder path', id: rollId, payload: { roll, folder: { ...folder, path: 'Film' } } },
  ])('returns stable 400 for $name', async ({ id, payload }) => {
    const app = buildApp(new MemorySources())
    apps.push(app)

    const response = await app.inject({
      method: 'POST', url: `/api/rolls/${id}/source`,
      headers: { authorization: 'Bearer alice-token' },
      payload,
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({ error: 'Request Error' })
  })

  it('returns stable 400 for malformed plan and apply UUIDs', async () => {
    const sources = new MemorySources()
    const app = buildApp(sources)
    apps.push(app)

    const [planResponse, applyResponse] = await Promise.all([
      app.inject({
        method: 'POST', url: '/api/rolls/not-a-uuid/sync/plan',
        headers: { authorization: 'Bearer alice-token' },
      }),
      app.inject({
        method: 'POST', url: `/api/rolls/${rollId}/sync/apply`,
        headers: { authorization: 'Bearer alice-token' },
        payload: { syncRunId: 'not-a-uuid' },
      }),
    ])

    expect(planResponse.statusCode).toBe(400)
    expect(applyResponse.statusCode).toBe(400)
  })
})
