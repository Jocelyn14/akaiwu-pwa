import type {
  AssetGroup,
  CloudConnection,
  RemoteFolder,
  SyncDiff,
  SyncRun
} from '@frame-index/baidu-contracts'
import type { Roll } from '../domain/types'

export interface FolderPage {
  items: RemoteFolder[]
  nextCursor: string | null
}

export type BaiduClientErrorCode =
  | 'AUTH_REQUIRED'
  | 'NETWORK_ERROR'
  | 'INVALID_RESPONSE'
  | 'REQUEST_FAILED'
  | 'BAIDU_REAUTH_REQUIRED'
  | 'BAIDU_RATE_LIMITED'
  | 'BAIDU_PROVIDER_ERROR'
  | 'BAIDU_PROVIDER_UNAVAILABLE'
  | 'SOURCE_ALREADY_LINKED'
  | 'SOURCE_NOT_FOUND'
  | 'SOURCE_UNAVAILABLE'
  | 'PREVIEW_NOT_FOUND'
  | 'PREVIEW_UNSUPPORTED'
  | 'CONVERSION_LIMIT_EXCEEDED'
  | 'SYNC_PLAN_EXPIRED'
  | 'SYNC_RUN_NOT_FOUND'

const errorMessages: Record<BaiduClientErrorCode, string> = {
  AUTH_REQUIRED: '登录状态已失效，请重新登录。',
  NETWORK_ERROR: '无法连接百度网盘服务，请检查网络后重试。',
  INVALID_RESPONSE: '百度网盘服务返回了无法识别的数据，请稍后重试。',
  REQUEST_FAILED: '百度网盘操作未完成，请稍后重试。',
  BAIDU_REAUTH_REQUIRED: '百度网盘授权已失效，请重新授权。',
  BAIDU_RATE_LIMITED: '百度网盘请求过于频繁，请稍后重试。',
  BAIDU_PROVIDER_ERROR: '百度网盘暂时无法完成此操作，请稍后重试。',
  BAIDU_PROVIDER_UNAVAILABLE: '百度网盘服务暂时不可用，请稍后重试。',
  SOURCE_ALREADY_LINKED: '这个文件夹已经关联到另一卷胶片。',
  SOURCE_NOT_FOUND: '没有找到这卷胶片的百度网盘来源。',
  SOURCE_UNAVAILABLE: '无法读取百度网盘源文件，请稍后重试。',
  PREVIEW_NOT_FOUND: '没有找到可重试的预览。',
  PREVIEW_UNSUPPORTED: '该文件格式暂不支持生成预览。',
  CONVERSION_LIMIT_EXCEEDED: '预览处理超时，请稍后重试。',
  SYNC_PLAN_EXPIRED: '同步计划已过期，请重新检查变更。',
  SYNC_RUN_NOT_FOUND: '没有找到这次同步计划，请重新检查变更。'
}

const knownCodes = new Set<BaiduClientErrorCode>(
  Object.keys(errorMessages) as BaiduClientErrorCode[]
)

export class BaiduClientError extends Error {
  constructor(
    readonly code: BaiduClientErrorCode,
    message = errorMessages[code]
  ) {
    super(message)
    this.name = 'BaiduClientError'
  }
}

export type BaiduAuthorization =
  | { authorizeUrl: string; flow: 'redirect' }
  | { authorizeUrl: string; flow: 'manual'; state: string }

type StartOAuthClient = Pick<BaiduClient, 'startOAuth' | 'completeOAuth'>

