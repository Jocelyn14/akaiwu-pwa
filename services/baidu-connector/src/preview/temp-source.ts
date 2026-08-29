import { mkdir, mkdtemp, open, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const MAX_SOURCE_BYTES = 1_073_741_824
export const CONVERSION_TIMEOUT_MS = 300_000
export const PREVIEW_LEASE_MS = 360_000
export const STALE_TASK_DIRECTORY_MS = PREVIEW_LEASE_MS + 120_000

export type PreviewErrorCode =
  | 'BAIDU_REAUTH_REQUIRED'
  | 'CONVERSION_LIMIT_EXCEEDED'
  | 'PREVIEW_UNSUPPORTED'
  | 'SOURCE_UNAVAILABLE'

const errorMessages: Record<PreviewErrorCode, string> = {
  BAIDU_REAUTH_REQUIRED: 'Baidu authorization required',
  CONVERSION_LIMIT_EXCEEDED: 'Preview source exceeds conversion limit',
  PREVIEW_UNSUPPORTED: 'Preview format unsupported',
  SOURCE_UNAVAILABLE: 'Preview source unavailable',
}

export class PreviewPipelineError extends Error {
  constructor(readonly code: PreviewErrorCode) {
    super(errorMessages[code])
    this.name = 'PreviewPipelineError'
  }
}

interface TempSourceOptions {
  rootDirectory?: string
  maxBytes?: number
  timeoutMs?: number
}

interface WithFileOptions {
  signal?: AbortSignal
}

interface ScavengeOptions {
  now?: Date
  staleAfterMs?: number
}

function safeExtension(extension: string): string {
  return /^\.[a-z0-9]{1,10}$/i.test(extension) ? extension.toLowerCase() : '.bin'
}

export class TempSource {
  private readonly rootDirectory: string
  private readonly maxBytes: number
  private readonly timeoutMs: number
  private readonly activeTaskDirectories = new Set<string>()

  constructor(options: TempSourceOptions = {}) {
    this.rootDirectory = options.rootDirectory ?? join(tmpdir(), 'frame-index-baidu-connector')
    this.maxBytes = options.maxBytes ?? MAX_SOURCE_BYTES
    this.timeoutMs = options.timeoutMs ?? CONVERSION_TIMEOUT_MS
  }

  async scavengeStaleTaskDirectories(options: ScavengeOptions = {}): Promise<void> {
    await mkdir(this.rootDirectory, { recursive: true })
    const staleAfterMs = Math.max(
      options.staleAfterMs ?? STALE_TASK_DIRECTORY_MS,
      STALE_TASK_DIRECTORY_MS,
    )
    const cutoff = (options.now ?? new Date()).getTime() - staleAfterMs
    const entries = await readdir(this.rootDirectory, { withFileTypes: true })
    await Promise.all(entries.map(async (entry) => {
      if (!entry.isDirectory() || !entry.name.startsWith('preview-')) return
      const taskDirectory = join(this.rootDirectory, entry.name)
      if (this.activeTaskDirectories.has(taskDirectory)) return
      try {
        if ((await stat(taskDirectory)).mtimeMs <= cutoff) {
          await rm(taskDirectory, { recursive: true, force: true })
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }))
  }

  async withFile<T>(
    stream: ReadableStream<Uint8Array>,
    extension: string,
    work: (path: string) => Promise<T>,
    options: WithFileOptions = {},
  ): Promise<T> {
    await mkdir(this.rootDirectory, { recursive: true })
    const taskDirectory = await mkdtemp(join(this.rootDirectory, 'preview-'))
    this.activeTaskDirectories.add(taskDirectory)
    const path = join(taskDirectory, `source-${randomUUID()}${safeExtension(extension)}`)
    const timeoutController = new AbortController()
    const timer = options.signal
      ? undefined
      : setTimeout(() => timeoutController.abort(), this.timeoutMs)
    const abort = () => timeoutController.abort()
    options.signal?.addEventListener('abort', abort, { once: true })
    if (options.signal?.aborted) abort()

    try {
      await this.writeBounded(stream, path, timeoutController.signal)
      if (timeoutController.signal.aborted) throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
      return await work(path)
    } catch (error) {
      if (error instanceof PreviewPipelineError) throw error
      throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
    } finally {
      if (timer) clearTimeout(timer)
      options.signal?.removeEventListener('abort', abort)
      this.activeTaskDirectories.delete(taskDirectory)
      await rm(taskDirectory, { recursive: true, force: true })
    }
  }

  private async writeBounded(
    stream: ReadableStream<Uint8Array>,
    path: string,
    signal: AbortSignal,
  ): Promise<void> {
    const reader = stream.getReader()
    const handle = await open(path, 'wx')
    let size = 0
    let rejectAbort: ((error: PreviewPipelineError) => void) | undefined
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject
    })
    const onAbort = () => rejectAbort?.(new PreviewPipelineError('SOURCE_UNAVAILABLE'))
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()

    try {
      while (true) {
        const result = await Promise.race([reader.read(), aborted])
        if (result.done) break
        size += result.value.byteLength
        if (size > this.maxBytes) {
          throw new PreviewPipelineError('CONVERSION_LIMIT_EXCEEDED')
        }
        await handle.write(result.value)
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
      await reader.cancel().catch(() => undefined)
      await handle.close()
    }
  }
}
