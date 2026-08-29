import type { Route } from '@playwright/test'
import type {
  CloudConnection,
  PhotoAsset,
  RollSource,
  SyncDiff,
  SyncRun,
} from '@frame-index/baidu-contracts'
import { createConnectorApp } from '../../../services/baidu-connector/src/app.js'
import { FakeBaiduProvider } from '../../../services/baidu-connector/src/baidu/fake-provider.js'
import type { BaiduProvider, FilePage } from '../../../services/baidu-connector/src/baidu/provider.js'
import { InMemoryOAuthStateStore } from '../../../services/baidu-connector/src/oauth/state-store.js'
import type {
  ConnectedAccountInput,
  ConnectedCredentialInput,
  StoredCredential,
  StoredCredentialInput,
} from '../../../services/baidu-connector/src/repositories/connections.js'
import type {
  CreateRemoteRollInput,
  SavePlanInput,
  SourceRepository,
} from '../../../services/baidu-connector/src/repositories/sources.js'
import type {
  ApplyPhoto,
  ApplySyncTransaction,
  AssetUpsert,
  NewPhoto,
} from '../../../services/baidu-connector/src/sync/apply-sync.js'
import type { ExistingSyncState } from '../../../services/baidu-connector/src/sync/plan-sync.js'
import { e2eOrigin } from './origin.js'

const ownerId = '00000000-0000-4000-8000-000000000001'
const encryptionKey = Buffer.alloc(32, 7)
const now = () => new Date('2026-08-27T00:00:00.000Z')

interface StoredRoll {
  id: string
  userId: string
  code: string
  title: string
  filmStock: string
  format: string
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
  importStatus: 'draft' | 'ready'
  createdAt: string
  updatedAt: string
}

class MemoryConnections {
  connection: CloudConnection | null = null
  credential: StoredCredential | null = null

  async findForUser(userId: string): Promise<CloudConnection | null> {
    return this.connection?.ownerId === userId ? structuredClone(this.connection) : null
  }

  async saveConnected(input: ConnectedAccountInput): Promise<CloudConnection> {
    const previous = this.connection
    this.connection = {
      id: previous?.id ?? 'connection-e2e',
      ownerId: input.userId,
      provider: 'baidu',
      accountLabel: input.accountLabel,
      status: 'connected',
      grantedScopes: [...input.grantedScopes],
      lastSyncedAt: previous?.lastSyncedAt ?? null,
      createdAt: previous?.createdAt ?? input.updatedAt,
      updatedAt: input.updatedAt,
    }
    return structuredClone(this.connection)
  }

  async markNeedsReauth(userId: string, updatedAt: string): Promise<void> {
    if (this.connection?.ownerId === userId) {
      this.connection = { ...this.connection, status: 'needs_reauth', updatedAt }
    }
  }

  async findCredentialForUser(userId: string): Promise<StoredCredential | null> {
    return this.connection?.ownerId === userId && this.credential
      ? structuredClone(this.credential)
      : null
  }

  async saveForUser(userId: string, input: StoredCredentialInput): Promise<void> {
    if (this.connection?.ownerId !== userId) throw new Error('Connection ownership required')
    this.credential = { connectionId: this.connection.id, ...structuredClone(input) }
  }

  async saveConnectedWithCredential(input: ConnectedCredentialInput): Promise<CloudConnection> {
    const connection = await this.saveConnected(input)
    await this.saveForUser(input.userId, input.credential)
    return connection
  }

  async replaceCredentialIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    input: StoredCredentialInput,
  ): Promise<boolean> {
    if (
      this.connection?.ownerId !== userId ||
      this.connection.id !== connectionId ||
      this.credential?.encryptedRefreshToken !== expectedEncryptedRefreshToken
    ) return false
    await this.saveForUser(userId, input)
    return true
  }

  async markNeedsReauthIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    updatedAt: string,
  ): Promise<boolean> {
    if (
      this.connection?.ownerId !== userId ||
      this.connection.id !== connectionId ||
      this.credential?.encryptedRefreshToken !== expectedEncryptedRefreshToken
    ) return false
    await this.markNeedsReauth(userId, updatedAt)
    return true
  }

  async disconnectForUser(userId: string, updatedAt: string): Promise<void> {
    if (this.connection?.ownerId !== userId) return
    this.credential = null
    this.connection = { ...this.connection, status: 'disconnected', updatedAt }
  }
}

class MutableFakeProvider implements BaiduProvider {
  private readonly base = new FakeBaiduProvider(e2eOrigin, { now })
  private changed = false

