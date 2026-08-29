import { describe, expect, it } from 'vitest'
import { safeWebUrl } from './safe-web-url'

describe('safeWebUrl', () => {
  it('allows only absolute HTTP(S) destinations for remote source actions', () => {
    expect(safeWebUrl('https://pan.baidu.com/disk/main')).toBe('https://pan.baidu.com/disk/main')
    expect(safeWebUrl('javascript:alert(document.cookie)')).toBeNull()
    expect(safeWebUrl('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(safeWebUrl('/relative/popup')).toBeNull()
    expect(safeWebUrl(null)).toBeNull()
  })
})
