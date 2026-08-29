import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { RasterDecoder } from './raster-decoder.js'
import { PreviewPipelineError } from './temp-source.js'

export interface RawExecutorOptions {
  shell: false
  windowsHide: true
  signal?: AbortSignal
}

export type RawExecutor = (
  file: string,
  args: readonly string[],
  options: RawExecutorOptions,
) => Promise<void>

const executeFile = promisify(execFile)
const defaultExecutor: RawExecutor = async (file, args, options) => {
  await executeFile(file, [...args], options)
}

interface RawDecoderOptions {
  rasterDecoder: RasterDecoder
  binary?: string
  executor?: RawExecutor
}

export class RawDecoder {
  private readonly rasterDecoder: RasterDecoder
  private readonly binary: string
  private readonly executor: RawExecutor

  constructor(options: RawDecoderOptions) {
    this.rasterDecoder = options.rasterDecoder
    this.binary = options.binary ?? (process.env.RAW_DECODER_BIN?.trim() || 'dcraw_emu')
    this.executor = options.executor ?? defaultExecutor
  }

  async decode(sourcePath: string, signal?: AbortSignal): Promise<Buffer> {
    const outputPath = join(dirname(sourcePath), `raw-${randomUUID()}.tif`)
    try {
      await this.executor(
        this.binary,
        ['-T', '-O', outputPath, sourcePath],
        { shell: false, windowsHide: true, signal },
      )
      return await this.rasterDecoder.decode(outputPath, signal)
    } catch {
      throw new PreviewPipelineError('PREVIEW_UNSUPPORTED')
    } finally {
      await rm(outputPath, { force: true })
    }
  }
}
