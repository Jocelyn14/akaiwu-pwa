import { describe, expect, it } from 'vitest'
import { groupRemoteFiles } from './group-assets'
import type { RemoteFile } from './index'

const remoteFile = (id: string, path: string, mimeType: string): RemoteFile => ({
  id,
  name: path.split('/').at(-1) ?? path,
  path,
  mimeType,
  sizeBytes: 0,
  modifiedAt: '2026-08-26T00:00:00.000Z',
  revision: '1',
  webUrl: null,
})

describe('groupRemoteFiles', () => {
  it('groups same-stem JPEG, TIFF and RAW assets into one logical photo', () => {
    const groups = groupRemoteFiles([
      remoteFile('jpeg-1', '/roll/JPEG/001.jpg', 'image/jpeg'),
      remoteFile('tiff-1', '/roll/TIFF/001.tif', 'image/tiff'),
      remoteFile('raw-1', '/roll/RAW/001.ARW', 'image/x-sony-arw'),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]?.assets.map((asset) => asset.role)).toEqual(['preview', 'master', 'raw'])
  })

  it('does not merge duplicate same-extension stems', () => {
    const groups = groupRemoteFiles([
      remoteFile('left', '/roll/a/001.jpg', 'image/jpeg'),
      remoteFile('right', '/roll/b/001.jpg', 'image/jpeg'),
    ])
    expect(groups).toHaveLength(2)
    expect(groups.every((group) => group.conflict === 'duplicate-extension')).toBe(true)
  })

  it('keeps a group display name stable when the API file order changes', () => {
    const files = [
      remoteFile('preview', '/roll/JPEG/WALK.JPG', 'image/jpeg'),
      remoteFile('master', '/roll/TIFF/walk.tif', 'image/tiff'),
    ]

    expect(groupRemoteFiles([...files].reverse())).toEqual(groupRemoteFiles(files))
  })
})
