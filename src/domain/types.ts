import type {
  CloudConnection,
  PhotoAsset,
  RollSource,
  SyncRun
} from '@frame-index/baidu-contracts'

export type {
  CloudConnection,
  PhotoAsset,
  RollSource,
  SyncRun
} from '@frame-index/baidu-contracts'

export type FilmFormat = '35mm' | '120' | 'large-format' | 'other'
export type ImportStatus = 'draft' | 'ready'

export interface Roll {
  id: string
  ownerId: string
  code: string
  title: string
  filmStock: string
  format: FilmFormat
  iso: number | null
  shotFrom: string
  shotTo: string
  location: string
  camera: string
  lens: string
  developmentDate: string
  developmentProcess: string
  scanDate: string
  scanMethod: string
  lab: string
  sourceLocation: string
  notes: string
  importStatus: ImportStatus
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export interface Photo {
  id: string
  ownerId: string
  rollId: string
  frameNumber: string
  originalFilename: string
  previewUrl: string
  favorite: boolean
  caption: string
  notes: string
  position: number
  tagIds: string[]
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

export interface Tag {
  id: string
  ownerId: string
  name: string
  color: string
}

export interface Collection {
  id: string
  ownerId: string
  name: string
  notes: string
  photoIds: string[]
  createdAt: string
  updatedAt: string
}

export interface ArchiveSnapshot {
  rolls: Roll[]
  photos: Photo[]
  tags: Tag[]
  collections: Collection[]
  cloudConnections: CloudConnection[]
  rollSources: RollSource[]
  photoAssets: PhotoAsset[]
  syncRuns: SyncRun[]
}

export interface SearchFilters {
  query?: string
  filmStocks?: string[]
  formats?: FilmFormat[]
  shotFrom?: string
  shotTo?: string
  location?: string
  camera?: string
  lens?: string
  developmentProcesses?: string[]
  scanMethods?: string[]
  tagIds?: string[]
  favorite?: boolean
  collectionId?: string
}

interface MutationBase {
  id: string
  ownerId: string
  entityId: string
  createdAt: number
}

export type QueuedMutation =
  | (MutationBase & { type: 'favorite.set'; value: boolean })
  | (MutationBase & { type: 'photo.details.set'; caption: string; notes: string })
  | (MutationBase & { type: 'tag.upsert'; name: string; color: string })
  | (MutationBase & { type: 'tag.add' | 'tag.remove'; tagId: string })
  | (MutationBase & {
      type: 'collection.upsert'
      name: string
      notes: string
      photoIds: string[]
      collectionCreatedAt: string
      updatedAt: string
    })
