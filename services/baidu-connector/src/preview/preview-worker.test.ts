import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeBaiduProvider } from '../baidu/fake-provider.js'
import { BaiduProviderError, type BaiduProvider } from '../baidu/provider.js'
import { BaiduReauthRequiredError } from '../routes/credential-access.js'
import {
  PostgresPreviewRepository,
  PreviewWorker,
  previewPath,
  type PreviewQueue,
  type PreviewTask,
} from './preview-worker.js'
import { RasterDecoder } from './raster-decoder.js'
import { RawDecoder, type RawExecutor } from './raw-decoder.js'
import { TempSource } from './temp-source.js'
import { PreviewPipelineError } from './temp-source.js'

const roots: string[] = []

async function testRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'frame-index-preview-test-'))
  roots.push(root)
  return root
}

async function raster(
  width: number,
  height: number,
  format: 'jpeg' | 'tiff' = 'jpeg',
): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 90, g: 120, b: 150 } },
  }).toFormat(format).toBuffer()
}

function asStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

const baseTask: PreviewTask = {
  id: 'asset-1',
  ownerId: 'alice',
  photoId: 'photo-1',
  connectionId: 'connection-1',
  providerFileId: 'file-1',
  remoteRevision: 'revision-1',
  extension: '.jpg',
  assetRole: 'preview',
  previousPreviewPath: 'alice/baidu/file-1/revision-0.jpg',
  claimId: 'claim-1',
}

class MemoryQueue implements PreviewQueue {
  readonly tasks: PreviewTask[]
  readonly failures: Array<{ id: string; error: string }> = []
  readonly sourceFailureFlags: boolean[] = []
  readonly ready: Array<{ id: string; path: string }> = []
  readonly released: string[] = []
  nextCalls = 0
  beforeNext: (() => Promise<void>) | undefined
  publishable = true

  constructor(tasks: PreviewTask[] = [baseTask]) {
    this.tasks = [...tasks]
  }

  async nextPending(): Promise<PreviewTask | null> {
    this.nextCalls += 1
    await this.beforeNext?.()
    return this.tasks.shift() ?? null
  }

  async markReady(task: PreviewTask, path: string): Promise<boolean> {
    this.ready.push({ id: task.id, path })
    return true
  }

  async canPublish(): Promise<boolean> {
    return this.publishable
  }

  async markFailed(task: PreviewTask, error: string, sourceFailure = false): Promise<void> {
    this.failures.push({ id: task.id, error })
    this.sourceFailureFlags.push(sourceFailure)
  }

  async release(task: PreviewTask): Promise<void> {
    this.released.push(task.id)
  }
}

class MemoryStorage {
  uploaded: Buffer = Buffer.alloc(0)
  uploadedPath = ''
  existsResult = true
  uploadError: Error | null = null
  events: string[] = []
  removed: string[] = []
  uploadSignals: Array<AbortSignal | undefined> = []
  uploadOverwrite: Array<boolean | undefined> = []
  existsSignals: Array<AbortSignal | undefined> = []
  removeSignals: Array<AbortSignal | undefined> = []

  async upload(
    path: string,
    bytes: Buffer,
    options: { signal?: AbortSignal; overwrite?: boolean } = {},
  ): Promise<void> {
    this.events.push('upload')
    this.uploadSignals.push(options.signal)
    this.uploadOverwrite.push(options.overwrite)
    if (this.uploadError) throw this.uploadError
    this.uploadedPath = path
    this.uploaded = bytes
  }

  async exists(_path?: string, signal?: AbortSignal): Promise<boolean> {
    this.events.push('verify')
    this.existsSignals.push(signal)
    return this.existsResult
  }

  async remove(path: string, signal?: AbortSignal): Promise<void> {
    this.events.push('remove')
    this.removed.push(path)
    this.removeSignals.push(signal)
  }
}

function provider(input: {
  preview?: ReadableStream<Uint8Array> | null
  source?: ReadableStream<Uint8Array>
  events?: string[]
}): BaiduProvider {
  return {
    authorizationUrl: () => '',
    async exchangeCode() { throw new Error('unused') },
    async refreshToken() { throw new Error('unused') },
    async account() { throw new Error('unused') },
    async folders() { throw new Error('unused') },
    async files() { throw new Error('unused') },
    async preview() {
      input.events?.push('provider-preview')
      return input.preview ?? null
    },
    async source() {
      input.events?.push('provider-source')
      if (!input.source) throw new Error('source was not expected')
      return input.source
    },
  }
}