  authorizationUrl = this.base.authorizationUrl.bind(this.base)
  exchangeCode = this.base.exchangeCode.bind(this.base)
  refreshToken = this.base.refreshToken.bind(this.base)
  account = this.base.account.bind(this.base)
  folders = this.base.folders.bind(this.base)
  preview = this.base.preview.bind(this.base)
  source = this.base.source.bind(this.base)

  applyRemoteChanges(): void {
    this.changed = true
  }

  async files(accessToken: string, folderPath: string, cursor: string | null): Promise<FilePage> {
    const page = await this.base.files(accessToken, folderPath, cursor)
    if (!this.changed) return page
    const items = page.items
      .filter((file) => file.id !== 'jpeg-002')
      .map((file) => file.id === 'jpeg-001'
        ? { ...file, name: '001-renamed.jpg', path: '/Film/renamed/001-renamed.jpg' }
        : file)
    if (folderPath === '/Film') {
      items.push({
        id: 'jpeg-003',
        name: '003.jpg',
        path: '/Film/003.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 1_400,
        modifiedAt: '2026-08-27T00:00:00.000Z',
        revision: 'jpeg-003-v1',
        webUrl: 'https://pan.baidu.com/file/jpeg-003',
      })
    }
    return { ...page, items }
  }
}

class MemorySources implements SourceRepository, ApplySyncTransaction {
  roll: StoredRoll | null = null
  source: RollSource | null = null
  photos: ApplyPhoto[] = []
  assets: PhotoAsset[] = []
  run: SyncRun | null = null
  private photoSequence = 0
  private planningToken: string | null = null

  async createRemoteRoll(input: CreateRemoteRollInput): Promise<SyncRun> {
    this.roll = {
      id: input.rollId,
      userId: input.userId,
      ...input.roll,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
    }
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
    return this.storeRun(input.userId, input.rollId, input.diff, input.createdAt, input.expiresAt)
  }

  async abandonDraft(userId: string, rollId: string): Promise<boolean> {
    if (this.roll?.userId !== userId || this.roll.id !== rollId || this.roll.importStatus !== 'draft') return false
    this.roll = null
    this.source = null
    this.run = null
    return true
  }

  async findSource(userId: string, rollId: string): Promise<RollSource | null> {
    return this.source?.ownerId === userId && this.source.rollId === rollId
      ? structuredClone(this.source)
      : null
  }

  async findExistingState(userId: string, rollId: string): Promise<ExistingSyncState> {
    if (this.roll?.userId !== userId || this.roll.id !== rollId) return { photos: [], assets: [] }
    return { photos: structuredClone(this.photos), assets: structuredClone(this.assets) }
  }

  async savePlan(input: SavePlanInput): Promise<SyncRun> {
    if (
      this.source?.ownerId !== input.userId ||
      this.source.rollId !== input.rollId ||
      this.source.syncStatus !== 'planning' ||
      this.planningToken !== input.planningToken
    ) throw new Error('Sync planning was superseded')
    if (this.run?.status === 'planned') this.run = { ...this.run, status: 'expired' }
    this.source = { ...this.source, syncStatus: 'idle' }
    this.planningToken = null
    return this.storeRun(input.userId, input.rollId, input.diff, input.createdAt, input.expiresAt)
  }

  async beginPlanning(userId: string, rollId: string): Promise<string | null> {
    if (
      this.source?.ownerId !== userId ||
      this.source.rollId !== rollId ||
      this.source.syncStatus === 'applying'
    ) return null
    this.planningToken = crypto.randomUUID()
    this.source = { ...this.source, syncStatus: 'planning' }
    return this.planningToken
  }

  async cancelPlanning(userId: string, rollId: string, planningToken: string): Promise<void> {
    if (
      this.source?.ownerId === userId &&
      this.source.rollId === rollId &&
      this.source.syncStatus === 'planning' &&
      this.planningToken === planningToken
    ) {
      this.source = { ...this.source, syncStatus: 'idle' }
      this.planningToken = null
    }
  }

  private storeRun(userId: string, rollId: string, diff: SyncDiff, createdAt: string, expiresAt: string): SyncRun {
    this.run = {
      id: crypto.randomUUID(), ownerId: userId, rollId, status: 'planned',
      diff: structuredClone(diff), expiresAt, createdAt, completedAt: null,
    }
    return structuredClone(this.run)
  }

  async transaction<T>(work: (transaction: ApplySyncTransaction) => Promise<T>): Promise<T> {
    return work(this)
  }

