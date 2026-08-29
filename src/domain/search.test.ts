import { describe, expect, it } from 'vitest'
import type { ArchiveSnapshot, SearchFilters } from './types'
import { searchPhotos } from './search'

const snapshot: ArchiveSnapshot = {
  rolls: [
    {
      id: 'roll-shanghai', ownerId: 'jo', code: 'FI-024', title: '雨后街行',
      filmStock: 'Kodak Portra 400', format: '35mm', iso: 400,
      shotFrom: '2026-08-01', shotTo: '2026-08-02', location: '上海',
      camera: 'Leica M6', lens: '35mm', developmentDate: '2026-08-10',
      developmentProcess: 'C-41', scanDate: '2026-08-12', scanMethod: 'Noritsu',
      lab: '自冲自扫', sourceLocation: 'D:/Film/Shanghai', notes: '夏末雨天',
      importStatus: 'ready', createdAt: '2026-08-12T10:00:00Z',
      updatedAt: '2026-08-12T10:00:00Z', deletedAt: null
    },
    {
      id: 'roll-hangzhou', ownerId: 'jo', code: 'FI-025', title: '湖边',
      filmStock: 'Ilford HP5 Plus', format: '120', iso: 400,
      shotFrom: '2026-07-01', shotTo: '2026-07-01', location: '杭州',
      camera: 'Rolleiflex', lens: '80mm', developmentDate: '2026-07-03',
      developmentProcess: 'B&W', scanDate: '2026-07-05', scanMethod: 'Epson V850',
      lab: '', sourceLocation: 'D:/Film/Hangzhou', notes: '', importStatus: 'ready',
      createdAt: '2026-07-05T10:00:00Z', updatedAt: '2026-07-05T10:00:00Z', deletedAt: null
    }
  ],
  photos: [
    {
      id: 'photo-rain', ownerId: 'jo', rollId: 'roll-shanghai', frameNumber: '02',
      originalFilename: 'rain-02.jpg', previewUrl: '/rain.jpg', favorite: true,
      caption: '撑伞的人', notes: '投稿时保留暗部', position: 2, tagIds: ['tag-street'],
      createdAt: '2026-08-12T10:00:00Z', updatedAt: '2026-08-12T10:00:00Z', deletedAt: null
    },
    {
      id: 'photo-lake', ownerId: 'jo', rollId: 'roll-hangzhou', frameNumber: '01',
      originalFilename: 'lake-01.jpg', previewUrl: '/lake.jpg', favorite: false,
      caption: '湖面', notes: '', position: 1, tagIds: ['tag-landscape'],
      createdAt: '2026-07-05T10:00:00Z', updatedAt: '2026-07-05T10:00:00Z', deletedAt: null
    }
  ],
  tags: [
    { id: 'tag-street', ownerId: 'jo', name: '街头', color: '#e33c2f' },
    { id: 'tag-landscape', ownerId: 'jo', name: '风景', color: '#355e4a' }
  ],
  collections: [
    {
      id: 'collection-award', ownerId: 'jo', name: '年度投稿候选', notes: '',
      photoIds: ['photo-rain'], createdAt: '2026-08-13T10:00:00Z',
      updatedAt: '2026-08-13T10:00:00Z'
    }
  ],
  cloudConnections: [],
  rollSources: [],
  photoAssets: [
    {
      id: 'asset-rain-preview', ownerId: 'jo', photoId: 'photo-rain', connectionId: 'connection-1',
      providerFileId: 'rain-jpeg', filename: 'rain-02.jpg', relativePath: 'previews/rain-02.jpg',
      extension: '.jpg', mimeType: 'image/jpeg', assetRole: 'preview', sizeBytes: 1024,
      remoteModifiedAt: '2026-08-25T10:00:00Z', remoteRevision: 'revision-jpeg', webUrl: null,
      sourceStatus: 'active', previewStatus: 'ready', previewError: '', missingSince: null
    },
    {
      id: 'asset-rain-raw', ownerId: 'jo', photoId: 'photo-rain', connectionId: 'connection-1',
      providerFileId: 'rain-raw', filename: '001.ARW', relativePath: 'raw/001.ARW',
      extension: '.arw', mimeType: 'image/x-sony-arw', assetRole: 'raw', sizeBytes: 4096,
      remoteModifiedAt: '2026-08-25T10:00:00Z', remoteRevision: 'revision-raw', webUrl: null,
      sourceStatus: 'missing', previewStatus: 'ready', previewError: '', missingSince: '2026-08-26T10:00:00Z'
    }
  ],
  syncRuns: []
}

function ids(filters: SearchFilters): string[] {
  return searchPhotos(snapshot, filters).map((photo) => photo.id)
}

describe('searchPhotos', () => {
  it('matches Chinese text across roll and photo metadata', () => {
    expect(ids({ query: '上海 撑伞' })).toEqual(['photo-rain'])
    expect(ids({ query: '保留暗部' })).toEqual(['photo-rain'])
  })

  it('matches every remote asset filename and relative path without changing token semantics', () => {
    expect(ids({ query: '001.ARW' })).toEqual(['photo-rain'])
    expect(ids({ query: 'raw 001' })).toEqual(['photo-rain'])
    expect(ids({ query: '001 杭州' })).toEqual([])
  })

  it('combines film, favorite, tag and collection filters', () => {
    expect(ids({
      filmStocks: ['Kodak Portra 400'],
      favorite: true,
      tagIds: ['tag-street'],
      collectionId: 'collection-award'
    })).toEqual(['photo-rain'])
  })

  it('excludes draft and deleted archive records', () => {
    const changed: ArchiveSnapshot = {
      ...snapshot,
      rolls: snapshot.rolls.map((roll) =>
        roll.id === 'roll-shanghai' ? { ...roll, importStatus: 'draft' } : roll
      )
    }

    expect(searchPhotos(changed, {}).map((photo) => photo.id)).toEqual(['photo-lake'])
  })
})
