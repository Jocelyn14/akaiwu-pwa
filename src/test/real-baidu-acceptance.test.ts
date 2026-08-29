import { describe, expect, it, vi } from 'vitest'
import {
  evaluateRealBaiduGate,
  renameBaiduFixture,
  waitForBaiduFixtureFilename,
  type BaiduFixtureMutation,
  type GateEnvironment,
} from './real-baidu-acceptance'

const completeEnvironment: GateEnvironment = {
  RUN_REAL_BAIDU: '1',
  REAL_BAIDU_APP_APPROVED: '1',
  REAL_BAIDU_MANUAL_OAUTH: '1',
  REAL_TEST_STORAGE_READY: '1',
  REAL_TEST_DISPOSABLE_FOLDER: '1',
  REAL_FRAME_INDEX_URL: 'https://frame-index.example.test',
  REAL_TEST_EMAIL: 'test@example.test',
  REAL_TEST_PASSWORD: 'password',
  REAL_TEST_BAIDU_ACCOUNT_LABEL: 'Disposable account',
  REAL_TEST_FOLDER_NAME: 'Frame Index Acceptance',
  REAL_TEST_FOLDER_PATH: '/apps/Frame Index Acceptance',
  REAL_TEST_ROLL_TITLE: 'Acceptance Roll',
  REAL_TEST_JPEG_FILENAME: '001.jpg',
  REAL_TEST_RENAMED_JPEG_FILENAME: '001-acceptance-renamed.jpg',
  REAL_TEST_TIFF_RAW_FILENAME: '001.tif',
  REAL_TEST_MUTATION_ACCESS_TOKEN: 'short-lived-token',
  BAIDU_AUTHORIZE_URL: 'https://openapi.baidu.com/oauth/2.0/authorize',
  BAIDU_TOKEN_URL: 'https://openapi.baidu.com/oauth/2.0/token',
  BAIDU_FILE_API_URL: 'https://pan.baidu.com/rest/2.0/xpan/file',
  BAIDU_MULTIMEDIA_API_URL: 'https://pan.baidu.com/rest/2.0/xpan/multimedia',
  BAIDU_CLIENT_ID: 'client-id',
  BAIDU_CLIENT_SECRET: 'client-secret',
  CREDENTIAL_ENCRYPTION_KEY: 'encryption-key',
  BAIDU_REDIRECT_URI: 'https://frame-index.example.test/api/baidu/oauth/callback',
}

const mutation: BaiduFixtureMutation = {
  fileApiUrl: 'https://pan.baidu.com/rest/2.0/xpan/file',
  accessToken: 'short-lived-token',
  folderPath: '/apps/Frame Index Acceptance',
  sourceFilename: '001.jpg',
  targetFilename: '001-acceptance-renamed.jpg',
}

describe('real Baidu acceptance prerequisites', () => {
  it('enables only a complete dedicated disposable-folder rehearsal', () => {
    expect(evaluateRealBaiduGate(completeEnvironment)).toEqual({ enabled: true, missing: [] })

    const readiness = evaluateRealBaiduGate({
      ...completeEnvironment,
      REAL_TEST_DISPOSABLE_FOLDER: '0',
    })
    expect(readiness.enabled).toBe(false)
    expect(readiness.missing).toContain('REAL_TEST_DISPOSABLE_FOLDER=1')
  })

  it('rejects unsafe or no-op fixture rename inputs before enabling network access', () => {
    const readiness = evaluateRealBaiduGate({
      ...completeEnvironment,
      REAL_TEST_FOLDER_PATH: '/',
      REAL_TEST_RENAMED_JPEG_FILENAME: '001.jpg',
    })
    expect(readiness.enabled).toBe(false)
    expect(readiness.missing).toEqual(expect.arrayContaining([
      'dedicated REAL_TEST_FOLDER_PATH',
      'distinct REAL_TEST_RENAMED_JPEG_FILENAME',
    ]))
  })

  it('accepts the connector keyring alternative without requiring the legacy single key', () => {
    expect(evaluateRealBaiduGate({
      ...completeEnvironment,
      CREDENTIAL_ENCRYPTION_KEY: undefined,
      CREDENTIAL_ACTIVE_KEY_VERSION: '2',
      CREDENTIAL_ENCRYPTION_KEYS: '1:old-key,2:active-key',
    })).toEqual({ enabled: true, missing: [] })
  })

  it('rejects ambiguous connector encryption configuration', () => {
    const readiness = evaluateRealBaiduGate({
      ...completeEnvironment,
      CREDENTIAL_ACTIVE_KEY_VERSION: '2',
      CREDENTIAL_ENCRYPTION_KEYS: '1:old-key,2:active-key',
    })
    expect(readiness.enabled).toBe(false)
    expect(readiness.missing).toContain('exclusive credential encryption configuration')
  })
})

describe('real Baidu fixture mutation', () => {
  it('sends one synchronous rename through the approved file-manager endpoint', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('{"errno":0,"info":[]}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )

    await renameBaiduFixture(mutation, fetcher)

    expect(fetcher).toHaveBeenCalledOnce()
    const [input, init] = fetcher.mock.calls[0]!
    const url = new URL(String(input))
    expect(url.origin + url.pathname).toBe('https://pan.baidu.com/rest/2.0/xpan/file')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      method: 'filemanager',
      access_token: 'short-lived-token',
      opera: 'rename',
    })
    expect(init?.method).toBe('POST')
    const body = new URLSearchParams(String(init?.body))
    expect(Object.fromEntries(body)).toEqual({
      async: '0',
      ondup: 'fail',
      filelist: JSON.stringify([{
        path: '/apps/Frame Index Acceptance/001.jpg',
        newname: '001-acceptance-renamed.jpg',
      }]),
    })
  })

  it('fails with a sanitized error when Baidu rejects the fixture rename', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('{"errno":-9,"request_id":"private-provider-detail"}', { status: 200 }),
    )

    await expect(renameBaiduFixture(mutation, fetcher)).rejects.toThrow(
      'Baidu fixture rename failed (errno -9)',
    )
    await expect(renameBaiduFixture(mutation, fetcher)).rejects.not.toThrow(
      /short-lived-token|private-provider-detail/,
    )
  })

  it('polls the real folder listing until the renamed fixture is observable', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        errno: 0,
        has_more: 0,
        list: [{ server_filename: '001.jpg', isdir: 0 }],
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        errno: 0,
        has_more: 0,
        list: [{ server_filename: '001-acceptance-renamed.jpg', isdir: 0 }],
      })))

    await waitForBaiduFixtureFilename(mutation, '001-acceptance-renamed.jpg', {
      attempts: 2,
      intervalMs: 0,
      fetcher,
    })

    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
