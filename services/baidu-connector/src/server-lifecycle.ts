export interface PreviewRunner {
  runNext(signal?: AbortSignal): Promise<boolean>
}

export interface AbandonedDraftCleanup {
  cleanupAbandonedDrafts(cutoff: string, limit: number): Promise<number>
}

interface AbandonedDraftPollerOptions {
  intervalMs?: number
  batchSize?: number
}

const DRAFT_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000
const DRAFT_CLEANUP_INTERVAL_MS = 60 * 60 * 1_000
const DRAFT_CLEANUP_BATCH_SIZE = 100

export class AbandonedDraftPoller {
  private active = false
  private current: Promise<void> | null = null
  private timer: NodeJS.Timeout | null = null

  constructor(
    private readonly repository: AbandonedDraftCleanup,
    private readonly clock: { now(): Date },
    private readonly options: AbandonedDraftPollerOptions = {},
  ) {}

  start(): void {
    if (this.active) return
    this.active = true
    this.beginPoll()
  }

  async stop(): Promise<void> {
    this.active = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    await this.current?.catch(() => undefined)
  }

  private beginPoll(): void {
    const current = this.poll()
    const tracked = current.finally(() => {
      if (this.current === tracked) this.current = null
    })
    this.current = tracked
  }

  private async poll(): Promise<void> {
    const cutoff = new Date(this.clock.now().getTime() - DRAFT_RETENTION_MS).toISOString()
    try {
      await this.repository.cleanupAbandonedDrafts(
        cutoff,
        this.options.batchSize ?? DRAFT_CLEANUP_BATCH_SIZE,
      )
    } catch {
      // Cleanup is idempotent; a later bounded pass retries transient failures.
    }
    if (!this.active) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.beginPoll()
    }, this.options.intervalMs ?? DRAFT_CLEANUP_INTERVAL_MS)
  }
}

export class PreviewPoller {
  private controller: AbortController | null = null
  private current: Promise<void> | null = null
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly worker: PreviewRunner) {}

  start(): void {
    if (this.controller) return
    this.controller = new AbortController()
    this.beginPoll(this.controller)
  }

  async stop(): Promise<void> {
    const controller = this.controller
    this.controller = null
    controller?.abort()
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    await this.current?.catch(() => undefined)
  }

  private beginPoll(controller: AbortController): void {
    const current = this.poll(controller)
    const tracked = current.finally(() => {
      if (this.current === tracked) this.current = null
    })
    this.current = tracked
  }

  private async poll(controller: AbortController): Promise<void> {
    let processed = false
    try {
      processed = await this.worker.runNext(controller.signal)
    } catch {
      // The durable database lease makes a later poll safe after transient failures.
    }
    if (this.controller !== controller || controller.signal.aborted) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.beginPoll(controller)
    }, processed ? 0 : 1_000)
  }
}

export interface ConnectorServer {
  addHook(name: 'onClose', hook: () => Promise<void>): void
  listen(options: { host: string; port: number }): Promise<unknown>
  close(): Promise<void>
}

export interface SignalTarget {
  once(signal: NodeJS.Signals, listener: () => void): this
  off(signal: NodeJS.Signals, listener: () => void): this
}

interface ServerStartupDependencies {
  app: ConnectorServer
  poller: Pick<PreviewPoller, 'start' | 'stop'>
  maintenance?: Pick<AbandonedDraftPoller, 'start' | 'stop'>
  scavenge(): Promise<void>
  closeDatabase(): Promise<void>
  signals?: SignalTarget
  listenOptions: { host: string; port: number }
}

export async function startConnectorServer(
  dependencies: ServerStartupDependencies,
): Promise<void> {
  const signals = dependencies.signals ?? process
  let cleanupPromise: Promise<void> | null = null
  let stopping = false
  const cleanup = (): Promise<void> => {
    if (cleanupPromise) return cleanupPromise
    stopping = true
    cleanupPromise = (async () => {
      signals.off('SIGTERM', onSignal)
      signals.off('SIGINT', onSignal)
      await Promise.all([
        dependencies.poller.stop(),
        dependencies.maintenance?.stop(),
      ])
      await dependencies.closeDatabase()
    })()
    return cleanupPromise
  }
  const onSignal = (): void => {
    stopping = true
    void dependencies.app.close().catch(() => cleanup())
  }

  dependencies.app.addHook('onClose', cleanup)
  signals.once('SIGTERM', onSignal)
  signals.once('SIGINT', onSignal)

  try {
    await dependencies.scavenge()
    if (stopping) return
    await dependencies.app.listen(dependencies.listenOptions)
    if (stopping) return
    dependencies.maintenance?.start()
    dependencies.poller.start()
  } catch (error) {
    await dependencies.app.close().catch(() => undefined)
    await cleanup()
    throw error
  }
}
