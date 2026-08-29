import type { PhotoAsset, RemoteFile } from '@frame-index/baidu-contracts'
import { describe, expect, it } from 'vitest'
import fixture from '../../test/fixtures/mixed-roll.json' with { type: 'json' }
import { FakeBaiduProvider } from '../baidu/fake-provider.js'
import {
  DEFAULT_SYNC_SAFETY_LIMITS,
  listRemoteFilesRecursively,
  planSync,
  type ExistingPhoto,
  type ExistingSyncState,
} from './plan-sync.js'

const now = '2026-08-26T02:00:00.000Z'

function photo(overrides: Partial<ExistingPhoto> = {}): ExistingPhoto {
  return {
    id: 'photo-001',
    ownerId: 'alice',
    rollId: 'roll-1',
    frameNumber: '001',
    originalFilename: '001.jpg',
    previewPath: 'alice/baidu/jpeg-001/jpeg-001-v1.jpg',
    favorite: true,
    caption: 'keep caption',
    notes: 'keep notes',
    position: 7,
    tagIds: ['tag-street'],
    deletedAt: null,
    ...overrides,
  }
}

function asset(overrides: Partial<PhotoAsset> = {}): PhotoAsset {
  return {
    id: 'asset-jpeg-001',
    ownerId: 'alice',
    photoId: 'photo-001',
    connectionId: 'connection-alice',
    providerFileId: 'jpeg-001',
    filename: '001.jpg',
    relativePath: '/Film/001.jpg',
    extension: 'jpg',
    mimeType: 'image/jpeg',
    assetRole: 'preview',
    sizeBytes: 1200,
    remoteModifiedAt: '2026-08-25T10:00:00.000Z',
    remoteRevision: 'jpeg-001-v1',
    webUrl: 'https://pan.baidu.com/file/jpeg-001',
    sourceStatus: 'active',
    previewStatus: 'ready',
    previewError: '',
    missingSince: null,
    ...overrides,
  }
}

const empty: ExistingSyncState = { photos: [], assets: [] }

describe('planSync', () => {
  it('plans a first import from a literal mixed-format snapshot', () => {
    const result = planSync({ existing: empty, remote: fixture.files as RemoteFile[], now })

    expect(result).toEqual({
      added: [
        {
          key: '001',
          displayName: '001',
          conflict: null,
          assets: [
            { ...fixture.files[0], role: 'preview' },
            { ...fixture.files[1], role: 'raw' },
          ],
        },
        {
          key: '002',
          displayName: '002',
          conflict: null,
          assets: [{ ...fixture.files[2], role: 'preview' }],
        },
      ],
      updated: [],
      restored: [],
      missingAssetIds: [],
      conflicts: [],
    })
  })

  it('plans a new frame after existing photos without changing archive fields', () => {
    const existingPhoto = photo()
    const existing: ExistingSyncState = {
      photos: [existingPhoto],
      assets: [asset()],
    }
    const remote: RemoteFile[] = [fixture.files[0] as RemoteFile, {
      id: 'jpeg-003',
      name: '003.jpg',
      path: '/Film/003.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1400,
      modifiedAt: '2026-08-26T01:00:00.000Z',
      revision: 'jpeg-003-v1',
      webUrl: null,
    }]

    const result = planSync({ existing, remote, now })

    expect(result.added).toEqual([{
      key: '003',
      displayName: '003',
      conflict: null,
      assets: [{ ...remote[1], role: 'preview' }],
    }])
    expect(existing.photos[0]).toEqual(existingPhoto)
  })

  it.each([
    {
      name: 'revision and size change',
      remote: {
        ...fixture.files[0],
        sizeBytes: 1500,
        modifiedAt: '2026-08-26T01:30:00.000Z',
        revision: 'jpeg-001-v2',
      },
    },
    {
      name: 'same-ID rename and move',
      remote: {
        ...fixture.files[0],
        name: '001-final.jpg',
        path: '/Film/Selects/001-final.jpg',
        webUrl: 'https://pan.baidu.com/file/jpeg-001-renamed',
      },
    },
  ])('plans metadata update for $name', ({ remote }) => {
    const result = planSync({
      existing: { photos: [photo()], assets: [asset()] },
      remote: [remote as RemoteFile],
      now,
    })

    expect(result.updated).toEqual([{
      key: remote.name.replace(/\.[^.]+$/, '').toLowerCase(),
      displayName: remote.name.replace(/\.[^.]+$/, ''),
      conflict: null,
      assets: [{ ...remote, role: 'preview' }],
    }])
    expect(result.added).toEqual([])
    expect(result.missingAssetIds).toEqual([])
  })

  it('marks absent assets missing and classifies a returned missing asset as restored', () => {
    const missing = asset({
      id: 'asset-raw-002',
      providerFileId: 'raw-002',
      filename: '002.dng',
      relativePath: '/Film/RAW/002.dng',
      extension: 'dng',
      mimeType: 'image/x-adobe-dng',
      assetRole: 'raw',
      sizeBytes: 25000,
      remoteModifiedAt: '2026-08-24T12:00:00.000Z',
      remoteRevision: 'raw-002-v1',
      webUrl: null,
    })
    const returned = asset({ sourceStatus: 'missing', missingSince: '2026-08-25T00:00:00.000Z' })

    const result = planSync({
      existing: { photos: [photo()], assets: [returned, missing] },
      remote: [fixture.files[0] as RemoteFile],
      now,
    })

    expect(result.restored).toEqual([{
      key: '001',
      displayName: '001',
      conflict: null,
      assets: [{ ...fixture.files[0], role: 'preview' }],
    }])
    expect(result.missingAssetIds).toEqual(['raw-002'])
  })

  it('keeps duplicate-extension groups out of automatic additions', () => {
    const duplicate: RemoteFile[] = [
      {
        id: 'jpeg-a', name: '004.jpg', path: '/Film/A/004.jpg', mimeType: 'image/jpeg',
        sizeBytes: 100, modifiedAt: now, revision: 'a', webUrl: null,
      },
      {
        id: 'jpeg-b', name: '004.JPG', path: '/Film/B/004.JPG', mimeType: 'image/jpeg',
        sizeBytes: 101, modifiedAt: now, revision: 'b', webUrl: null,
      },
    ]

    const result = planSync({ existing: empty, remote: duplicate, now })

    expect(result.added).toEqual([])
    expect(result.conflicts).toEqual([
      {
        key: '004:jpeg-a', displayName: '004', conflict: 'duplicate-extension',
        assets: [{ ...duplicate[0], role: 'preview' }],
      },
      {
        key: '004:jpeg-b', displayName: '004', conflict: 'duplicate-extension',
        assets: [{ ...duplicate[1], role: 'preview' }],
      },
    ])
  })
})

