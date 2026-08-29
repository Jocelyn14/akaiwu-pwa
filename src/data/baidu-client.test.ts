import type { AssetGroup, CloudConnection, RemoteFolder, SyncRun } from '@frame-index/baidu-contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Roll } from '../domain/types'
import { BaiduClient, BaiduClientError, beginBaiduAuthorization } from './baidu-client'

const connection: CloudConnection = {
  id: 'connection-1', ownerId: 'jo', provider: 'baidu', accountLabel: 'Jo 的网盘',
  status: 'connected', grantedScopes: ['netdisk'], lastSyncedAt: null,
  createdAt: '2026-08-26T00:00:00.000Z', updatedAt: '2026-08-26T00:00:00.000Z'
}

const group: AssetGroup = {
  key: '001',
  displayName: '001',
  conflict: null,
  assets: [{
    id: 'file-1', name: '001.dng', path: '/胶片/001.dng', mimeType: 'image/x-adobe-dng',
    sizeBytes: 1024, modifiedAt: '2026-08-26T00:00:00.000Z', revision: 'revision-1',
    webUrl: null, role: 'raw'
  }]
}

const syncRun: SyncRun = {
  id: 'run-1', ownerId: 'jo', rollId: 'roll-1', status: 'planned',
  diff: { added: [group], updated: [], restored: [], missingAssetIds: [], conflicts: [] },
  expiresAt: '2026-08-27T00:00:00.000Z', createdAt: '2026-08-26T00:00:00.000Z', completedAt: null
}

const roll: Roll = {
  id: 'roll-1', ownerId: 'jo', code: 'FI-001', title: '上海雨夜', filmStock: 'Portra 400',
  format: '35mm', iso: 400, shotFrom: '2026-08-01', shotTo: '2026-08-02', location: '上海',
  camera: 'M6', lens: '35mm', developmentDate: '2026-08-10', developmentProcess: 'C-41',
  scanDate: '2026-08-20', scanMethod: 'Noritsu', lab: '', sourceLocation: '/胶片/上海雨夜',
  notes: '', importStatus: 'draft', createdAt: '2026-08-26T00:00:00.000Z',
  updatedAt: '2026-08-26T00:00:00.000Z', deletedAt: null
}

afterEach(() => vi.unstubAllGlobals())

function response(body: unknown, status = 200) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' }
  })
}

