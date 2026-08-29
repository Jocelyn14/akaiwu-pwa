import { mkdir, mkdtemp, readFile, readdir, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CONVERSION_TIMEOUT_MS,
  MAX_SOURCE_BYTES,
  PREVIEW_LEASE_MS,
  STALE_TASK_DIRECTORY_MS,
  TempSource,
} from './temp-source.js'

const roots: string[] = []

async function testRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'frame-index-temp-source-test-'))
  roots.push(root)
  return root
}

function stream(...chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(Buffer.from(chunk))
      controller.close()
    },
  })
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('TempSource', () => {
  it('uses the bounded production defaults', () => {
    expect(MAX_SOURCE_BYTES).toBe(1_073_741_824)
    expect(CONVERSION_TIMEOUT_MS).toBe(300_000)
    expect(PREVIEW_LEASE_MS).toBeGreaterThan(CONVERSION_TIMEOUT_MS)
    expect(STALE_TASK_DIRECTORY_MS).toBeGreaterThan(PREVIEW_LEASE_MS)
  })

  it('writes inside its owned directory and removes the task directory after success', async () => {
    const rootDirectory = await testRoot()
    const sources = new TempSource({ rootDirectory, maxBytes: 32, timeoutMs: 1_000 })

    const contents = await sources.withFile(stream('film-', 'scan'), '.tif', async (path) => {
      expect(resolve(path).startsWith(`${resolve(rootDirectory)}\\`)).toBe(true)
      return readFile(path, 'utf8')
    })

    expect(contents).toBe('film-scan')
    expect(await readdir(rootDirectory)).toEqual([])
  })

  it('rejects a source above the configured byte limit without retaining partial data', async () => {
    const rootDirectory = await testRoot()
    const sources = new TempSource({ rootDirectory, maxBytes: 5, timeoutMs: 1_000 })

    await expect(sources.withFile(stream('123', '456'), '.jpg', async () => undefined))
      .rejects.toMatchObject({ code: 'CONVERSION_LIMIT_EXCEEDED' })
    expect(await readdir(rootDirectory)).toEqual([])
  })

  it('cleans up when conversion fails without exposing the internal error', async () => {
    const rootDirectory = await testRoot()
    const sources = new TempSource({ rootDirectory, maxBytes: 32, timeoutMs: 1_000 })

    await expect(sources.withFile(stream('scan'), '.tif', async () => {
      throw new Error('private source path C:\\secret\\001.tif')
    })).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE', message: 'Preview source unavailable' })
    expect(await readdir(rootDirectory)).toEqual([])
  })

  it('cancels a blocked stream and cleans up when the caller aborts', async () => {
    const rootDirectory = await testRoot()
    const sources = new TempSource({ rootDirectory, maxBytes: 32, timeoutMs: 1_000 })
    const abortController = new AbortController()
    let cancelled = false
    const blocked = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => undefined)
      },
      cancel() {
        cancelled = true
      },
    })

    const pending = sources.withFile(blocked, '.raw', async () => undefined, {
      signal: abortController.signal,
    })
    abortController.abort()

    await expect(pending).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' })
    expect(cancelled).toBe(true)
    expect(await readdir(rootDirectory)).toEqual([])
  })

  it('times out a blocked stream and cleans up', async () => {
    const rootDirectory = await testRoot()
    const sources = new TempSource({ rootDirectory, maxBytes: 32, timeoutMs: 10 })
    const blocked = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => undefined)
      },
    })

    await expect(sources.withFile(blocked, '.raw', async () => undefined))
      .rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' })
    expect(await readdir(rootDirectory)).toEqual([])
  })

  it('scavenges only stale connector-owned preview task directories', async () => {
    const rootDirectory = await testRoot()
    const stale = join(rootDirectory, 'preview-stale')
    const fresh = join(rootDirectory, 'preview-fresh')
    const unrelated = join(rootDirectory, 'other-service-data')
    await Promise.all([mkdir(stale), mkdir(fresh), mkdir(unrelated)])
    const now = new Date('2026-08-26T12:00:00.000Z')
    const staleAt = new Date(now.getTime() - STALE_TASK_DIRECTORY_MS - 1)
    await utimes(stale, staleAt, staleAt)
    const sources = new TempSource({ rootDirectory, maxBytes: 32, timeoutMs: 100 })

    await sources.scavengeStaleTaskDirectories({ now })

    expect((await readdir(rootDirectory)).sort()).toEqual([
      'other-service-data',
      'preview-fresh',
    ])
  })

  it('does not allow a caller to lower scavenging below the lease safety threshold', async () => {
    const rootDirectory = await testRoot()
    const recentlyLeased = join(rootDirectory, 'preview-recently-leased')
    await mkdir(recentlyLeased)
    const now = new Date('2026-08-26T12:00:00.000Z')
    const modifiedAt = new Date(now.getTime() - PREVIEW_LEASE_MS - 1)
    await utimes(recentlyLeased, modifiedAt, modifiedAt)
    const sources = new TempSource({ rootDirectory, maxBytes: 32, timeoutMs: 100 })

    await sources.scavengeStaleTaskDirectories({ now, staleAfterMs: 1 })

    expect(await readdir(rootDirectory)).toEqual(['preview-recently-leased'])
  })

  it('never scavenges an active task directory even when its timestamp appears stale', async () => {
    const rootDirectory = await testRoot()
    const sources = new TempSource({ rootDirectory, maxBytes: 32, timeoutMs: 1_000 })
    let taskPath = ''
    let finishWork: () => void = () => undefined
    const workFinished = new Promise<void>((resolve) => { finishWork = resolve })
    let workStarted: () => void = () => undefined
    const didStart = new Promise<void>((resolve) => { workStarted = resolve })

    const pending = sources.withFile(stream('scan'), '.jpg', async (path) => {
      taskPath = path
      workStarted()
      await workFinished
    })
    await didStart
    const old = new Date('2026-08-26T10:00:00.000Z')
    await utimes(join(taskPath, '..'), old, old)

    await sources.scavengeStaleTaskDirectories({
      now: new Date('2026-08-26T12:00:00.000Z'),
      staleAfterMs: 500,
    })

    expect(await readdir(rootDirectory)).toHaveLength(1)
    finishWork()
    await pending
    expect(await readdir(rootDirectory)).toEqual([])
  })
})
