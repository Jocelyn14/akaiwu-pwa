import { describe, expect, it } from 'vitest'
import { calculatePreviewSize, classifyImportFiles } from './import'

describe('classifyImportFiles', () => {
  it('accepts JPEG previews and rejects TIFF originals with a usable reason', () => {
    const result = classifyImportFiles([
      { name: 'frame-02.jpg', type: 'image/jpeg', size: 2_000_000 },
      { name: 'frame-01.jpeg', type: 'image/jpeg', size: 1_000_000 },
      { name: 'master-01.tif', type: 'image/tiff', size: 20_000_000 }
    ])

    expect(result.accepted.map((file) => file.name)).toEqual([
      'frame-01.jpeg',
      'frame-02.jpg'
    ])
    expect(result.rejected).toEqual([
      {
        name: 'master-01.tif',
        reason: 'TIFF 原片请先导出为 JPEG 预览后再导入。'
      }
    ])
  })

  it('rejects oversized JPEG files before decoding', () => {
    const result = classifyImportFiles([
      { name: 'huge.jpg', type: 'image/jpeg', size: 8 * 1024 * 1024 + 1 }
    ])

    expect(result.accepted).toEqual([])
    expect(result.rejected[0]?.reason).toBe('JPEG 预览不能超过 8 MB。')
  })
})

describe('calculatePreviewSize', () => {
  it('scales the long edge to 2048 without changing aspect ratio', () => {
    expect(calculatePreviewSize(6000, 4000)).toEqual({ width: 2048, height: 1365 })
  })

  it('does not enlarge an already-small preview', () => {
    expect(calculatePreviewSize(1600, 1200)).toEqual({ width: 1600, height: 1200 })
  })
})
