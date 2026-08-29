import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PRIVATE_PREVIEW_CACHE_NAME,
  claimPrivatePreviewCacheForOwner,
  clearPrivatePreviewCache,
} from './private-preview-cache'

describe('private preview cache ownership', () => {
  const deleteCache = vi.fn<() => Promise<boolean>>()

  beforeEach(() => {
    localStorage.clear()
    deleteCache.mockReset().mockResolvedValue(true)
    vi.stubGlobal('caches', { delete: deleteCache })
  })

  it('purges cached previews and owner identity on explicit sign-out', async () => {
    await claimPrivatePreviewCacheForOwner('owner-a')
    await clearPrivatePreviewCache()

    expect(deleteCache).toHaveBeenCalledWith(PRIVATE_PREVIEW_CACHE_NAME)
    expect(localStorage.getItem('frame-index-private-preview-owner')).toBeNull()
  })

  it('purges the previous account cache before claiming it for another owner', async () => {
    await claimPrivatePreviewCacheForOwner('owner-a')
    deleteCache.mockClear()
    await claimPrivatePreviewCacheForOwner('owner-b')

    expect(deleteCache).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('frame-index-private-preview-owner')).toBe('owner-b')
  })
})
