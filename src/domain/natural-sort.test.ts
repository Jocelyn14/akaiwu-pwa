import { describe, expect, it } from 'vitest'
import { naturalSortFiles } from './natural-sort'

describe('naturalSortFiles', () => {
  it('keeps scanned frames in human numeric order', () => {
    const files = [
      { name: 'roll-10.jpg' },
      { name: 'roll-2.jpg' },
      { name: 'roll-1.jpg' }
    ]

    expect(naturalSortFiles(files).map((file) => file.name)).toEqual([
      'roll-1.jpg',
      'roll-2.jpg',
      'roll-10.jpg'
    ])
  })

  it('does not mutate the file picker order array', () => {
    const files = [{ name: 'frame-2.jpg' }, { name: 'frame-1.jpg' }]

    naturalSortFiles(files)

    expect(files.map((file) => file.name)).toEqual(['frame-2.jpg', 'frame-1.jpg'])
  })
})
