import { PreviewPipelineError } from '../preview/temp-source.js'

export interface PreviewStorage {
  upload(
    path: string,
    bytes: Buffer,
    options?: { signal?: AbortSignal; overwrite?: boolean },
  ): Promise<void>
  exists(path: string, signal?: AbortSignal): Promise<boolean>
  remove(path: string, signal?: AbortSignal): Promise<void>
}

interface SupabasePreviewStorageOptions {
  supabaseUrl: string
  serviceRoleKey: string
  bucket?: string
  fetcher?: typeof fetch
}

function encodedSegment(segment: string): string {
  if (segment.length === 0 || segment === '.' || segment === '..') {
    throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
  }
  return encodeURIComponent(segment)
}

function encodedObjectPath(path: string): string {
  return path.split('/').map(encodedSegment).join('/')
}

export class SupabasePreviewStorage implements PreviewStorage {
  private readonly objectBaseUrl: string
  private readonly headers: Readonly<Record<string, string>>
  private readonly bucket: string
  private readonly fetcher: typeof fetch

  constructor(options: SupabasePreviewStorageOptions) {
    this.objectBaseUrl = `${options.supabaseUrl.replace(/\/+$/, '')}/storage/v1/object`
    this.headers = {
      apikey: options.serviceRoleKey,
      Authorization: `Bearer ${options.serviceRoleKey}`,
    }
    this.bucket = encodedSegment(options.bucket ?? 'previews')
    this.fetcher = options.fetcher ?? fetch
  }

  async upload(
    path: string,
    bytes: Buffer,
    options: { signal?: AbortSignal; overwrite?: boolean } = {},
  ): Promise<void> {
    const response = await this.request(
      `${this.objectBaseUrl}/${this.bucket}/${encodedObjectPath(path)}`,
      {
        method: 'POST',
        headers: {
          ...this.headers,
          'content-type': 'image/jpeg',
          'x-upsert': String(options.overwrite ?? false),
        },
        body: Uint8Array.from(bytes),
        signal: options.signal,
      },
    )
    if (!response.ok) throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
  }

  async exists(path: string, signal?: AbortSignal): Promise<boolean> {
    const response = await this.request(
      `${this.objectBaseUrl}/${this.bucket}/${encodedObjectPath(path)}`,
      { method: 'HEAD', headers: this.headers, signal },
    )
    if (response.ok) return true
    if (response.status === 400 || response.status === 404) return false
    throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
  }

  async remove(path: string, signal?: AbortSignal): Promise<void> {
    const response = await this.request(`${this.objectBaseUrl}/${this.bucket}`, {
      method: 'DELETE',
      headers: { ...this.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ prefixes: [path] }),
      signal,
    })
    if (!response.ok) throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    try {
      init.signal?.throwIfAborted()
      const response = await this.fetcher(url, init)
      if (response.body) void response.body.cancel().catch(() => undefined)
      return response
    } catch {
      throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
    }
  }
}