describe('listRemoteFilesRecursively', () => {
  it('uses explicit ceilings sized for the 2C4G connector', () => {
    expect(DEFAULT_SYNC_SAFETY_LIMITS).toEqual({
      maxFolders: 10_000,
      maxFiles: 100_000,
      maxPages: 20_000,
      maxMetadataBytes: 64 * 1024 * 1024,
      maxDiffItems: 100_000,
    })
  })

  it('walks the deterministic fake provider fixture without a real Baidu call', async () => {
    const provider = new FakeBaiduProvider('http://connector.internal')

    await expect(listRemoteFilesRecursively({
      provider, accessToken: 'access-token', folderPath: '/Film',
    })).resolves.toEqual([fixture.files[0], fixture.files[2], fixture.files[1]])
  })

  it('keeps only supported image assets from complete provider pages', async () => {
    const provider = Object.assign(new FakeBaiduProvider('http://connector.internal'), {
      async files() {
        return {
          items: [
            fixture.files[0],
            {
              id: 'notes', name: 'notes.txt', path: '/Film/notes.txt', mimeType: 'text/plain',
              sizeBytes: 20, modifiedAt: now, revision: 'notes-v1', webUrl: null,
            },
          ],
          folders: [],
          nextCursor: null,
        }
      },
    })

    await expect(listRemoteFilesRecursively({
      provider, accessToken: 'access-token', folderPath: '/Film',
    })).resolves.toEqual([fixture.files[0]])
  })

  it('fails the whole snapshot when a provider page is incomplete', async () => {
    const provider = Object.assign(new FakeBaiduProvider('http://connector.internal'), {
      async files() {
        return { items: [], nextCursor: null } as never
      },
    })

    await expect(listRemoteFilesRecursively({
      provider, accessToken: 'access-token', folderPath: '/Film',
    })).rejects.toThrow('Remote file page is incomplete')
  })

  it.each([
    ['folders', { maxFolders: 1 }, { items: [], folders: [{ id: 'child', name: 'child', path: '/Film/child', webUrl: null }], nextCursor: null }],
    ['files', { maxFiles: 1 }, { items: [fixture.files[0], fixture.files[2]], folders: [], nextCursor: null }],
    ['pages', { maxPages: 1 }, { items: [], folders: [], nextCursor: 'next' }],
    ['metadata', { maxMetadataBytes: 1 }, { items: [fixture.files[0]], folders: [], nextCursor: null }],
  ])('rejects snapshots that exceed the %s ceiling', async (_name, override, page) => {
    const provider = Object.assign(new FakeBaiduProvider('http://connector.internal'), {
      async files() { return page },
    })

    await expect(listRemoteFilesRecursively({
      provider,
      accessToken: 'access-token',
      folderPath: '/Film',
      limits: { ...DEFAULT_SYNC_SAFETY_LIMITS, ...override },
    })).rejects.toMatchObject({ code: 'SYNC_LIMIT_EXCEEDED' })
  })
})

describe('sync diff safety ceiling', () => {
  it('rejects a diff that exceeds its explicit item ceiling', () => {
    expect(() => planSync({
      existing: empty,
      remote: [fixture.files[0], fixture.files[2]],
      now,
      limits: { ...DEFAULT_SYNC_SAFETY_LIMITS, maxDiffItems: 1 },
    })).toThrow(expect.objectContaining({ code: 'SYNC_LIMIT_EXCEEDED' }))
  })
})