async function worker(input: {
  queue?: MemoryQueue
  storage?: MemoryStorage
  provider: BaiduProvider
  rawDecoder?: Pick<RawDecoder, 'decode'>
  maxBytes?: number
  timeoutMs?: number
  processingTimeoutMs?: number
  scheduleTimeout?: (callback: () => void, delayMs: number) => () => void
  cleanupTimeoutMs?: number
  scheduleCleanupTimeout?: (callback: () => void, delayMs: number) => () => void
  access?: {
    runProviderCall<Result>(
      userId: string,
      operation: (access: { connectionId: string; accessToken: string }) => Promise<Result>,
      signal?: AbortSignal,
    ): Promise<Result | null>
  }
}) {
  const rootDirectory = await testRoot()
  const queue = input.queue ?? new MemoryQueue()
  const storage = input.storage ?? new MemoryStorage()
  const rasterDecoder = new RasterDecoder()
  return {
    rootDirectory,
    queue,
    storage,
    worker: new PreviewWorker({
      queue,
      storage,
      provider: input.provider,
      access: input.access ?? {
        async runProviderCall(_userId, operation) {
          try {
            return await operation({
              connectionId: 'connection-1',
              accessToken: 'never-log-this-token',
            })
          } catch (error) {
            if (error instanceof BaiduProviderError && error.code === 'BAIDU_AUTH_INVALID') {
              throw new BaiduReauthRequiredError()
            }
            throw error
          }
        },
      },
      tempSources: new TempSource({
        rootDirectory,
        maxBytes: input.maxBytes ?? 10_000_000,
        timeoutMs: input.timeoutMs ?? 1_000,
      }),
      rasterDecoder,
      rawDecoder: input.rawDecoder ?? new RawDecoder({ rasterDecoder }),
      processingTimeoutMs: input.processingTimeoutMs,
      scheduleTimeout: input.scheduleTimeout,
      cleanupTimeoutMs: input.cleanupTimeoutMs,
      scheduleCleanupTimeout: input.scheduleCleanupTimeout,
    }),
  }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('PreviewWorker', () => {
  it('runs the deterministic fake provider through conversion and private storage', async () => {
    const task = { ...baseTask, providerFileId: 'jpeg-001' }
    const setup = await worker({
      queue: new MemoryQueue([task]),
      provider: new FakeBaiduProvider('http://connector.test'),
    })

    await expect(setup.worker.runNext()).resolves.toBe(true)

    expect(await sharp(setup.storage.uploaded).metadata()).toMatchObject({
      width: 512,
      height: 320,
      format: 'jpeg',
    })
    expect(setup.queue.ready).toEqual([{ id: 'asset-1', path: previewPath(task) }])
  })

  it('provides a deterministic source stream for known fake fixture files', async () => {
    const fake = new FakeBaiduProvider('http://connector.test')

    const source = await fake.source('fake-access-token', 'jpeg-001')
    const bytes = Buffer.from(await new Response(source).arrayBuffer())

    expect(await sharp(bytes).metadata()).toMatchObject({
      width: 1024,
      height: 640,
      format: 'jpeg',
    })
  })

  it('uses a provider thumbnail before the original and emits a 512px quality-82 JPEG', async () => {
    const events: string[] = []
    const thumbnail = await readFile(new URL('../../test/fixtures/sample.jpg', import.meta.url))
    const setup = await worker({ provider: provider({ preview: asStream(thumbnail), events }) })

    await expect(setup.worker.runNext()).resolves.toBe(true)

    const metadata = await sharp(setup.storage.uploaded).metadata()
    const expected = await sharp(thumbnail)
      .rotate()
      .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer()
    expect(metadata).toMatchObject({ width: 512, height: 320, format: 'jpeg' })
    expect(setup.storage.uploaded.equals(expected)).toBe(true)
    expect(events).toEqual(['provider-preview'])
  })

  it('converts a TIFF source when the provider has no thumbnail', async () => {
    const events: string[] = []
    const tiff = await readFile(new URL('../../test/fixtures/sample.tif', import.meta.url))
    const queue = new MemoryQueue([{ ...baseTask, assetRole: 'master', extension: '.tif' }])
    const setup = await worker({
      queue,
      provider: provider({ preview: null, source: asStream(tiff), events }),
    })

    await setup.worker.runNext()

    expect(await sharp(setup.storage.uploaded).metadata()).toMatchObject({
      width: 512,
      height: 384,
      format: 'jpeg',
    })
    expect(events).toEqual(['provider-preview', 'provider-source'])
  })

  it('falls back to the source when the provider thumbnail is corrupt', async () => {
    const events: string[] = []
    const source = await raster(640, 400)
    const setup = await worker({
      provider: provider({
        preview: asStream(Buffer.from('not-an-image')),
        source: asStream(source),
        events,
      }),
    })

    await setup.worker.runNext()

    expect(await sharp(setup.storage.uploaded).metadata()).toMatchObject({
      width: 512,
      height: 320,
      format: 'jpeg',
    })
    expect(events).toEqual(['provider-preview', 'provider-source'])
    expect(setup.queue.failures).toEqual([])
  })

  it('marks a source decode failure unreadable with a stable preview error', async () => {
    const setup = await worker({
      provider: provider({
        preview: null,
        source: asStream(Buffer.from('not-an-image')),
      }),
    })

    await setup.worker.runNext()

    expect(setup.queue.failures).toEqual([{ id: 'asset-1', error: 'SOURCE_UNAVAILABLE' }])
    expect(setup.queue.sourceFailureFlags).toEqual([true])
    expect(setup.storage.removed).not.toContain(baseTask.previousPreviewPath)
  })

  it('falls back to the source when thumbnail acquisition fails', async () => {
    const events: string[] = []
    const source = await raster(4, 3)
    const setup = await worker({
      provider: {
        ...provider({ source: asStream(source), events }),
        async preview() {
          events.push('provider-preview')
          throw new Error('temporary thumbnail endpoint failure')
        },
      },
    })

    await setup.worker.runNext()

    expect(await sharp(setup.storage.uploaded).metadata()).toMatchObject({ width: 4, height: 3 })
    expect(events).toEqual(['provider-preview', 'provider-source'])
  })

  it('falls back to the source when the provider thumbnail exceeds the byte limit', async () => {
    const events: string[] = []
    const source = await raster(1, 1)
    const setup = await worker({
      provider: provider({
        preview: asStream(Buffer.alloc(501)),
        source: asStream(source),
        events,
      }),
      maxBytes: 500,
    })

    await setup.worker.runNext()

    expect(await sharp(setup.storage.uploaded).metadata()).toMatchObject({
      width: 1,
      height: 1,
      format: 'jpeg',
    })
    expect(events).toEqual(['provider-preview', 'provider-source'])
  })

  it('uses one deterministic end-to-end deadline instead of a thumbnail-local timer', async () => {
    const events: string[] = []
    const signals: AbortSignal[] = []
    let scheduledDelay: number | undefined
    const source = asStream(Buffer.from('fake-raw'))
    const queue = new MemoryQueue([{ ...baseTask, assetRole: 'raw', extension: '.dng' }])
    const setup = await worker({
      queue,
      provider: {
        ...provider({ source, events }),
        async preview(_accessToken, _fileId, signal) {
          events.push('provider-preview')
          signals.push(signal as AbortSignal)
          return null
        },
        async source(_accessToken, _fileId, signal) {
          events.push('provider-source')
          signals.push(signal as AbortSignal)
          return source
        },
      },
      access: {
        async runProviderCall(_userId, operation, signal) {
          signals.push(signal as AbortSignal)
          return operation({
            connectionId: 'connection-1',
            accessToken: 'never-log-this-token',
          })
        },
      },
      rawDecoder: {
        async decode(_path, signal) {
          signals.push(signal as AbortSignal)
          return raster(2, 1)
        },
      },
      processingTimeoutMs: 300_000,
      scheduleTimeout(_callback, delayMs) {
        scheduledDelay = delayMs
        return () => undefined
      },
    })

    await setup.worker.runNext()

    expect(scheduledDelay).toBe(300_000)
    expect(await sharp(setup.storage.uploaded).metadata()).toMatchObject({ width: 2, height: 1 })
    expect(events).toEqual(['provider-preview', 'provider-source'])
    expect(signals).toHaveLength(4)
    expect(signals.every((signal) => signal === signals[0])).toBe(true)
    expect(setup.storage.uploadSignals.every((signal) => signal === signals[0])).toBe(true)
    expect(setup.storage.existsSignals.every((signal) => signal === signals[0])).toBe(true)
  })

  it('deterministically aborts blocked provider work when the shared deadline expires', async () => {
    const queue = new MemoryQueue()
    let expire: () => void = () => undefined
    let previewStarted: () => void = () => undefined
    const didStart = new Promise<void>((resolve) => { previewStarted = resolve })
    const setup = await worker({
      queue,
      provider: {
        ...provider({}),
        async preview(_accessToken, _fileId, signal) {
          previewStarted()
          return new Promise<ReadableStream<Uint8Array> | null>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('deadline')), { once: true })
          })
        },
      },
      processingTimeoutMs: 300_000,
      scheduleTimeout(callback) {
        expire = callback
        return () => undefined
      },
    })

    const pending = setup.worker.runNext()
    await didStart
    expire()
    await pending

    expect(queue.released).toEqual(['asset-1'])
    expect(queue.failures).toEqual([])
    expect(setup.storage.uploadedPath).toBe('')
  })

  it('cleans a possibly committed staging upload when its response is lost to abort', async () => {
    const queue = new MemoryQueue()
    const storage = new MemoryStorage()
    let expire: () => void = () => undefined
    let uploadStarted: () => void = () => undefined
    const didStart = new Promise<void>((resolve) => { uploadStarted = resolve })
    storage.upload = async (_path, _bytes, options = {}) => {
      uploadStarted()
      await new Promise<void>((resolve) => {
        options.signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
    }
    const setup = await worker({
      queue,
      storage,
      provider: provider({ preview: asStream(await raster(2, 1)) }),
      scheduleTimeout(callback) {
        expire = callback
        return () => undefined
      },
    })

    const pending = setup.worker.runNext()
    await didStart
    expire()
    await pending

    expect(queue.released).toEqual(['asset-1'])
    expect(queue.failures).toEqual([])
    expect(queue.ready).toEqual([])
    expect(storage.removed).toEqual([expect.stringContaining('/staging/claim-1.jpg')])
  })

  it('aborts an in-flight staging existence check when the shared deadline expires', async () => {
    const queue = new MemoryQueue()
    const storage = new MemoryStorage()
    let expire: () => void = () => undefined
    let existsStarted: () => void = () => undefined
    const didStart = new Promise<void>((resolve) => { existsStarted = resolve })
    storage.exists = async (_path, signal) => {
      existsStarted()
      await new Promise<void>((resolve) => {
        signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
    }
    const setup = await worker({
      queue,
      storage,
      provider: provider({ preview: asStream(await raster(2, 1)) }),
      scheduleTimeout(callback) {
        expire = callback
        return () => undefined
      },
    })

    const pending = setup.worker.runNext()
    await didStart
    expire()
    await pending

    expect(queue.released).toEqual(['asset-1'])
    expect(queue.failures).toEqual([])
    expect(queue.ready).toEqual([])
  })

  it('does not hide a reauthorization failure behind source fallback', async () => {
    const events: string[] = []
    const setup = await worker({
      provider: {
        ...provider({ source: asStream(await raster(1, 1)), events }),
        async preview() {
          events.push('provider-preview')
          throw new PreviewPipelineError('BAIDU_REAUTH_REQUIRED')
        },
      },
    })

    await setup.worker.runNext()

    expect(events).toEqual(['provider-preview'])
    expect(setup.queue.failures).toEqual([
      { id: 'asset-1', error: 'BAIDU_REAUTH_REQUIRED' },
    ])
    expect(setup.queue.sourceFailureFlags).toEqual([false])
  })

  it('keeps the source active when an ordinary provider preview call revokes access', async () => {
    const setup = await worker({
      provider: {
        ...provider({}),
        async preview() {
          throw new BaiduProviderError('BAIDU_AUTH_INVALID', 'private revoked-token detail')
        },
        async source() {
          throw new BaiduProviderError('BAIDU_AUTH_INVALID', 'private revoked-token detail')
        },
      },
    })

    await setup.worker.runNext()

    expect(setup.queue.failures).toEqual([
      { id: 'asset-1', error: 'BAIDU_REAUTH_REQUIRED' },
    ])
    expect(setup.queue.sourceFailureFlags).toEqual([false])
    expect(setup.storage.removed).not.toContain(baseTask.previousPreviewPath)
  })

  it('uses the RAW adapter for a RAW source', async () => {
    const rawPreview = await raster(700, 700)
    const decodedPaths: string[] = []
    const queue = new MemoryQueue([{ ...baseTask, assetRole: 'raw', extension: '.dng' }])
    const setup = await worker({
      queue,
      provider: provider({ preview: null, source: asStream(Buffer.from('fake-raw')) }),
      rawDecoder: {
        async decode(path) {
          decodedPaths.push(path)
          return rawPreview
        },
      },
    })

    await setup.worker.runNext()

    expect(decodedPaths).toHaveLength(1)
    expect(basename(decodedPaths[0])).toMatch(/^source-.*\.dng$/)
    expect(setup.storage.uploaded.equals(rawPreview)).toBe(true)
  })

  it('does not enlarge a small provider thumbnail', async () => {
    const thumbnail = await raster(200, 100)
    const setup = await worker({ provider: provider({ preview: asStream(thumbnail) }) })

    await setup.worker.runNext()

    expect(await sharp(setup.storage.uploaded).metadata()).toMatchObject({
      width: 200,
      height: 100,
      format: 'jpeg',
    })
  })

  it('applies embedded orientation before calculating the 512px bound', async () => {
    const oriented = await sharp({
      create: {
        width: 1024,
        height: 640,
        channels: 3,
        background: { r: 100, g: 120, b: 140 },
      },
    }).jpeg().withMetadata({ orientation: 6 }).toBuffer()
    const setup = await worker({ provider: provider({ preview: asStream(oriented) }) })

    await setup.worker.runNext()

    expect(await sharp(setup.storage.uploaded).metadata()).toMatchObject({
      width: 320,
      height: 512,
      format: 'jpeg',
    })
  })

  it('verifies the private object before swapping the database path and deleting the old object', async () => {
    const thumbnail = await raster(600, 400)
    const queue = new MemoryQueue()
    const storage = new MemoryStorage()
    queue.markReady = async (task, path) => {
      storage.events.push('database-swap')
      queue.ready.push({ id: task.id, path })
      return true
    }
    const setup = await worker({ queue, storage, provider: provider({ preview: asStream(thumbnail) }) })

    await setup.worker.runNext()

    expect(storage.uploadedPath).toBe('alice/baidu/file-1/revision-1.jpg')
    expect(storage.events).toEqual([
      'upload',
      'verify',
      'upload',
      'verify',
      'database-swap',
      'remove',
      'remove',
    ])
    expect(storage.removed).toEqual([
      expect.stringContaining('/staging/claim-1.jpg'),
      baseTask.previousPreviewPath,
    ])
    expect(queue.ready).toEqual([{ id: 'asset-1', path: storage.uploadedPath }])
  })

  it('preserves the previous preview and records a stable redacted error when upload fails', async () => {
    const thumbnail = await raster(600, 400)
    const queue = new MemoryQueue()
    const storage = new MemoryStorage()
    storage.uploadError = new Error('bucket secret and alice internal path')
    const setup = await worker({ queue, storage, provider: provider({ preview: asStream(thumbnail) }) })

    await setup.worker.runNext()

    expect(queue.ready).toEqual([])
    expect(queue.failures).toEqual([{ id: 'asset-1', error: 'SOURCE_UNAVAILABLE' }])
    expect(queue.sourceFailureFlags).toEqual([false])
    expect(storage.removed).toEqual([expect.stringContaining('/staging/claim-1.jpg')])
    expect(storage.removed).not.toContain(baseTask.previousPreviewPath)
    expect(JSON.stringify(queue.failures)).not.toContain('bucket secret')
  })

  it('does not swap paths or delete the previous object when upload verification fails', async () => {
    const thumbnail = await raster(600, 400)
    const queue = new MemoryQueue()
    const storage = new MemoryStorage()
    storage.existsResult = false
    const setup = await worker({ queue, storage, provider: provider({ preview: asStream(thumbnail) }) })

    await setup.worker.runNext()

    expect(queue.ready).toEqual([])
    expect(queue.failures).toEqual([{ id: 'asset-1', error: 'SOURCE_UNAVAILABLE' }])
    expect(queue.sourceFailureFlags).toEqual([false])
    expect(storage.removed).toEqual([storage.uploadedPath])
    expect(storage.removed).not.toContain(baseTask.previousPreviewPath)
  })

  it('keeps committed objects safe when two connector workers race the same stale claim', async () => {
    const thumbnail = await raster(600, 400)
    const storage = new MemoryStorage()
    let completions = 0
    const queue = new MemoryQueue([baseTask, { ...baseTask, claimId: 'claim-2' }])
    queue.markReady = async (task, path) => {
      completions += 1
      if (completions === 1) {
        queue.ready.push({ id: task.id, path })
        return true
      }
      return false
    }
    const first = await worker({ queue, storage, provider: provider({ preview: asStream(thumbnail) }) })
    const second = await worker({ queue, storage, provider: provider({ preview: asStream(thumbnail) }) })

    await Promise.all([first.worker.runNext(), second.worker.runNext()])

    expect(queue.ready).toHaveLength(1)
    expect(storage.removed).not.toContain(previewPath(baseTask))
    expect(storage.removed.filter((path) => path.includes('/staging/'))).toHaveLength(2)
  })

  it('cannot commit or delete the current preview after the remote revision changes', async () => {
    const thumbnail = await raster(600, 400)
    const queue = new MemoryQueue()
    const storage = new MemoryStorage()
    queue.markReady = async () => false
    const setup = await worker({ queue, storage, provider: provider({ preview: asStream(thumbnail) }) })

    await setup.worker.runNext()

    expect(queue.ready).toEqual([])
    expect(storage.removed).not.toContain(previewPath(baseTask))
    expect(storage.removed).toEqual([expect.stringContaining('/staging/claim-1.jpg')])
  })

  it('does not publish the canonical object after the logical photo is trashed', async () => {
    const thumbnail = await raster(600, 400)
    const queue = new MemoryQueue()
    queue.publishable = false
    const storage = new MemoryStorage()
    const setup = await worker({ queue, storage, provider: provider({ preview: asStream(thumbnail) }) })

    await setup.worker.runNext()

    expect(storage.uploadOverwrite).toEqual([false])
    expect(storage.uploadedPath).toContain('/staging/claim-1.jpg')
    expect(queue.ready).toEqual([])
    expect(storage.removed).toEqual([expect.stringContaining('/staging/claim-1.jpg')])
  })

  it('bounds staging cleanup with a separate signal and never removes the winner', async () => {
    const queue = new MemoryQueue([{ ...baseTask, previousPreviewPath: '' }])
    const storage = new MemoryStorage()
    let expireCleanup: () => void = () => undefined
    let removalStarted: () => void = () => undefined
    const didStart = new Promise<void>((resolve) => { removalStarted = resolve })
    storage.remove = async (path, signal) => {
      storage.removed.push(path)
      storage.removeSignals.push(signal)
      removalStarted()
      await new Promise<void>((resolve) => {
        signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
    }
    const setup = await worker({
      queue,
      storage,
      provider: provider({ preview: asStream(await raster(2, 1)) }),
      cleanupTimeoutMs: 5_000,
      scheduleCleanupTimeout(callback, delayMs) {
        expect(delayMs).toBe(5_000)
        expireCleanup = callback
        return () => undefined
      },
    })

    const pending = setup.worker.runNext()
    await didStart
    expireCleanup()
    await expect(pending).resolves.toBe(true)

    expect(storage.removeSignals).toHaveLength(1)
    expect(storage.removeSignals[0]?.aborted).toBe(true)
    expect(storage.removed).toEqual([expect.stringContaining('/staging/claim-1.jpg')])
    expect(storage.removed).not.toContain(previewPath(baseTask))
    expect(queue.ready).toEqual([{ id: 'asset-1', path: previewPath(baseTask) }])
  })

  it('coalesces concurrent polls so only one pending asset is processed at a time', async () => {
    const thumbnail = await raster(600, 400)
    const queue = new MemoryQueue()
    let release: () => void = () => undefined
    queue.beforeNext = () => new Promise<void>((resolve) => { release = resolve })
    const setup = await worker({ queue, provider: provider({ preview: asStream(thumbnail) }) })

    const first = setup.worker.runNext()
    const second = setup.worker.runNext()
    release()

    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    expect(queue.nextCalls).toBe(1)
    expect(queue.ready).toHaveLength(1)
  })

  it('propagates shutdown abort into decoder work and releases the lease', async () => {
    const queue = new MemoryQueue([{ ...baseTask, assetRole: 'raw', extension: '.dng' }])
    const abortController = new AbortController()
    let decoderStarted: () => void = () => undefined
    const didStart = new Promise<void>((resolve) => { decoderStarted = resolve })
    const setup = await worker({
      queue,
      provider: provider({ preview: null, source: asStream(Buffer.from('fake-raw')) }),
      rawDecoder: {
        async decode(_path, signal) {
          decoderStarted()
          await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), {
            once: true,
          }))
          throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
        },
      },
    })

    const pending = setup.worker.runNext(abortController.signal)
    await didStart
    abortController.abort()
    await pending

    expect(queue.released).toEqual(['asset-1'])
    expect(queue.failures).toEqual([])
    expect(await readdir(setup.rootDirectory)).toEqual([])
  })
})

describe('PostgresPreviewRepository', () => {
  it('polls one active pending asset with JPEG before TIFF before RAW priority', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = []
    const repository = new PostgresPreviewRepository({
      async query<Row>(text: string, values: readonly unknown[]) {
        calls.push({ text, values })
        return { rows: [] as Row[] }
      },
    })

    await expect(repository.nextPending()).resolves.toBeNull()

    expect(calls).toHaveLength(1)
    expect(calls[0].text).toContain("when 'preview' then 1")
    expect(calls[0].text).toContain("when 'master' then 2")
    expect(calls[0].text).toContain("when 'raw' then 3")
    expect(calls[0].text).toContain('for update of asset skip locked')
    expect(calls[0].text).toContain('preview_claim_id')
    expect(calls[0].text).toContain('update public.photo_assets')
    expect(calls[0].text).toContain('asset.photo_id = candidate.photo_id')
    expect(calls[0].text).toContain('set preview_claim_id = $1::uuid')
    expect(calls[0].text).toContain('limit 1')
    expect(calls[0].text).toContain("better.preview_status = 'ready'")
    expect(calls[0].text).toContain('better.photo_id = asset.photo_id')
    expect(calls[0].text).toContain("when 'preview' then 1")
    expect(calls[0].text).toContain("< case asset.asset_role")
    expect(calls[0].values).toHaveLength(2)
    expect(calls[0].values[0]).toEqual(expect.any(String))
    expect(calls[0].values[1]).toBe(360_000)
  })

  it('completes only the exact active source revision held by the lease', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = []
    const repository = new PostgresPreviewRepository({
      async query<Row>(text: string, values: readonly unknown[]) {
        calls.push({ text, values })
        return { rows: [] as Row[] }
      },
    })

    await expect(repository.markReady(baseTask, previewPath(baseTask))).resolves.toBe(false)

    expect(calls[0].text).toContain("asset.source_status = 'active'")
    expect(calls[0].text).toContain('asset.connection_id = $4')
    expect(calls[0].text).toContain('asset.remote_revision = $5')
    expect(calls[0].text).toContain('asset.preview_claim_id = $6')
    expect(calls[0].text).toContain('for update of asset')
    expect(calls[0].text).toContain('asset.preview_claim_id = $6::uuid')
    expect(calls[0].text).toContain("asset.preview_status = 'pending'")
    expect(calls[0].text).toContain("better.preview_status = 'ready'")
    expect(calls[0].text).toContain('better.photo_id = asset.photo_id')
    expect(calls[0].text).toContain("< case asset.asset_role")
    expect(calls[0].values).toEqual([
      baseTask.id,
      baseTask.ownerId,
      baseTask.photoId,
      baseTask.connectionId,
      baseTask.remoteRevision,
      baseTask.claimId,
      previewPath(baseTask),
    ])
  })

  it('checks the exact unexpired claim immediately before canonical publication', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = []
    const repository = new PostgresPreviewRepository({
      async query<Row>(text: string, values: readonly unknown[]) {
        calls.push({ text, values })
        return { rows: [{ id: baseTask.id }] as Row[] }
      },
    })

    await expect(repository.canPublish(baseTask)).resolves.toBe(true)

    expect(calls[0].text).toContain('preview_claim_expires_at > now()')
    expect(calls[0].text).toContain('preview_claim_id = $6::uuid')
    expect(calls[0].text).toContain("preview_status = 'pending'")
    expect(calls[0].text).toContain('join public.photos photo')
    expect(calls[0].text).toContain('photo.deleted_at is null')
    expect(calls[0].text).toContain("better.preview_status = 'ready'")
    expect(calls[0].text).toContain("< case asset.asset_role")
    expect(calls[0].values).toEqual([
      baseTask.id,
      baseTask.ownerId,
      baseTask.photoId,
      baseTask.connectionId,
      baseTask.remoteRevision,
      baseTask.claimId,
    ])
  })

  it('marks an exhausted active source unreadable without changing missing or deleted assets', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = []
    const repository = new PostgresPreviewRepository({
      async query<Row>(text: string, values: readonly unknown[]) {
        calls.push({ text, values })
        return { rows: [] as Row[] }
      },
    })

    await repository.markFailed(baseTask, 'SOURCE_UNAVAILABLE', true)

    expect(calls[0].text).toContain("then 'unreadable'")
    expect(calls[0].text).toContain("$8 and source_status = 'active'")
    expect(calls[0].text).toContain('photo.deleted_at is null')
    expect(calls[0].text).toContain("preview_status = 'failed'")
    expect(calls[0].values[6]).toBe('SOURCE_UNAVAILABLE')
    expect(calls[0].values[7]).toBe(true)
  })

  it('scopes failed-preview retries to the authenticated owner and owned photo', async () => {
    const calls: Array<{ text: string; values: readonly unknown[] }> = []
    const repository = new PostgresPreviewRepository({
      async query<Row>(text: string, values: readonly unknown[]) {
        calls.push({ text, values })
        return { rows: [{ id: 'asset-1' }] as Row[] }
      },
    })

    await expect(repository.retryFailed('alice', 'photo-1')).resolves.toBe(1)

    expect(calls[0].values).toEqual(['alice', 'photo-1'])
    expect(calls[0].text).toContain('asset.user_id = $1')
    expect(calls[0].text).toContain('photo.user_id = $1')
    expect(calls[0].text).toContain("asset.preview_status = 'failed'")
    expect(calls[0].text).toContain("when source_status = 'unreadable' then 'active'")
  })
})

