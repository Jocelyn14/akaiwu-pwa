import { createClient } from '@supabase/supabase-js'
import { describe, expect, it } from 'vitest'
import { previewPath, type PreviewTask } from '../preview/preview-worker.js'
import { PreviewPipelineError } from '../preview/temp-source.js'
import { SupabasePreviewStorage } from './preview-storage.js'

interface RecordedRequest {
  url: string
  init: RequestInit
}

function storage(fetcher: typeof fetch): SupabasePreviewStorage {
  return new SupabasePreviewStorage({
    supabaseUrl: 'https://frame-index.supabase.co',
    serviceRoleKey: 'server-only-service-role-key',
    fetcher,
  })
}

function blockingFetch(requests: RecordedRequest[], started: () => void): typeof fetch {
  return ((input: URL | RequestInfo, init: RequestInit = {}) => {
    requests.push({ url: String(input), init })
    started()
    return new Promise<Response>((_resolve, reject) => {
      const signal = init.signal
      if (signal?.aborted) {
        reject(signal.reason)
        return
      }
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  }) as typeof fetch
}

async function expectRequestAborts(
  invoke: (previewStorage: SupabasePreviewStorage, signal: AbortSignal) => Promise<unknown>,
): Promise<RecordedRequest> {
  const requests: RecordedRequest[] = []
  let markStarted: () => void = () => undefined
  const started = new Promise<void>((resolve) => { markStarted = resolve })
  const previewStorage = storage(blockingFetch(requests, markStarted))
  const controller = new AbortController()

  const pending = invoke(previewStorage, controller.signal)
  await started
  controller.abort(new Error('shared deadline expired'))

  await expect(pending).rejects.toEqual(expect.objectContaining({
    code: 'SOURCE_UNAVAILABLE',
  }))
  expect(requests).toHaveLength(1)
  expect(requests[0].init.signal).toBe(controller.signal)
  return requests[0]
}

describe('SupabasePreviewStorage', () => {
  it('passes the shared signal into an in-flight create-only upload', async () => {
    const request = await expectRequestAborts((previewStorage, signal) =>
      previewStorage.upload('alice/baidu/file/revision.jpg', Buffer.from('jpeg'), {
        signal,
        overwrite: false,
      }),
    )

    expect(request).toMatchObject({
      url: 'https://frame-index.supabase.co/storage/v1/object/previews/alice/baidu/file/revision.jpg',
      init: {
        method: 'POST',
        headers: expect.objectContaining({
          apikey: 'server-only-service-role-key',
          Authorization: 'Bearer server-only-service-role-key',
          'content-type': 'image/jpeg',
          'x-upsert': 'false',
        }),
      },
    })
  })

  it('passes the shared signal into an in-flight existence check', async () => {
    const request = await expectRequestAborts((previewStorage, signal) =>
      previewStorage.exists('alice/baidu/file/revision.jpg', signal),
    )

    expect(request).toMatchObject({
      url: 'https://frame-index.supabase.co/storage/v1/object/previews/alice/baidu/file/revision.jpg',
      init: { method: 'HEAD' },
    })
  })

  it('passes the cleanup signal into an in-flight exact-object removal', async () => {
    const request = await expectRequestAborts((previewStorage, signal) =>
      previewStorage.remove('alice/baidu/file/staging/claim.jpg', signal),
    )

    expect(request).toMatchObject({
      url: 'https://frame-index.supabase.co/storage/v1/object/previews',
      init: {
        method: 'DELETE',
        headers: expect.objectContaining({ 'content-type': 'application/json' }),
        body: JSON.stringify({ prefixes: ['alice/baidu/file/staging/claim.jpg'] }),
      },
    })
  })

  it('keeps the persisted preview key identical across upload, signing, HEAD, and removal', async () => {
    const task: PreviewTask = {
      id: 'asset-1',
      ownerId: 'jo%東京',
      photoId: 'photo-1',
      connectionId: 'connection-1',
      providerFileId: '../encoded%2Fslash/镜头',
      remoteRevision: '123456789:1720000000',
      extension: '.jpg',
      assetRole: 'preview',
      previousPreviewPath: '',
      claimId: 'claim-1',
    }
    const objectPath = previewPath(task)
    expect(objectPath).toBe(
      'jo%25%E6%9D%B1%E4%BA%AC/baidu/%2E%2E%2Fencoded%252Fslash%2F%E9%95%9C%E5%A4%B4/123456789%3A1720000000.jpg',
    )

    const requests: RecordedRequest[] = []
    const fetcher = (async (input, init = {}) => {
      requests.push({ url: String(input), init })
      if (String(input).endsWith('/object/sign/previews')) {
        return new Response(JSON.stringify([{
          error: null,
          path: objectPath,
          signedURL: `/object/sign/previews/${objectPath}?token=test`,
        }]), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(null, { status: 200 })
    }) as typeof fetch
    const previewStorage = storage(fetcher)
    const client = createClient(
      'https://frame-index.supabase.co',
      'client-anon-key',
      {
        global: { fetch: fetcher },
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      },
    )

    await previewStorage.upload(objectPath, Buffer.from('jpeg'), { overwrite: false })
    await expect(previewStorage.exists(objectPath)).resolves.toBe(true)
    await expect(client.storage.from('previews').createSignedUrls([objectPath], 60))
      .resolves.toMatchObject({ error: null })
    await previewStorage.remove(objectPath)

    expect(requests[0].url).toBe(
      'https://frame-index.supabase.co/storage/v1/object/previews/jo%2525%25E6%259D%25B1%25E4%25BA%25AC/baidu/%252E%252E%252Fencoded%25252Fslash%252F%25E9%2595%259C%25E5%25A4%25B4/123456789%253A1720000000.jpg',
    )
    expect(requests[1].url).toBe(requests[0].url)
    expect(requests[2].url).toBe(
      'https://frame-index.supabase.co/storage/v1/object/sign/previews',
    )
    expect(JSON.parse(String(requests[2].init.body))).toEqual({
      expiresIn: 60,
      paths: [objectPath],
    })
    expect(requests[3]).toMatchObject({
      url: 'https://frame-index.supabase.co/storage/v1/object/previews',
      init: { method: 'DELETE' },
    })
    expect(JSON.parse(String(requests[3].init.body))).toEqual({ prefixes: [objectPath] })
  })

  it('redacts response and auth details from storage failures', async () => {
    const previewStorage = storage((async () =>
      new Response('database internals and auth details', { status: 503 })) as typeof fetch)

    await expect(previewStorage.exists('alice/baidu/file/revision.jpg'))
      .rejects.toEqual(new PreviewPipelineError('SOURCE_UNAVAILABLE'))
  })
})