export async function beginBaiduAuthorization(
  client: StartOAuthClient,
  navigate: (authorizeUrl: string) => void = (authorizeUrl) => window.location.assign(authorizeUrl),
  openAuthorization: (authorizeUrl: string) => void = (authorizeUrl) => {
    window.open(authorizeUrl, '_blank', 'noopener,noreferrer')
  },
  requestCode: () => string | null = () => window.prompt('完成百度授权后，请粘贴页面显示的授权码：'),
  authorizationCompleted: () => void = () => undefined
): Promise<void> {
  const authorization = await client.startOAuth()
  if (authorization.flow === 'redirect') {
    navigate(authorization.authorizeUrl)
    return
  }
  openAuthorization(authorization.authorizeUrl)
  const code = requestCode()?.trim()
  if (!code) return
  await client.completeOAuth(code, authorization.state)
  authorizationCompleted()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRemoteFolder(value: unknown): value is RemoteFolder {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.name === 'string'
    && typeof value.path === 'string'
    && (value.webUrl === null || typeof value.webUrl === 'string')
}

function isRemoteAsset(value: unknown): value is AssetGroup['assets'][number] {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.name === 'string'
    && typeof value.path === 'string'
    && typeof value.mimeType === 'string'
    && typeof value.sizeBytes === 'number'
    && Number.isFinite(value.sizeBytes)
    && typeof value.modifiedAt === 'string'
    && typeof value.revision === 'string'
    && (value.webUrl === null || typeof value.webUrl === 'string')
    && ['preview', 'master', 'raw'].includes(String(value.role))
}

function isAssetGroup(value: unknown): value is AssetGroup {
  return isRecord(value)
    && typeof value.key === 'string'
    && typeof value.displayName === 'string'
    && (value.conflict === null || value.conflict === 'duplicate-extension')
    && Array.isArray(value.assets)
    && value.assets.every(isRemoteAsset)
}

function isSyncDiff(value: unknown): value is SyncDiff {
  return isRecord(value)
    && Array.isArray(value.added)
    && value.added.every(isAssetGroup)
    && Array.isArray(value.updated)
    && value.updated.every(isAssetGroup)
    && Array.isArray(value.restored)
    && value.restored.every(isAssetGroup)
    && Array.isArray(value.missingAssetIds)
    && value.missingAssetIds.every((id) => typeof id === 'string')
    && Array.isArray(value.conflicts)
    && value.conflicts.every(isAssetGroup)
}

function readErrorCode(body: unknown): BaiduClientErrorCode {
  if (!isRecord(body) || typeof body.error !== 'string') return 'REQUEST_FAILED'
  return knownCodes.has(body.error as BaiduClientErrorCode)
    ? body.error as BaiduClientErrorCode
    : 'REQUEST_FAILED'
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    throw new BaiduClientError('INVALID_RESPONSE')
  }
}

function assertConnectionResponse(value: unknown): CloudConnection | null {
  if (!isRecord(value) || !('connection' in value)) throw new BaiduClientError('INVALID_RESPONSE')
  if (value.connection === null) return null
  const connection = value.connection
  if (!isRecord(connection)
    || typeof connection.id !== 'string'
    || typeof connection.ownerId !== 'string'
    || connection.provider !== 'baidu'
    || typeof connection.accountLabel !== 'string'
    || !['connected', 'needs_reauth', 'disconnected'].includes(String(connection.status))
    || !Array.isArray(connection.grantedScopes)
    || !connection.grantedScopes.every((scope) => typeof scope === 'string')
    || !(connection.lastSyncedAt === null || typeof connection.lastSyncedAt === 'string')
    || typeof connection.createdAt !== 'string'
    || typeof connection.updatedAt !== 'string') {
    throw new BaiduClientError('INVALID_RESPONSE')
  }
  return connection as unknown as CloudConnection
}

