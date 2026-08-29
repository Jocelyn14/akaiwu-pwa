export const PRIVATE_PREVIEW_CACHE_NAME = 'frame-index-private-previews'

const ownerStorageKey = 'frame-index-private-preview-owner'

function availableCacheStorage(): CacheStorage | null {
  return typeof caches === 'undefined' ? null : caches
}

function availableLocalStorage(): Storage | null {
  return typeof localStorage === 'undefined' ? null : localStorage
}

export async function clearPrivatePreviewCache(): Promise<void> {
  availableLocalStorage()?.removeItem(ownerStorageKey)
  await availableCacheStorage()?.delete(PRIVATE_PREVIEW_CACHE_NAME)
}

export async function claimPrivatePreviewCacheForOwner(ownerId: string): Promise<void> {
  const storage = availableLocalStorage()
  const previousOwner = storage?.getItem(ownerStorageKey) ?? null
  if (previousOwner !== ownerId) {
    await availableCacheStorage()?.delete(PRIVATE_PREVIEW_CACHE_NAME)
  }
  storage?.setItem(ownerStorageKey, ownerId)
}