describe('previewPath', () => {
  it('keeps untrusted provider identifiers inside the user private prefix', () => {
    expect(previewPath({
      ...baseTask,
      providerFileId: '../bob/private',
      remoteRevision: 'revision/../../escape',
    })).toBe('alice/baidu/%2E%2E%2Fbob%2Fprivate/revision%2F%2E%2E%2F%2E%2E%2Fescape.jpg')
  })
})

describe('RawDecoder', () => {
  it('uses execFile arguments, a generated output, and the shared processing signal', async () => {
    const root = await testRoot()
    const sourcePath = join(root, 'source; echo exposed.dng')
    const convertedFixture = join(root, 'converted.tif')
    await writeFile(sourcePath, 'fake raw')
    await writeFile(convertedFixture, await raster(900, 600, 'tiff'))
    const calls: Parameters<RawExecutor>[] = []
    const executor: RawExecutor = async (...args) => {
      calls.push(args)
      const outputPath = args[1][2]
      await copyFile(convertedFixture, outputPath)
    }
    const decoder = new RawDecoder({
      rasterDecoder: new RasterDecoder(),
      binary: 'dcraw_emu',
      executor,
    })

    const abortController = new AbortController()
    const output = await decoder.decode(sourcePath, abortController.signal)

    expect(await sharp(output).metadata()).toMatchObject({ width: 512, height: 341, format: 'jpeg' })
    expect(calls).toHaveLength(1)
    expect(calls[0][0]).toBe('dcraw_emu')
    expect(calls[0][1]).toEqual(['-T', '-O', expect.any(String), sourcePath])
    expect(dirname(calls[0][1][2])).toBe(root)
    expect(calls[0][2]).toMatchObject({ shell: false, signal: abortController.signal })
    expect(calls[0][2]).not.toHaveProperty('timeout')
    expect(await readFile(sourcePath, 'utf8')).toBe('fake raw')
  })
})