  async failRun(runId: string, userId: string, rollId: string): Promise<void> {
    if (
      this.run?.id === runId &&
      this.run.ownerId === userId &&
      this.run.rollId === rollId &&
      (this.run.status === 'planned' || this.run.status === 'applying')
    ) {
      this.run = { ...this.run, status: 'failed' }
      if (this.source) this.source = { ...this.source, syncStatus: 'error' }
    }
  }

  async lockRun(runId: string, userId: string, rollId: string): Promise<SyncRun | null> {
    return this.run?.id === runId && this.run.ownerId === userId && this.run.rollId === rollId
      ? structuredClone(this.run)
      : null
  }

  async beginApply(runId: string, userId: string, rollId: string): Promise<boolean> {
    if (
      this.run?.id !== runId ||
      this.run.ownerId !== userId ||
      this.run.rollId !== rollId ||
      this.run.status !== 'planned' ||
      this.source?.ownerId !== userId ||
      this.source.rollId !== rollId ||
      this.source.syncStatus !== 'idle'
    ) return false
    this.run = { ...this.run, status: 'applying' }
    this.source = { ...this.source, syncStatus: 'applying' }
    return true
  }

  async loadState(): Promise<ExistingSyncState> {
    return { photos: structuredClone(this.photos), assets: structuredClone(this.assets) }
  }

  async insertPhoto(input: NewPhoto): Promise<ApplyPhoto> {
    const photo: ApplyPhoto = {
      id: `photo-e2e-${++this.photoSequence}`,
      ownerId: input.userId,
      rollId: input.rollId,
      frameNumber: input.frameNumber,
      originalFilename: input.originalFilename,
      previewPath: `${input.userId}/baidu/${input.rollId}/${this.photoSequence}.jpg`,
      favorite: false,
      caption: '',
      notes: '',
      position: input.position,
      tagIds: [],
      deletedAt: null,
    }
    this.photos.push(photo)
    return structuredClone(photo)
  }

  async upsertAsset(input: AssetUpsert): Promise<void> {
    const current = this.assets.find((asset) => asset.providerFileId === input.file.id)
    const values = {
      filename: input.file.name,
      relativePath: input.file.path,
      extension: input.file.name.split('.').at(-1)?.toLowerCase() ?? '',
      mimeType: input.file.mimeType,
      assetRole: input.file.role,
      sizeBytes: input.file.sizeBytes,
      remoteModifiedAt: input.file.modifiedAt,
      remoteRevision: input.file.revision,
      webUrl: input.file.webUrl,
      sourceStatus: 'active' as const,
      previewStatus: 'ready' as const,
      previewError: '',
      missingSince: null,
    }
    if (current) Object.assign(current, values)
    else this.assets.push({
      id: `asset-${input.file.id}`,
      ownerId: input.userId,
      photoId: input.photoId,
      connectionId: 'connection-e2e',
      providerFileId: input.file.id,
      ...values,
    })
  }

  async markMissing(_userId: string, _rollId: string, ids: string[], missingAt: string): Promise<void> {
    for (const asset of this.assets) {
      if (ids.includes(asset.providerFileId)) {
        asset.sourceStatus = 'missing'
        asset.missingSince = missingAt
      }
    }
  }

  async completeRun(runId: string, userId: string, completedAt: string): Promise<SyncRun> {
    if (
      this.run?.id !== runId || this.run.ownerId !== userId || this.run.status !== 'applying' ||
      !this.roll || !this.source
    ) throw new Error('Missing E2E sync state')
    this.run = { ...this.run, status: 'completed', completedAt }
    this.roll = { ...this.roll, importStatus: 'ready', updatedAt: completedAt }
    this.source = { ...this.source, syncStatus: 'idle', lastSyncedAt: completedAt }
    return structuredClone(this.run)
  }

  async expireRun(runId: string, userId: string): Promise<void> {
    if (this.run?.id === runId && this.run.ownerId === userId && this.run.status === 'planned') {
      this.run = { ...this.run, status: 'expired' }
    }
  }
}

