import { naturalSortFiles } from './natural-sort'

const MAX_PREVIEW_BYTES = 8 * 1024 * 1024
const MAX_PREVIEW_EDGE = 2048

export interface ImportFileDescriptor {
  name: string
  type: string
  size: number
}

export interface RejectedImportFile {
  name: string
  reason: string
}

export function classifyImportFiles<T extends ImportFileDescriptor>(files: readonly T[]): {
  accepted: T[]
  rejected: RejectedImportFile[]
} {
  const accepted: T[] = []
  const rejected: RejectedImportFile[] = []

  for (const file of files) {
    if (file.type === 'image/tiff' || /\.tiff?$/i.test(file.name)) {
      rejected.push({ name: file.name, reason: 'TIFF 原片请先导出为 JPEG 预览后再导入。' })
      continue
    }

    if (file.type !== 'image/jpeg' || !/\.jpe?g$/i.test(file.name)) {
      rejected.push({ name: file.name, reason: '第一版仅支持 JPEG 预览。' })
      continue
    }

    if (file.size > MAX_PREVIEW_BYTES) {
      rejected.push({ name: file.name, reason: 'JPEG 预览不能超过 8 MB。' })
      continue
    }

    accepted.push(file)
  }

  return { accepted: naturalSortFiles(accepted), rejected }
}

export function calculatePreviewSize(width: number, height: number): {
  width: number
  height: number
} {
  if (width <= 0 || height <= 0) {
    throw new RangeError('图片尺寸必须大于零。')
  }

  const longEdge = Math.max(width, height)
  if (longEdge <= MAX_PREVIEW_EDGE) {
    return { width, height }
  }

  const ratio = MAX_PREVIEW_EDGE / longEdge
  return {
    width: Math.round(width * ratio),
    height: Math.round(height * ratio)
  }
}

export async function createJpegPreview(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  const size = calculatePreviewSize(bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height

  const context = canvas.getContext('2d')
  if (!context) {
    bitmap.close()
    throw new Error('当前浏览器无法创建图片预览。')
  }

  context.drawImage(bitmap, 0, 0, size.width, size.height)
  bitmap.close()

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error('JPEG 预览生成失败。')),
      'image/jpeg',
      0.82
    )
  })
}