describe('BaiduClient', () => {
  it('attaches the current session bearer token to connector requests', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ connection }))
    vi.stubGlobal('fetch', fetcher)

    await expect(new BaiduClient(async () => 'session-token').connection()).resolves.toEqual(connection)
    expect(fetcher).toHaveBeenCalledWith('/api/baidu/connection', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer session-token' })
    }))
  })

  it('maps connector error codes to stable user-safe Chinese errors', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(
      response({ error: 'BAIDU_REAUTH_REQUIRED', detail: 'access token secret' }, 401)
    ))

    await expect(new BaiduClient(async () => 'session-token').folders('root', null)).rejects.toMatchObject({
      name: 'BaiduClientError',
      code: 'BAIDU_REAUTH_REQUIRED',
      message: '百度网盘授权已失效，请重新授权。'
    })
  })

  it('uses a stable network error without exposing transport details', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockRejectedValue(new Error('token=private')))

    await expect(new BaiduClient(async () => 'session-token').connection()).rejects.toEqual(
      new BaiduClientError('NETWORK_ERROR', '无法连接百度网盘服务，请检查网络后重试。')
    )
  })

  it('does not send an unauthenticated connector request', async () => {
    const fetcher = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetcher)

    await expect(new BaiduClient(async () => null).connection()).rejects.toMatchObject({
      code: 'AUTH_REQUIRED'
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('opens manual authorization and submits the pasted code with its one-time state', async () => {
    const navigate = vi.fn()
    const openAuthorization = vi.fn()
    const requestCode = vi.fn().mockReturnValue(' pasted-code ')
    const authorizationCompleted = vi.fn()
    const client = {
      startOAuth: vi.fn().mockResolvedValue({
        authorizeUrl: 'https://pan.baidu.com/oauth',
        flow: 'manual' as const,
        state: 'one-time-state'
      }),
      completeOAuth: vi.fn().mockResolvedValue(undefined)
    }

    await beginBaiduAuthorization(
      client,
      navigate,
      openAuthorization,
      requestCode,
      authorizationCompleted
    )

    expect(navigate).not.toHaveBeenCalled()
    expect(openAuthorization).toHaveBeenCalledWith('https://pan.baidu.com/oauth')
    expect(client.completeOAuth).toHaveBeenCalledWith('pasted-code', 'one-time-state')
    expect(authorizationCompleted).toHaveBeenCalledOnce()
  })

  it('implements every connector method with the route contract', async () => {
    const folder: RemoteFolder = { id: 'folder-1', name: '上海雨夜', path: '/胶片/上海雨夜', webUrl: null }
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response({ authorizeUrl: 'https://pan.baidu.com/oauth', flow: 'manual', state: 'state-1' }))
      .mockResolvedValueOnce(response(undefined, 204))
      .mockResolvedValueOnce(response(undefined, 204))
      .mockResolvedValueOnce(response({ items: [folder], nextCursor: 'page-2' }))
      .mockResolvedValueOnce(response(syncRun, 201))
      .mockResolvedValueOnce(response(undefined, 204))
      .mockResolvedValueOnce(response(syncRun))
      .mockResolvedValueOnce(response(syncRun))
      .mockResolvedValueOnce(response({ status: 'pending' }, 202))
    vi.stubGlobal('fetch', fetcher)
    const client = new BaiduClient(async () => 'session-token')

    await expect(client.startOAuth()).resolves.toEqual({ authorizeUrl: 'https://pan.baidu.com/oauth', flow: 'manual', state: 'state-1' })
    await expect(client.completeOAuth('code-1', 'state-1')).resolves.toBeUndefined()
    await expect(client.disconnect()).resolves.toBeUndefined()
    await expect(client.folders('folder/父级', '下一页')).resolves.toEqual({ items: [folder], nextCursor: 'page-2' })
    await expect(client.createRollSource(roll, folder)).resolves.toEqual(syncRun)
    await expect(client.abandonRollSource('roll-1')).resolves.toBeUndefined()
    await expect(client.planSync('roll-1')).resolves.toEqual(syncRun)
    await expect(client.applySync('roll-1', 'run-1')).resolves.toBeUndefined()
    await expect(client.retryPreview('photo-1')).resolves.toBeUndefined()

    expect(fetcher.mock.calls.map(([url, options]) => [url, options?.method, options?.body])).toEqual([
      ['/api/baidu/oauth/start', 'POST', undefined],
      ['/api/baidu/oauth/complete', 'POST', JSON.stringify({ code: 'code-1', state: 'state-1' })],
      ['/api/baidu/connection', 'DELETE', undefined],
      ['/api/baidu/folders?parent_id=folder%2F%E7%88%B6%E7%BA%A7&cursor=%E4%B8%8B%E4%B8%80%E9%A1%B5', 'GET', undefined],
      ['/api/rolls/roll-1/source', 'POST', JSON.stringify({ roll, folder })],
      ['/api/rolls/roll-1/source', 'DELETE', undefined],
      ['/api/rolls/roll-1/sync/plan', 'POST', undefined],
      ['/api/rolls/roll-1/sync/apply', 'POST', JSON.stringify({ syncRunId: 'run-1' })],
      ['/api/photos/photo-1/preview/retry', 'POST', undefined]
    ])
  })

  it.each([
    { ...syncRun, diff: {} },
    { ...syncRun, diff: { ...syncRun.diff, missingAssetIds: [7] } },
    { ...syncRun, diff: { ...syncRun.diff, added: [{ ...group, conflict: 'unexpected' }] } },
    { ...syncRun, diff: { ...syncRun.diff, added: [{ ...group, assets: [{ ...group.assets[0], role: 'original' }] }] } },
    { ...syncRun, diff: { ...syncRun.diff, added: [{ ...group, assets: [{ ...group.assets[0], sizeBytes: '1024' }] }] } }
  ])('rejects malformed sync success bodies with the stable response error', async (body) => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response(body)))

    await expect(new BaiduClient(async () => 'session-token').planSync('roll-1')).rejects.toEqual(
      new BaiduClientError('INVALID_RESPONSE')
    )
  })

  it('forwards folder cancellation and does not turn aborts into user-facing network errors', async () => {
    const controller = new AbortController()
    const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    vi.stubGlobal('fetch', fetcher)

    const request = new BaiduClient(async () => 'session-token').folders('root', null, controller.signal)
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalled())
    controller.abort()

    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetcher).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ signal: controller.signal }))
  })

  it.each([
    ['startOAuth', (client: BaiduClient) => client.startOAuth()],
    ['disconnect', (client: BaiduClient) => client.disconnect()],
    ['applySync', (client: BaiduClient) => client.applySync('roll-1', 'run-1')]
  ])('does not automatically retry %s', async (_name, invoke) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ error: 'BAIDU_RATE_LIMITED' }, 429))
    vi.stubGlobal('fetch', fetcher)

    await expect(invoke(new BaiduClient(async () => 'session-token'))).rejects.toMatchObject({
      code: 'BAIDU_RATE_LIMITED'
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