export class FakeStack {
  readonly provider = new MutableFakeProvider()
  readonly connections = new MemoryConnections()
  readonly sources = new MemorySources()
  readonly tags = new Map<string, { id: string; user_id: string; name: string; color: string }>()
  private oauthCookie = ''
  readonly app = createConnectorApp({
    async verifyUser(token) {
      if (token !== 'e2e-access-token') throw new Error('Invalid token')
      return { userId: ownerId }
    },
    connections: this.connections,
    credentials: {
      findForUser: (userId) => this.connections.findCredentialForUser(userId),
      saveForUser: (userId, input) => this.connections.saveForUser(userId, input),
      saveConnectedWithCredential: (input) => this.connections.saveConnectedWithCredential(input),
      replaceCredentialIfCurrent: (userId, connectionId, expected, input) =>
        this.connections.replaceCredentialIfCurrent(userId, connectionId, expected, input),
      markNeedsReauthIfCurrent: (userId, connectionId, expected, updatedAt) =>
        this.connections.markNeedsReauthIfCurrent(userId, connectionId, expected, updatedAt),
      disconnectForUser: (userId, updatedAt) => this.connections.disconnectForUser(userId, updatedAt),
    },
    sources: this.sources,
    previewRetries: { async retryForUser() { return 'queued' as const } },
    clock: { now },
    provider: this.provider,
    oauthStates: new InMemoryOAuthStateStore(),
    publicUrl: e2eOrigin,
    redirectUri: `${e2eOrigin}/api/baidu/oauth/callback`,
    credentialKeys: new Map([[1, encryptionKey]]),
    activeCredentialKeyVersion: 1,
    enableFakeConsent: true,
  })

  applyRemoteChanges(): void {
    this.provider.applyRemoteChanges()
  }

  async completeOAuth(authorizeUrl: string): Promise<void> {
    const url = new URL(authorizeUrl)
    const consent = await this.app.inject({ method: 'GET', url: `${url.pathname}${url.search}` })
    const callback = await this.app.inject({
      method: 'GET',
      url: consent.headers.location!,
      headers: { cookie: this.oauthCookie },
    })
    if (callback.statusCode !== 302) throw new Error('Fake OAuth callback failed')
  }

  async close(): Promise<void> {
    await this.app.close()
  }

