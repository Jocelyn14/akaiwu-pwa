import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { BaiduProvider } from './baidu/provider.js'
import {
  PreviewWorker,
  type PreviewQueue,
  type PreviewTask,
} from './preview/preview-worker.js'
import { RasterDecoder } from './preview/raster-decoder.js'
import { TempSource } from './preview/temp-source.js'
import type { PreviewStorage } from './storage/preview-storage.js'
import {
  AbandonedDraftPoller,
  PreviewPoller,
  startConnectorServer,
  type ConnectorServer,
  type SignalTarget,
} from './server-lifecycle.js'

class FakeServer implements ConnectorServer {
  private onClose: (() => Promise<void>) | undefined
  readonly listen = vi.fn(async () => undefined)
  readonly close = vi.fn(async () => {
    await this.onClose?.()
  })

  addHook(_name: 'onClose', hook: () => Promise<void>): void {
    this.onClose = hook
  }
}

class FakeSignals implements SignalTarget {
  readonly listeners = new Map<NodeJS.Signals, () => void>()

  once(signal: NodeJS.Signals, listener: () => void): this {
    this.listeners.set(signal, listener)
    return this
  }

  off(signal: NodeJS.Signals, listener: () => void): this {
    if (this.listeners.get(signal) === listener) this.listeners.delete(signal)
    return this
  }
}

describe('PreviewPoller', () => {
  it('aborts a blocked download and waits for its task directory cleanup during shutdown', async () => {
    const rootDirectory = await mkdtemp(join(tmpdir(), 'frame-index-lifecycle-test-'))
    let receivedSignal: AbortSignal | undefined
    let started: () => void = () => undefined
    const didStart = new Promise<void>((resolve) => { started = resolve })
    let cancelled = false
    const sources = new TempSource({ rootDirectory, maxBytes: 32, timeoutMs: 1_000 })
    const poller = new PreviewPoller({
      async runNext(signal) {
        receivedSignal = signal
        const blocked = new ReadableStream<Uint8Array>({
          pull() {
            started()
            return new Promise(() => undefined)
          },
          cancel() {
            cancelled = true
          },
        })
        await sources.withFile(blocked, '.tif', async () => undefined, { signal })
        return true
      },
    })

    try {
      poller.start()
      await didStart
      await poller.stop()

      expect(receivedSignal?.aborted).toBe(true)
      expect(cancelled).toBe(true)
      expect(await readdir(rootDirectory)).toEqual([])
    } finally {
      await rm(rootDirectory, { recursive: true, force: true })
    }
  })

  it('finishes shutdown after bounded staging cleanup aborts a blocked removal', async () => {
    const task: PreviewTask = {
      id: 'asset-1',
      ownerId: 'alice',
      photoId: 'photo-1',
      connectionId: 'connection-1',
      providerFileId: 'file-1',
      remoteRevision: 'revision-1',
      extension: '.jpg',
      assetRole: 'preview',
      previousPreviewPath: '',
      claimId: 'claim-1',
    }
    const queue: PreviewQueue = {
      async nextPending() { return task },
      async canPublish() { return true },
      async markReady() { return true },
      async markFailed() { return undefined },
      async release() { return undefined },
    }
    let removalStarted: () => void = () => undefined
    const didStart = new Promise<void>((resolve) => { removalStarted = resolve })
    const storage: PreviewStorage = {
      async upload() { return undefined },
      async exists() { return true },
      async remove(_path, signal) {
        removalStarted()
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => resolve(), { once: true })
        })
      },
    }
    const provider: BaiduProvider = {
      authorizationUrl: () => '',
      async exchangeCode() { throw new Error('unused') },
      async refreshToken() { throw new Error('unused') },
      async account() { throw new Error('unused') },
      async folders() { throw new Error('unused') },
      async files() { throw new Error('unused') },
      async preview() {
        return new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(Buffer.from('thumbnail'))
            controller.close()
          },
        })
      },
      async source() { throw new Error('unused') },
    }
    let expireCleanup: () => void = () => undefined
    const worker = new PreviewWorker({
      queue,
      storage,
      provider,
      access: {
        async runProviderCall(_userId, operation) {
          return operation({ connectionId: 'connection-1', accessToken: 'server-only-token' })
        },
      },
      tempSources: {
        async withFile() { return Buffer.from('jpeg') },
      } as unknown as TempSource,
      rasterDecoder: new RasterDecoder(),
      rawDecoder: { async decode() { return Buffer.from('unused') } },
      scheduleCleanupTimeout(callback, delayMs) {
        expect(delayMs).toBe(5_000)
        expireCleanup = callback
        return () => undefined
      },
    })
    const poller = new PreviewPoller(worker)

    poller.start()
    await didStart
    let stopped = false
    const stopping = poller.stop().then(() => { stopped = true })
    await Promise.resolve()
    expect(stopped).toBe(false)
    expireCleanup()
    await stopping

    expect(stopped).toBe(true)
  })
})