function assertAuthorizeResponse(value: unknown): BaiduAuthorization {
  if (!isRecord(value)
    || typeof value.authorizeUrl !== 'string'
    || !['redirect', 'manual'].includes(String(value.flow))) {
    throw new BaiduClientError('INVALID_RESPONSE')
  }
  let url: URL
  try {
    url = new URL(value.authorizeUrl, window.location.origin)
  } catch {
    throw new BaiduClientError('INVALID_RESPONSE')
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new BaiduClientError('INVALID_RESPONSE')
  if (value.flow === 'manual') {
    if (typeof value.state !== 'string' || value.state.length === 0) {
      throw new BaiduClientError('INVALID_RESPONSE')
    }
    return { authorizeUrl: value.authorizeUrl, flow: 'manual', state: value.state }
  }
  return { authorizeUrl: value.authorizeUrl, flow: 'redirect' }
}

function assertFolderPage(value: unknown): FolderPage {
  if (!isRecord(value)
    || !Array.isArray(value.items)
    || !value.items.every(isRemoteFolder)
    || !(value.nextCursor === null || typeof value.nextCursor === 'string')) {
    throw new BaiduClientError('INVALID_RESPONSE')
  }
  return { items: value.items, nextCursor: value.nextCursor }
}

function isSyncRun(value: unknown): value is SyncRun {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.ownerId === 'string'
    && typeof value.rollId === 'string'
    && ['planned', 'applying', 'completed', 'failed', 'expired'].includes(String(value.status))
    && isSyncDiff(value.diff)
    && typeof value.expiresAt === 'string'
    && typeof value.createdAt === 'string'
    && (value.completedAt === null || typeof value.completedAt === 'string')
}

function assertSyncRun(value: unknown): SyncRun {
  if (!isSyncRun(value)) throw new BaiduClientError('INVALID_RESPONSE')
  return value
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

export class BaiduClient {
  private readonly baseUrl: string

  constructor(
    private readonly getToken: () => Promise<string | null>,
    baseUrl = '/api'
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '')
  }

  async connection(signal?: AbortSignal): Promise<CloudConnection | null> {
    return assertConnectionResponse(await this.request('/baidu/connection', { signal }))
  }

  async startOAuth(): Promise<BaiduAuthorization> {
    return assertAuthorizeResponse(await this.request('/baidu/oauth/start', { method: 'POST' }))
  }

  async completeOAuth(code: string, state: string): Promise<void> {
    await this.request('/baidu/oauth/complete', {
      method: 'POST',
      body: JSON.stringify({ code, state })
    })
  }

  async disconnect(): Promise<void> {
    await this.request('/baidu/connection', { method: 'DELETE' })
  }

  async folders(parentId: string, cursor: string | null, signal?: AbortSignal): Promise<FolderPage> {
    const query = new URLSearchParams({ parent_id: parentId })
    if (cursor !== null) query.set('cursor', cursor)
    return assertFolderPage(await this.request(`/baidu/folders?${query.toString()}`, { method: 'GET', signal }))
  }

  async createRollSource(roll: Roll, folder: RemoteFolder): Promise<SyncRun> {
    return assertSyncRun(await this.request(`/rolls/${encodeURIComponent(roll.id)}/source`, {
      method: 'POST',
      body: JSON.stringify({ roll, folder })
    }))
  }

  async abandonRollSource(rollId: string): Promise<void> {
    await this.request(`/rolls/${encodeURIComponent(rollId)}/source`, { method: 'DELETE' })
  }

  async planSync(rollId: string): Promise<SyncRun> {
    return assertSyncRun(await this.request(`/rolls/${encodeURIComponent(rollId)}/sync/plan`, {
      method: 'POST'
    }))
  }

  async applySync(rollId: string, syncRunId: string): Promise<void> {
    await this.request(`/rolls/${encodeURIComponent(rollId)}/sync/apply`, {
      method: 'POST',
      body: JSON.stringify({ syncRunId })
    })
  }

  async retryPreview(photoId: string): Promise<void> {
    await this.request(`/photos/${encodeURIComponent(photoId)}/preview/retry`, { method: 'POST' })
  }

  private async request(path: string, init: RequestInit = {}): Promise<unknown> {
    init.signal?.throwIfAborted()
    const token = await this.getToken()
    if (!token) throw new BaiduClientError('AUTH_REQUIRED')
    init.signal?.throwIfAborted()

    let response: Response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          ...init.headers,
          Authorization: `Bearer ${token}`
        }
      })
    } catch (error) {
      if (init.signal?.aborted || isAbortError(error)) throw error
      throw new BaiduClientError('NETWORK_ERROR')
    }

    const body = await readJson(response)
    if (!response.ok) throw new BaiduClientError(readErrorCode(body))
    return body
  }
}
