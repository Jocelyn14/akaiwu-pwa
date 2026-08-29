import type { RemoteFile, RemoteFolder } from '@frame-index/baidu-contracts'
import {
  BaiduProviderError,
  type BaiduProvider,
  type FilePage,
  type FolderPage,
  type TokenSet,
} from './provider.js'

export interface HttpBaiduProviderConfig {
  authorizeUrl: string
  tokenUrl: string
  fileApiUrl: string
  multimediaApiUrl: string
  clientId: string
  clientSecret: string
  requestTimeoutMs: number
  maxRetries?: number
  maxRetryDelayMs?: number
}

type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>
type JsonRecord = Record<string, unknown>
interface Clock {
  now(): Date
}
type Sleeper = (delayMs: number, signal?: AbortSignal) => Promise<void>

const defaultSleep: Sleeper = (delayMs, signal) => new Promise((resolve, reject) => {
  const finish = () => {
    signal?.removeEventListener('abort', abort)
    resolve()
  }
  const timer = setTimeout(finish, delayMs)
  const abort = () => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    reject(new BaiduProviderError('BAIDU_PROVIDER_UNAVAILABLE', 'Baidu request failed'))
  }
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) abort()
})

function record(value: unknown): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Provider response was malformed')
  }
  return value as JsonRecord
}

function stringField(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', `Provider field ${field} was malformed`)
  }
  return value
}

function numberField(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', `Provider field ${field} was malformed`)
  }
  return value
}

function identifier(value: unknown, field: string): string {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    String(value).length === 0
  ) {
    throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', `Provider field ${field} was malformed`)
  }
  return String(value)
}

function assertProviderSuccess(payload: JsonRecord): void {
  const errorCode = payload.errno ?? payload.error_code
  if (
    (errorCode !== undefined && errorCode !== 0 && errorCode !== '0') ||
    payload.error !== undefined ||
    payload.error_description !== undefined ||
    payload.error_msg !== undefined
  ) {
    if (
      payload.error === 'invalid_grant' ||
      payload.error === 'invalid_token' ||
      errorCode === 110 ||
      errorCode === 111 ||
      errorCode === '110' ||
      errorCode === '111'
    ) {
      throw new BaiduProviderError('BAIDU_AUTH_INVALID', 'Baidu authorization is invalid')
    }
    throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Baidu returned an error response')
  }
}

function mapFolder(value: unknown): RemoteFolder {
  const item = record(value)
  const path = stringField(item.path, 'path')
  return {
    id: path,
    name: stringField(item.server_filename, 'server_filename'),
    path,
    webUrl: baiduWebUrl(path),
  }
}

function mapFile(value: unknown): RemoteFile {
  const item = record(value)
  const modifiedSeconds = numberField(item.server_mtime, 'server_mtime')
  const path = stringField(item.path, 'path')
  return {
    id: identifier(item.fs_id, 'fs_id'),
    name: stringField(item.server_filename, 'server_filename'),
    path,
    mimeType: 'application/octet-stream',
    sizeBytes: numberField(item.size, 'size'),
    modifiedAt: new Date(modifiedSeconds * 1000).toISOString(),
    revision:
      typeof item.md5 === 'string' && item.md5.length > 0
        ? item.md5
        : `${identifier(item.fs_id, 'fs_id')}:${modifiedSeconds}`,
    webUrl: baiduWebUrl(path),
  }
}

function baiduWebUrl(path: string): string {
  return `https://pan.baidu.com/disk/main#/index?category=all&path=${encodeURIComponent(path)}`
}

function trustedDownloadUrl(value: unknown, field: string, accessToken: string): URL {
  let url: URL
  try {
    url = new URL(stringField(value, field))
  } catch {
    throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', `Provider field ${field} was malformed`)
  }
  const trustedHost = ['baidu.com', 'baidubce.com', 'baidupcs.com'].some(
    (domain) => url.hostname === domain || url.hostname.endsWith(`.${domain}`),
  )
  if (url.protocol !== 'https:' || !trustedHost || url.username || url.password) {
    throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', `Provider field ${field} was malformed`)
  }
  url.hash = ''
  url.searchParams.set('access_token', accessToken)
  return url
}

export class HttpBaiduProvider implements BaiduProvider {
  constructor(
    private readonly config: HttpBaiduProviderConfig,
    private readonly fetcher: Fetcher = fetch,
    private readonly clock: Clock = { now: () => new Date() },
    private readonly sleep: Sleeper = defaultSleep,
  ) {}

  authorizationUrl(input: { state: string; redirectUri: string }): string {
    const url = new URL(this.config.authorizeUrl)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('client_id', this.config.clientId)
    url.searchParams.set('redirect_uri', input.redirectUri)
    url.searchParams.set('scope', 'basic,netdisk')
    url.searchParams.set('state', input.state)
    return url.toString()
  }

  async exchangeCode(code: string, redirectUri: string): Promise<TokenSet> {
    return this.requestToken({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    })
  }

