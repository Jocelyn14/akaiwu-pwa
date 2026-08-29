import { useState, type FormEvent } from 'react'
import { ExternalLink, FolderPlus, Heart, RefreshCw, Tags } from 'lucide-react'
import type { Collection, Photo, PhotoAsset, Roll, Tag } from '../domain/types'
import { safeWebUrl } from '../domain/safe-web-url'

interface PhotoGridProps {
  photos: readonly Photo[]
  rolls: readonly Roll[]
  collections?: readonly Collection[]
  tags?: readonly Tag[]
  assets?: readonly PhotoAsset[]
  remoteActionsAvailable?: boolean
  onRetryPreview?: (photo: Photo) => Promise<void>
  onFavorite: (photo: Photo) => Promise<void>
  onUpdateDetails?: (photoId: string, caption: string, notes: string) => Promise<void>
  onAddToCollection?: (collectionId: string, photoId: string) => Promise<void>
  onCreateAndAssignTag?: (photoId: string, name: string) => Promise<void>
  onToggleTag?: (photoId: string, tagId: string, selected: boolean) => Promise<void>
  emptyMessage?: string
}

export function PhotoGrid({
  photos,
  rolls,
  collections = [],
  tags = [],
  assets = [],
  remoteActionsAvailable = false,
  onRetryPreview,
  onFavorite,
  onUpdateDetails,
  onAddToCollection,
  onCreateAndAssignTag,
  onToggleTag,
  emptyMessage = '这里还没有照片。'
}: PhotoGridProps) {
  const [editingPhotoId, setEditingPhotoId] = useState<string | null>(null)
  const [newTagName, setNewTagName] = useState('')
  const [failedPreviewUrls, setFailedPreviewUrls] = useState<Record<string, string>>({})
  const [detailsPhotoId, setDetailsPhotoId] = useState<string | null>(null)
  const [detailsDraft, setDetailsDraft] = useState({ caption: '', notes: '' })
  const rollById = new Map(rolls.map((roll) => [roll.id, roll]))
  const assetsByPhotoId = new Map<string, PhotoAsset[]>()
  for (const asset of assets) {
    const grouped = assetsByPhotoId.get(asset.photoId) ?? []
    grouped.push(asset)
    assetsByPhotoId.set(asset.photoId, grouped)
  }

  async function createTag(event: FormEvent, photoId: string) {
    event.preventDefault()
    if (!onCreateAndAssignTag || !newTagName.trim()) return
    await onCreateAndAssignTag(photoId, newTagName.trim())
    setNewTagName('')
    setEditingPhotoId(null)
  }

  if (!photos.length) return <div className="gallery-empty">{emptyMessage}</div>

  return (
    <div className="photo-grid">
      {photos.map((photo) => {
        const roll = rollById.get(photo.rollId)
        const photoAssets = assetsByPhotoId.get(photo.id) ?? []
        const allMissing = photoAssets.length > 0 && photoAssets.every((asset) => asset.sourceStatus === 'missing')
        const failedPreview = photoAssets.some((asset) => asset.previewStatus === 'failed')
        const showPlaceholder = !photo.previewUrl || failedPreviewUrls[photo.id] === photo.previewUrl
        return (
          <article className="photo-card" key={photo.id}>
            <div className="photo-image">
              {showPlaceholder ? (
                <div className="photo-placeholder" role="img" aria-label={`暂无预览 ${photo.originalFilename}`}><span>暂无预览</span></div>
              ) : (
                <img
                  src={photo.previewUrl}
                  alt={photo.caption || photo.originalFilename}
                  onError={() => setFailedPreviewUrls((current) => ({ ...current, [photo.id]: photo.previewUrl }))}
                />
              )}
              <span className="frame-number">{photo.frameNumber}</span>
              <button
                className={`favorite-button${photo.favorite ? ' selected' : ''}`}
                type="button"
                aria-label={`${photo.favorite ? '取消收藏' : '收藏'} ${photo.originalFilename}`}
                onClick={() => void onFavorite(photo)}
              >
                <Heart size={18} fill={photo.favorite ? 'currentColor' : 'none'} />
              </button>
            </div>
            <div className="photo-card-copy">
              <strong>{photoAssets.length ? photo.frameNumber : photo.originalFilename}</strong>
              <span>{photo.caption || `${roll?.code ?? ''} · ${roll?.filmStock ?? ''}`}</span>
              {photo.notes && <p className="photo-notes">{photo.notes}</p>}
              {onUpdateDetails && (
                <div className="photo-details-editor">
                  {detailsPhotoId === photo.id ? (
                    <form onSubmit={(event) => {
                      event.preventDefault()
                      void onUpdateDetails(photo.id, detailsDraft.caption.trim(), detailsDraft.notes.trim())
                        .then(() => setDetailsPhotoId(null))
                    }}>
                      <label><span>照片说明</span><input aria-label={`照片说明 ${photo.originalFilename}`} value={detailsDraft.caption} onChange={(event) => setDetailsDraft((current) => ({ ...current, caption: event.target.value }))} /></label>
                      <label><span>照片备注</span><textarea aria-label={`照片备注 ${photo.originalFilename}`} rows={3} value={detailsDraft.notes} onChange={(event) => setDetailsDraft((current) => ({ ...current, notes: event.target.value }))} /></label>
                      <div>
                        <button type="button" aria-label={`取消编辑照片信息 ${photo.originalFilename}`} onClick={() => setDetailsPhotoId(null)}>取消</button>
                        <button type="submit" aria-label={`保存照片信息 ${photo.originalFilename}`}>保存</button>
                      </div>
                    </form>
                  ) : (
                    <button type="button" aria-label={`编辑照片信息 ${photo.originalFilename}`} onClick={() => {
                      setDetailsDraft({ caption: photo.caption, notes: photo.notes })
                      setDetailsPhotoId(photo.id)
                    }}>编辑说明</button>
                  )}
                </div>
              )}
              {allMissing && <p className="source-error" role="status">源文件不可用</p>}
              {failedPreview && (
                <div className="preview-failure">
                  {photoAssets.filter((asset) => asset.previewStatus === 'failed').map((asset) => (
                    <p key={asset.id}><strong>{asset.extension.toUpperCase()}</strong> {asset.previewError || '预览生成失败'}</p>
                  ))}
                  {onRetryPreview && (
                    <button type="button" disabled={!remoteActionsAvailable} aria-label={`重试预览 ${photo.originalFilename}`} onClick={() => void onRetryPreview(photo)}>
                      <RefreshCw size={13} /> 重试预览
                    </button>
                  )}
                </div>
              )}
              {photoAssets.length > 0 && (
                <details className="asset-details">
                  <summary>{photoAssets.length} 个源资产</summary>
                  <ul>
                    {photoAssets.map((asset) => {
                      const safeUrl = safeWebUrl(asset.webUrl)
                      return (
                        <li key={asset.id} className={asset.sourceStatus === 'active' ? '' : 'source-error'}>
                          <span><strong>{asset.filename}</strong><small>{asset.assetRole.toUpperCase()} · {sourceStatusLabel(asset.sourceStatus)}</small></span>
                          {remoteActionsAvailable && safeUrl ? (
                            <a href={safeUrl} target="_blank" rel="noreferrer noopener" aria-label={`在百度网盘打开 ${asset.filename}`}><ExternalLink size={13} /> 打开</a>
                          ) : safeUrl ? (
                            <button type="button" disabled aria-label={`在百度网盘打开 ${asset.filename}`}><ExternalLink size={13} /> 打开</button>
                          ) : null}
                        </li>
                      )
                    })}
                  </ul>
                </details>
              )}
              {onAddToCollection && collections.length > 0 && (
                <div className="collection-actions">
                  {collections.map((collection) => {
                    const alreadyAdded = collection.photoIds.includes(photo.id)
                    return (
                      <button
                        key={collection.id}
                        type="button"
                        disabled={alreadyAdded}
                        aria-label={`${alreadyAdded ? '已加入' : '加入'} ${collection.name}`}
                        onClick={() => void onAddToCollection(collection.id, photo.id)}
                      >
                        <FolderPlus size={13} /> {alreadyAdded ? '已加入' : collection.name}
                      </button>
                    )
                  })}
                </div>
              )}
              {onCreateAndAssignTag && onToggleTag && (
                <div className="tag-editor">
                  <button
                    type="button"
                    aria-label={`编辑标签 ${photo.originalFilename}`}
                    onClick={() => setEditingPhotoId(editingPhotoId === photo.id ? null : photo.id)}
                  >
                    <Tags size={13} /> 标签
                  </button>
                  {photo.tagIds.map((tagId) => {
                    const tag = tags.find((item) => item.id === tagId)
                    return tag ? <span key={tag.id}>{tag.name}</span> : null
                  })}
                  {editingPhotoId === photo.id && (
                    <form onSubmit={(event) => void createTag(event, photo.id)}>
                      {tags.map((tag) => {
                        const selected = photo.tagIds.includes(tag.id)
                        return (
                          <button
                            key={tag.id}
                            type="button"
                            className={selected ? 'selected' : ''}
                            onClick={() => void onToggleTag(photo.id, tag.id, !selected)}
                          >
                            {selected ? '✓ ' : '＋ '}{tag.name}
                          </button>
                        )
                      })}
                      <label>
                        <span className="visually-hidden">新标签名称 {photo.originalFilename}</span>
                        <input
                          value={newTagName}
                          onChange={(event) => setNewTagName(event.target.value)}
                          placeholder="输入新标签"
                        />
                      </label>
                      <button type="submit">创建并添加标签</button>
                    </form>
                  )}
                </div>
              )}
            </div>
          </article>
        )
      })}
    </div>
  )
}

function sourceStatusLabel(status: PhotoAsset['sourceStatus']): string {
  if (status === 'missing') return '失联'
  if (status === 'unreadable') return '无法读取'
  return '可用'
}