describe('startConnectorServer', () => {
  it('runs bounded draft cleanup and stops its timer during server shutdown', async () => {
    vi.useFakeTimers()
    const cleanupAbandonedDrafts = vi.fn(async () => 0)
    const maintenance = new AbandonedDraftPoller(
      { cleanupAbandonedDrafts },
      { now: () => new Date('2026-08-27T02:00:00.000Z') },
      { intervalMs: 60_000, batchSize: 25 },
    )
    const app = new FakeServer()
    const signals = new FakeSignals()

    try {
      await startConnectorServer({
        app,
        poller: { start: vi.fn(), stop: vi.fn(async () => undefined) },
        maintenance,
        scavenge: async () => undefined,
        closeDatabase: vi.fn(async () => undefined),
        signals,
        listenOptions: { host: '127.0.0.1', port: 8787 },
      })
      await vi.waitFor(() => expect(cleanupAbandonedDrafts).toHaveBeenCalledWith(
        '2026-08-20T02:00:00.000Z',
        25,
      ))

      signals.listeners.get('SIGTERM')?.()
      await vi.runAllTimersAsync()

      expect(cleanupAbandonedDrafts).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not listen or start polling after SIGTERM arrives during scavenging', async () => {
    const app = new FakeServer()
    const signals = new FakeSignals()
    const poller = { start: vi.fn(), stop: vi.fn(async () => undefined) }
    let finishScavenge: () => void = () => undefined
    const scavenge = vi.fn(() => new Promise<void>((resolve) => { finishScavenge = resolve }))
    const closeDatabase = vi.fn(async () => undefined)

    const starting = startConnectorServer({
      app, poller, scavenge, closeDatabase, signals,
      listenOptions: { host: '127.0.0.1', port: 8787 },
    })
    signals.listeners.get('SIGTERM')?.()
    finishScavenge()
    await starting

    expect(app.listen).not.toHaveBeenCalled()
    expect(poller.start).not.toHaveBeenCalled()
    expect(poller.stop).toHaveBeenCalledOnce()
    expect(closeDatabase).toHaveBeenCalledOnce()
  })

  it('does not start polling after SIGINT arrives while listen is pending', async () => {
    const app = new FakeServer()
    let finishListen: () => void = () => undefined
    app.listen.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
      finishListen = () => resolve(undefined)
    }))
    const signals = new FakeSignals()
    const poller = { start: vi.fn(), stop: vi.fn(async () => undefined) }
    const closeDatabase = vi.fn(async () => undefined)

    const starting = startConnectorServer({
      app, poller, scavenge: async () => undefined, closeDatabase, signals,
      listenOptions: { host: '127.0.0.1', port: 8787 },
    })
    await vi.waitFor(() => expect(app.listen).toHaveBeenCalledOnce())
    signals.listeners.get('SIGINT')?.()
    finishListen()
    await starting

    expect(poller.start).not.toHaveBeenCalled()
    expect(poller.stop).toHaveBeenCalledOnce()
    expect(closeDatabase).toHaveBeenCalledOnce()
  })

  it('cleans startup resources and signal handlers when listen fails', async () => {
    const app = new FakeServer()
    app.listen.mockRejectedValueOnce(new Error('address already in use'))
    const signals = new FakeSignals()
    const poller = { start: vi.fn(), stop: vi.fn(async () => undefined) }
    const scavenge = vi.fn(async () => undefined)
    const closeDatabase = vi.fn(async () => undefined)

    await expect(startConnectorServer({
      app,
      poller,
      scavenge,
      closeDatabase,
      signals,
      listenOptions: { host: '127.0.0.1', port: 8787 },
    })).rejects.toThrow('address already in use')

    expect(scavenge).toHaveBeenCalledOnce()
    expect(poller.start).not.toHaveBeenCalled()
    expect(poller.stop).toHaveBeenCalledOnce()
    expect(closeDatabase).toHaveBeenCalledOnce()
    expect(app.close).toHaveBeenCalledOnce()
    expect(signals.listeners.size).toBe(0)
  })

  it('closes the server and preview work on SIGTERM', async () => {
    const app = new FakeServer()
    const signals = new FakeSignals()
    const poller = { start: vi.fn(), stop: vi.fn(async () => undefined) }
    const closeDatabase = vi.fn(async () => undefined)

    await startConnectorServer({
      app,
      poller,
      scavenge: async () => undefined,
      closeDatabase,
      signals,
      listenOptions: { host: '127.0.0.1', port: 8787 },
    })
    signals.listeners.get('SIGTERM')?.()
    await vi.waitFor(() => expect(app.close).toHaveBeenCalledOnce())
    await vi.waitFor(() => expect(closeDatabase).toHaveBeenCalledOnce())

    expect(poller.start).toHaveBeenCalledOnce()
    expect(poller.stop).toHaveBeenCalledOnce()
    expect(signals.listeners.size).toBe(0)
  })
})