  async refreshToken(refreshToken: string, signal?: AbortSignal): Promise<TokenSet> {
    return this.requestToken(
      { grant_type: 'refresh_token', refresh_token: refreshToken },
      refreshToken,
      signal,
    )
  }

  async account(accessToken: string): Promise<{ id: string; label: string }> {
    const url = new URL(this.config.multimediaApiUrl)
    url.pathname = url.pathname.replace(/\/multimedia$/, '/nas')
    url.searchParams.set('method', 'uinfo')
    url.searchParams.set('access_token', accessToken)
    const payload = await this.requestJson(url)
    return {
      id: identifier(payload.uk, 'uk'),
      label: stringField(payload.baidu_name ?? payload.netdisk_name, 'baidu_name'),
    }
  }

  async folders(
    accessToken: string,
    parentId: string,
    cursor: string | null,
  ): Promise<FolderPage> {
    const folderPath = parentId === 'root' ? '/' : parentId
    if (!folderPath.startsWith('/')) {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Folder path was invalid')
    }
    const { items, nextCursor } = await this.list(accessToken, folderPath, cursor)
    return {
      items: items.filter((item) => record(item).isdir === 1).map(mapFolder),
      nextCursor,
    }
  }

  async files(
    accessToken: string,
    folderPath: string,
    cursor: string | null,
  ): Promise<FilePage> {
    const { items, nextCursor } = await this.list(accessToken, folderPath, cursor)
    return {
      items: items.filter((item) => record(item).isdir !== 1).map(mapFile),
      folders: items.filter((item) => record(item).isdir === 1).map(mapFolder),
      nextCursor,
    }
  }

  async preview(
    accessToken: string,
    fileId: string,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array> | null> {
    const metadata = await this.fileMetadata(accessToken, fileId, signal)
    if (metadata.thumbs === undefined) return null
    const thumbs = record(metadata.thumbs)
    const thumbnail = thumbs.url3 ?? thumbs.url2 ?? thumbs.url1
    if (thumbnail === undefined) return null
    return this.requestStream(trustedDownloadUrl(thumbnail, 'thumbs', accessToken), signal)
  }

  async source(
    accessToken: string,
    fileId: string,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    const metadata = await this.fileMetadata(accessToken, fileId, signal)
    return this.requestStream(trustedDownloadUrl(metadata.dlink, 'dlink', accessToken), signal)
  }

  private async fileMetadata(
    accessToken: string,
    fileId: string,
    signal?: AbortSignal,
  ): Promise<JsonRecord> {
    if (!/^\d+$/.test(fileId)) {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Provider file ID was malformed')
    }
    const url = new URL(this.config.multimediaApiUrl)
    url.searchParams.set('method', 'filemetas')
    url.searchParams.set('access_token', accessToken)
    url.searchParams.set('fsids', `[${fileId}]`)
    url.searchParams.set('dlink', '1')
    url.searchParams.set('thumb', '1')
    const payload = await this.requestJson(url, undefined, signal)
    if (!Array.isArray(payload.list) || payload.list.length !== 1) {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Provider file metadata was malformed')
    }
    const metadata = record(payload.list[0])
    if (identifier(metadata.fs_id, 'fs_id') !== fileId) {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Provider file metadata was malformed')
    }
    return metadata
  }

  private async requestToken(
    input: Record<string, string>,
    existingRefreshToken?: string,
    signal?: AbortSignal,
  ): Promise<TokenSet> {
    const body = new URLSearchParams({
      ...input,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
    })
    const payload = await this.requestJson(
      this.config.tokenUrl,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      },
      signal,
      true,
    )
    const expiresIn = numberField(payload.expires_in, 'expires_in')
    const scope = typeof payload.scope === 'string' ? payload.scope : ''
    return {
      accessToken: stringField(payload.access_token, 'access_token'),
      refreshToken:
        payload.refresh_token === undefined && existingRefreshToken
          ? existingRefreshToken
          : stringField(payload.refresh_token, 'refresh_token'),
      expiresAt: new Date(this.clock.now().getTime() + expiresIn * 1000),
      scopes: scope.split(/[ ,]+/).filter(Boolean),
    }
  }

  private async list(accessToken: string, parentId: string, cursor: string | null) {
    const start = cursor === null ? 0 : Number(cursor)
    if (!Number.isSafeInteger(start) || start < 0) {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Folder cursor was invalid')
    }
    const url = new URL(this.config.fileApiUrl)
    url.searchParams.set('method', 'list')
    url.searchParams.set('access_token', accessToken)
    url.searchParams.set('dir', parentId)
    url.searchParams.set('start', String(start))
    url.searchParams.set('limit', '100')
    const payload = await this.requestJson(url)
    if (!Array.isArray(payload.list)) {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Provider folder list was malformed')
    }
    if (
      payload.has_more !== undefined &&
      payload.has_more !== 0 &&
      payload.has_more !== 1
    ) {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Provider pagination flag was malformed')
    }
    const items = payload.list.map((item) => {
      const entry = record(item)
      if (entry.isdir !== 0 && entry.isdir !== 1) {
        throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Provider item type was malformed')
      }
      return entry
    })
    const hasMore = payload.has_more === 1 || (
      payload.has_more === undefined && items.length === 100
    )
    if (hasMore && items.length === 0) {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Provider pagination made no progress')
    }
    return {
      items,
      nextCursor: hasMore ? String(start + items.length) : null,
    }
  }

