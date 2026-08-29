import { useState } from 'react'
import type { ArchiveSnapshot, Photo, SearchFilters } from '../domain/types'
import { searchPhotos } from '../domain/search'
import { PhotoGrid } from './PhotoGrid'

interface SearchViewProps {
  snapshot: ArchiveSnapshot
  onFavorite: (photo: Photo) => Promise<void>
  onUpdateDetails: (photoId: string, caption: string, notes: string) => Promise<void>
}

export function SearchView({ snapshot, onFavorite, onUpdateDetails }: SearchViewProps) {
  const [query, setQuery] = useState('')
  const [filmStock, setFilmStock] = useState('')
  const [favorite, setFavorite] = useState('all')
  const [tagId, setTagId] = useState('')
  const filmStocks = [...new Set(snapshot.rolls.map((roll) => roll.filmStock).filter(Boolean))]
  const filters: SearchFilters = {
    query,
    filmStocks: filmStock ? [filmStock] : undefined,
    favorite: favorite === 'all' ? undefined : favorite === 'yes',
    tagIds: tagId ? [tagId] : undefined
  }
  const results = searchPhotos(snapshot, filters)

  return (
    <>
      <section className="search-console">
        <label className="search-field"><span>检索档案</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="地点、卷名、照片说明、相机或标签" /></label>
        <label><span>胶片型号</span><select value={filmStock} onChange={(event) => setFilmStock(event.target.value)}><option value="">全部胶片</option>{filmStocks.map((stock) => <option key={stock}>{stock}</option>)}</select></label>
        <label><span>收藏状态</span><select value={favorite} onChange={(event) => setFavorite(event.target.value)}><option value="all">全部照片</option><option value="yes">仅收藏</option><option value="no">未收藏</option></select></label>
        <label><span>标签</span><select value={tagId} onChange={(event) => setTagId(event.target.value)}><option value="">全部标签</option>{snapshot.tags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}</select></label>
      </section>
      <div className="result-count">{results.length} 个结果</div>
      <PhotoGrid photos={results} rolls={snapshot.rolls} onFavorite={onFavorite} onUpdateDetails={onUpdateDetails} emptyMessage="没有符合当前条件的照片。" />
    </>
  )
}
