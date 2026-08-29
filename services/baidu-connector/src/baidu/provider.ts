import type { RemoteFile, RemoteFolder } from '@frame-index/baidu-contracts'

export interface TokenSet {
  accessToken: string
  refreshToken?: string
  expiresAt: Date
  scopes: string[]
}

export interface FolderPage {
  items: RemoteFolder[]
  nextCursor: string | null
}

export interface FilePage {
  items: RemoteFile[]
  folders: RemoteFolder[]
  nextCursor: string | null
}

export interface BaiduProvider {
  authorizationUrl(input: { state: string; redirectUri: string }): string
  exchangeCode(code: string, redirectUri: string): Promise<TokenSet>
  refreshToken(refreshToken: string, signal?: AbortSignal): Promise<TokenSet>
  account(accessToken: string): Promise<{ id: string; label: string }>
  folders(accessToken: string, parentId: string, cursor: string | null): Promise<FolderPage>
  files(accessToken: string, folderPath: string, cursor: string | null): Promise<FilePage>
  preview(
    accessToken: string,
    fileId: string,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array> | null>
  source(
    accessToken: string,
    fileId: string,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>>
}

export type BaiduProviderErrorCode =
  | 'BAIDU_PROVIDER_ERROR'
  | 'BAIDU_PROVIDER_UNAVAILABLE'
  | 'BAIDU_PROVIDER_UNSUPPORTED'
  | 'BAIDU_AUTH_INVALID'
  | 'BAIDU_RATE_LIMITED'

export class BaiduProviderError extends Error {
  constructor(
    readonly code: BaiduProviderErrorCode,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(message)
    this.name = 'BaiduProviderError'
  }
}