  private async requestJson(
    input: string | URL,
    init?: RequestInit,
    signal?: AbortSignal,
    acceptProviderErrorResponse = false,
  ): Promise<JsonRecord> {
    const { response, cleanup } = await this.request(
      input,
      init,
      signal,
      acceptProviderErrorResponse,
    )
    try {
      let payload: JsonRecord
      try {
        const body = await response.text()
        const identifierSafeBody = body.replace(
          /("(?:fs_id|uk)"\s*:\s*)(-?\d{16,})/g,
          '$1"$2"',
        )
        payload = record(JSON.parse(identifierSafeBody))
      } catch (error) {
        if (response.status === 401) {
          throw new BaiduProviderError('BAIDU_AUTH_INVALID', 'Baidu authorization is invalid')
        }
        if (error instanceof BaiduProviderError) throw error
        throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Baidu response was not JSON')
      }
      if (response.status === 401) {
        throw new BaiduProviderError('BAIDU_AUTH_INVALID', 'Baidu authorization is invalid')
      }
      assertProviderSuccess(payload)
      return payload
    } finally {
      cleanup()
    }
  }

  private async requestStream(
    input: string | URL,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    const { response, cleanup } = await this.request(input, {
      headers: { 'user-agent': 'pan.baidu.com' },
    }, signal)
    if (!response.body) {
      cleanup()
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Baidu response body was missing')
    }
    const reader = response.body.getReader()
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read()
          if (chunk.done) {
            cleanup()
            controller.close()
          } else {
            controller.enqueue(chunk.value)
          }
        } catch (error) {
          cleanup()
          controller.error(error)
        }
      },
      async cancel(reason) {
        cleanup()
        await reader.cancel(reason)
      },
    })
  }

  private async request(
    input: string | URL,
    init?: RequestInit,
    signal?: AbortSignal,
    acceptProviderErrorResponse = false,
  ): Promise<{ response: Response; cleanup: () => void }> {
    const maxRetries = this.config.maxRetries ?? 2
    for (let attempt = 0; ; attempt += 1) {
      const pending = this.requestOnce(input, init, signal)
      let response: Response
      try {
        response = await pending.response
      } catch (error) {
        pending.cleanup()
        if (error instanceof BaiduProviderError) throw error
        throw new BaiduProviderError('BAIDU_PROVIDER_UNAVAILABLE', 'Baidu request failed')
      }
      if (response.status === 429) {
        const delayMs = this.retryDelay(response.headers.get('retry-after'), attempt)
        pending.cleanup()
        await response.body?.cancel().catch(() => undefined)
        if (attempt >= maxRetries) {
          throw new BaiduProviderError(
            'BAIDU_RATE_LIMITED',
            'Baidu rate limit was exhausted',
            Math.max(1, Math.ceil(delayMs / 1_000)),
          )
        }
        await this.sleep(delayMs, signal)
        continue
      }
      if (!response.ok) {
        if (acceptProviderErrorResponse && (response.status === 400 || response.status === 401)) {
          return { response, cleanup: pending.cleanup }
        }
        pending.cleanup()
        await response.body?.cancel().catch(() => undefined)
        throw new BaiduProviderError(
          'BAIDU_PROVIDER_UNAVAILABLE',
          'Baidu request was unsuccessful',
        )
      }
      return { response, cleanup: pending.cleanup }
    }
  }

  private requestOnce(
    input: string | URL,
    init?: RequestInit,
    signal?: AbortSignal,
  ): { response: Promise<Response>; cleanup: () => void } {
    const abortController = new AbortController()
    const abort = () => abortController.abort()
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    const timeout = setTimeout(() => abortController.abort(), this.config.requestTimeoutMs)
    return {
      response: this.fetcher(input, { ...init, signal: abortController.signal }).catch(() => {
        throw new BaiduProviderError('BAIDU_PROVIDER_UNAVAILABLE', 'Baidu request failed')
      }),
      cleanup: () => {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
      },
    }
  }

  private retryDelay(retryAfter: string | null, attempt: number): number {
    const maximum = this.config.maxRetryDelayMs ?? 2_000
    if (retryAfter) {
      const seconds = Number(retryAfter)
      if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1_000, maximum)
      const retryAt = Date.parse(retryAfter)
      if (Number.isFinite(retryAt)) {
        return Math.min(Math.max(0, retryAt - this.clock.now().getTime()), maximum)
      }
    }
    return Math.min(250 * (2 ** attempt), maximum)
  }
}