  async fulfillConnector(route: Route): Promise<void> {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/api/baidu/oauth/fake-consent') {
      await route.fulfill({ status: 200, contentType: 'text/plain', body: 'Fake consent pending' })
      return
    }
    const response = await this.app.inject({
      method: request.method() as never,
      url: `${url.pathname}${url.search}`,
      headers: await request.allHeaders(),
      payload: request.postDataBuffer() ?? undefined,
    })
    if (url.pathname === '/api/baidu/oauth/start') {
      const setCookie = response.headers['set-cookie']
      this.oauthCookie = typeof setCookie === 'string' ? setCookie.split(';', 1)[0] : ''
    }
    await route.fulfill({
      status: response.statusCode,
      headers: Object.fromEntries(Object.entries(response.headers).flatMap(([key, value]) =>
        value === undefined ? [] : [[key, String(value)]])),
      body: response.rawPayload,
    })
  }

  async fulfillSupabase(route: Route): Promise<void> {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/auth/v1/token') {
      await this.json(route, 200, {
        access_token: 'e2e-access-token', refresh_token: 'e2e-refresh-token',
        expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
        token_type: 'bearer', user: this.user(),
      })
      return
    }
    if (url.pathname === '/auth/v1/user') {
      await this.json(route, 200, this.user())
      return
    }
    if (url.pathname === '/auth/v1/logout') {
      await route.fulfill({ status: 204 })
      return
    }
    if (request.method() === 'POST' && url.pathname === '/storage/v1/object/sign/previews') {
      const body = request.postDataJSON() as { paths?: string[] }
      await this.json(route, 200, (body.paths ?? []).map((path) => ({
        path,
        signedURL: `/object/sign/previews/${path.split('/').map(encodeURIComponent).join('/')}?token=e2e-signed-token`,
      })))
      return
    }
    if (request.method() === 'GET' && url.pathname.startsWith('/storage/v1/object/sign/previews/')) {
      await route.fulfill({
        status: 200,
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32"><rect width="48" height="32" fill="#25334a"/></svg>',
      })
      return
    }
    if (url.pathname === '/rest/v1/rpc/apply_photo_mutations') {
      const body = request.postDataJSON() as { p_mutations?: Array<Record<string, unknown>> }
      for (const mutation of body.p_mutations ?? []) {
        const photo = this.sources.photos.find((item) => item.id === mutation.entityId)
        if (mutation.type === 'favorite.set' && photo) photo.favorite = Boolean(mutation.value)
        if (mutation.type === 'tag.upsert') {
          this.tags.set(String(mutation.entityId), {
            id: String(mutation.entityId), user_id: ownerId,
            name: String(mutation.name), color: String(mutation.color),
          })
        }
        if (mutation.type === 'tag.add' && photo) {
          photo.tagIds = [...new Set([...photo.tagIds, String(mutation.tagId)])]
        }
      }
      await this.json(route, 200, 1)
      return
    }
    if (url.pathname === '/rest/v1/tags' && request.method() !== 'GET') {
      const tag = request.postDataJSON() as { id: string; user_id: string; name: string; color: string }
      this.tags.set(tag.id, tag)
      await this.json(route, 201, null)
      return
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      const table = url.pathname.slice('/rest/v1/'.length)
      await this.json(route, 200, this.rows(table))
      return
    }
    await this.json(route, 404, { message: 'fake Supabase route not found' })
  }

  private user() {
    return {
      id: ownerId, aud: 'authenticated', role: 'authenticated',
      email: 'jo@example.test', app_metadata: {}, user_metadata: {},
      created_at: '2026-08-27T00:00:00.000Z',
    }
  }

  private rows(table: string): unknown[] {
    const roll = this.sources.roll
    const source = this.sources.source
    const connection = this.connections.connection
    if (table === 'rolls') return roll ? [{
      id: roll.id, user_id: roll.userId, code: roll.code, title: roll.title,
      film_stock: roll.filmStock, format: roll.format, iso: roll.iso,
      shot_from: roll.shotFrom, shot_to: roll.shotTo, location: roll.location,
      camera: roll.camera, lens: roll.lens, development_date: roll.developmentDate,
      development_process: roll.developmentProcess, scan_date: roll.scanDate,
      scan_method: roll.scanMethod, lab: roll.lab, source_location: roll.sourceLocation,
      notes: roll.notes, import_status: roll.importStatus, created_at: roll.createdAt,
      updated_at: roll.updatedAt, deleted_at: null,
    }] : []
    if (table === 'photos') return this.sources.photos.map((photo) => ({
      id: photo.id, user_id: photo.ownerId, roll_id: photo.rollId,
      frame_number: photo.frameNumber, original_filename: photo.originalFilename,
      preview_path: photo.previewPath, favorite: photo.favorite, caption: photo.caption,
      notes: photo.notes, position: photo.position, created_at: '2026-08-27T00:00:00.000Z',
      updated_at: '2026-08-27T00:00:00.000Z', deleted_at: photo.deletedAt,
    }))
    if (table === 'tags') return [...this.tags.values()]
    if (table === 'photo_tags') return this.sources.photos.flatMap((photo) =>
      photo.tagIds.map((tagId) => ({ user_id: ownerId, photo_id: photo.id, tag_id: tagId })))
    if (table === 'collections' || table === 'collection_photos') return []
    if (table === 'cloud_connections') return connection ? [{
      id: connection.id, user_id: connection.ownerId, provider: connection.provider,
      account_label: connection.accountLabel, status: connection.status,
      granted_scopes: connection.grantedScopes, last_synced_at: connection.lastSyncedAt,
      created_at: connection.createdAt, updated_at: connection.updatedAt,
    }] : []
    if (table === 'roll_sources') return source ? [{
      roll_id: source.rollId, user_id: source.ownerId, connection_id: source.connectionId,
      provider: source.provider, folder_id: source.folderId, folder_path: source.folderPath,
      folder_web_url: source.folderWebUrl, recursive: source.recursive,
      sync_status: source.syncStatus, last_synced_at: source.lastSyncedAt,
    }] : []
    if (table === 'photo_assets') return this.sources.assets.map((asset) => ({
      id: asset.id, user_id: asset.ownerId, photo_id: asset.photoId,
      connection_id: asset.connectionId, provider_file_id: asset.providerFileId,
      filename: asset.filename, relative_path: asset.relativePath, extension: asset.extension,
      mime_type: asset.mimeType, asset_role: asset.assetRole, size_bytes: asset.sizeBytes,
      remote_modified_at: asset.remoteModifiedAt, remote_revision: asset.remoteRevision,
      web_url: asset.webUrl, source_status: asset.sourceStatus,
      preview_status: asset.previewStatus, preview_error: asset.previewError,
      missing_since: asset.missingSince,
    }))
    if (table === 'sync_runs') return this.sources.run ? [{
      id: this.sources.run.id, user_id: this.sources.run.ownerId,
      roll_id: this.sources.run.rollId, status: this.sources.run.status,
      diff_json: this.sources.run.diff, expires_at: this.sources.run.expiresAt,
      created_at: this.sources.run.createdAt, completed_at: this.sources.run.completedAt,
    }] : []
    return []
  }

  private async json(route: Route, status: number, body: unknown): Promise<void> {
    await route.fulfill({
      status,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(body),
    })
  }
}

export const e2eOwnerId = ownerId
