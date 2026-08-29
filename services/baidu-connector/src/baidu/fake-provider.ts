import type { RemoteFile, RemoteFolder } from '@frame-index/baidu-contracts'
import sharp from 'sharp'
import folderFixture from '../../test/fixtures/baidu-folders.json' with { type: 'json' }
import rollFixture from '../../test/fixtures/mixed-roll.json' with { type: 'json' }
import {
  BaiduProviderError,
  type BaiduProvider,
  type FilePage,
  type FolderPage,
  type TokenSet,
} from './provider.js'

interface FixturePage {
  parentId: string
  cursor: string | null
  items: RemoteFolder[]
  nextCursor: string | null
}

interface FixtureFilePage {
  folderPath: string
  cursor: string | null
  items: RemoteFile[]
  folders: RemoteFolder[]
  nextCursor: string | null
}

interface Clock {
  now(): Date
}

const tokenLifetimeMilliseconds = 2 * 60 * 60 * 1000
const fixtureFileIds = new Set((rollFixture.files as RemoteFile[]).map((file) => file.id))

async function fakeJpeg(fileId: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  signal?.throwIfAborted()
  if (!fixtureFileIds.has(fileId)) {
    throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Fake fixture file was not found')
  }
  const bytes = await sharp({
    create: {
      width: 1024,
      height: 640,
      channels: 3,
      background: { r: 90, g: 120, b: 150 },
    },
  }).jpeg({ quality: 90 }).toBuffer()
  signal?.throwIfAborted()
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

export class FakeBaiduProvider implements BaiduProvider {
  constructor(
    private readonly connectorBaseUrl: string,
    private readonly clock: Clock = { now: () => new Date() },
  ) {}

  authorizationUrl(input: { state: string; redirectUri: string }): string {
    const url = new URL('/api/baidu/oauth/fake-consent', this.connectorBaseUrl)
    url.searchParams.set('state', input.state)
    url.searchParams.set('redirect_uri', input.redirectUri)
    return url.toString()
  }

  async exchangeCode(code: string): Promise<TokenSet> {
    if (code !== 'fake-code') {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Fake authorization code is invalid')
    }
    return this.tokens('fake-access-token', 'fake-refresh-token')
  }

  async refreshToken(refreshToken: string): Promise<TokenSet> {
    if (refreshToken !== 'fake-refresh-token' && refreshToken !== 'fake-refreshed-refresh-token') {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Fake refresh token is invalid')
    }
    return this.tokens('fake-refreshed-access-token', 'fake-refreshed-refresh-token')
  }

  async account(): Promise<{ id: string; label: string }> {
    return { id: 'deterministic-account', label: 'Deterministic Baidu Account' }
  }

  async folders(
    accessToken: string,
    parentId: string,
    cursor: string | null,
  ): Promise<FolderPage> {
    void accessToken
    const page = (folderFixture.pages as FixturePage[]).find(
      (candidate) => candidate.parentId === parentId && candidate.cursor === cursor,
    )
    if (!page) {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Fake folder page was not found')
    }
    return {
      items: page.items.map((item) => ({ ...item })),
      nextCursor: page.nextCursor,
    }
  }

  async files(
    accessToken: string,
    folderPath: string,
    cursor: string | null,
  ): Promise<FilePage> {
    void accessToken
    const page = (rollFixture.pages as FixtureFilePage[]).find(
      (candidate) => candidate.folderPath === folderPath && candidate.cursor === cursor,
    )
    if (!page) {
      throw new BaiduProviderError('BAIDU_PROVIDER_ERROR', 'Fake file page was not found')
    }
    return {
      items: page.items.map((item) => ({ ...item })),
      folders: page.folders.map((folder) => ({ ...folder })),
      nextCursor: page.nextCursor,
    }
  }

  async preview(
    _accessToken: string,
    fileId: string,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    return fakeJpeg(fileId, signal)
  }

  async source(
    _accessToken: string,
    fileId: string,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    return fakeJpeg(fileId, signal)
  }

  private tokens(accessToken: string, refreshToken: string): TokenSet {
    return {
      accessToken,
      refreshToken,
      expiresAt: new Date(this.clock.now().getTime() + tokenLifetimeMilliseconds),
      scopes: ['basic', 'netdisk'],
    }
  }
}
