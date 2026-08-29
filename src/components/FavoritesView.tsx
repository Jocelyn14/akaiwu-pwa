import { useState, type FormEvent } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import type { ArchiveSnapshot, Photo } from '../domain/types'
import { PhotoGrid } from './PhotoGrid'

interface FavoritesViewProps {
  snapshot: ArchiveSnapshot
  onFavorite: (photo: Photo) => Promise<void>
  onUpdateDetails: (photoId: string, caption: string, notes: string) => Promise<void>
  onCreateCollection: (name: string) => Promise<void>
  onAddToCollection: (collectionId: string, photoId: string) => Promise<void>
  onRemoveFromCollection: (collectionId: string, photoId: string) => Promise<void>
  onExportCollection: (collectionId: string) => void
  onReorderCollection: (collectionId: string, photoIds: string[]) => Promise<void>
}

export function FavoritesView({
  snapshot,
  onFavorite,
  onUpdateDetails,
  onCreateCollection,
  onAddToCollection,
  onRemoveFromCollection,
  onExportCollection,
  onReorderCollection
}: FavoritesViewProps) {
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const favorites = snapshot.photos.filter((photo) => photo.favorite && !photo.deletedAt)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim()) return
    await onCreateCollection(name.trim())
    setName('')
    setCreating(false)
  }

  return (
    <div className="favorites-layout">
      <section className="collection-panel">
        <div className="section-heading">
          <div><p className="eyebrow">SUBMISSION SETS</p><h2>候选收藏夹</h2></div>
          <button className="secondary-action compact" type="button" onClick={() => setCreating(true)}>新建候选夹</button>
        </div>
        {creating && (
          <form className="inline-form" onSubmit={submit}>
            <label><span>收藏夹名称</span><input autoFocus value={name} onChange={(event) => setName(event.target.value)} /></label>
            <button className="primary-action" type="submit">创建收藏夹</button>
          </form>
        )}
        <div className="collection-list">
          {snapshot.collections.length ? snapshot.collections.map((collection) => (
            <article key={collection.id}>
              <strong>{collection.name} · {collection.photoIds.length} 张</strong>
              <p>{collection.notes || '按加入顺序排列，可用于投稿选片。'}</p>
              {collection.photoIds.length > 0 && (
                <ol className="collection-order">
                  {collection.photoIds.map((photoId, index) => {
                    const photo = snapshot.photos.find((item) => item.id === photoId)
                    if (!photo) return null
                    const move = (direction: -1 | 1) => {
                      const next = [...collection.photoIds]
                      const destination = index + direction
                      if (destination < 0 || destination >= next.length) return
                      const [item] = next.splice(index, 1)
                      if (item) next.splice(destination, 0, item)
                      void onReorderCollection(collection.id, next)
                    }
                    return (
                      <li key={photoId}>
                        <span>{index + 1}. {photo.originalFilename}</span>
                        <span>
                          <button type="button" aria-label={`上移 ${photo.originalFilename}`} disabled={index === 0} onClick={() => move(-1)}><ArrowUp size={12} /></button>
                          <button type="button" aria-label={`下移 ${photo.originalFilename}`} disabled={index === collection.photoIds.length - 1} onClick={() => move(1)}><ArrowDown size={12} /></button>
                          <button type="button" aria-label={`移出 ${photo.originalFilename}`} onClick={() => void onRemoveFromCollection(collection.id, photo.id)}>移出</button>
                        </span>
                      </li>
                    )
                  })}
                </ol>
              )}
              <button type="button" onClick={() => onExportCollection(collection.id)}>导出有序 CSV</button>
            </article>
          )) : <p className="muted-copy">建立候选夹，把不同胶卷里的照片组织成一个投稿序列。</p>}
        </div>
      </section>

      <section>
        <div className="section-heading"><div><p className="eyebrow">FAVORITE FRAMES</p><h2>喜欢的照片</h2></div><span>{favorites.length} 张</span></div>
        <PhotoGrid
          photos={favorites}
          rolls={snapshot.rolls}
          collections={snapshot.collections}
          onFavorite={onFavorite}
          onUpdateDetails={onUpdateDetails}
          onAddToCollection={onAddToCollection}
          emptyMessage="在接触表中点亮爱心，照片会出现在这里。"
        />
      </section>
    </div>
  )
}
