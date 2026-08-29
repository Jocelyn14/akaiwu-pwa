import sharp from 'sharp'
import {
  PreviewPipelineError,
} from './temp-source.js'

export class RasterDecoder {
  async decode(input: Buffer | string, signal?: AbortSignal): Promise<Buffer> {
    if (signal?.aborted) throw new PreviewPipelineError('SOURCE_UNAVAILABLE')
    const pipeline = sharp(input)
      .rotate()
      .resize({
        width: 512,
        height: 512,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: 82 })
    const output = pipeline.toBuffer()
    if (!signal) return output

    let rejectAbort: ((error: PreviewPipelineError) => void) | undefined
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject
    })
    const onAbort = () => {
      pipeline.destroy()
      rejectAbort?.(new PreviewPipelineError('SOURCE_UNAVAILABLE'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    try {
      return await Promise.race([output, aborted])
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
}
