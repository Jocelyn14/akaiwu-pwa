import { describe, expect, it } from 'vitest'
import type { ArchiveSnapshot } from './types'
import { exportArchiveJson, exportCollectionCsv } from './export'

const snapshot: ArchiveSnapshot = {
  rolls: [{
    id: 'roll-1', ownerId: 'jo', code: 'FI-001', title: '上海，夏末',
    filmStock: 'Kodak Portra 400', format: '35mm', iso: 400,
    shotFrom: '2026-08-01', shotTo: '2026-08-02', location: '上海',
    camera: 'Leica M6', lens: '35mm', developmentDate: '2026-08-10',
    developmentProcess: 'C-41', scanDate: '2026-08-12', scanMethod: 'Noritsu',
    lab: '', sourceLocation: 'D:/Film/Shanghai', notes: '', importStatus: 'ready',
    createdAt: '2026-08-12T10:00:00Z', updatedAt: '2026-08-12T10:00:00Z', deletedAt: null
  }],
  photos: [{
    id: 'photo-1', ownerId: 'jo', rollId: 'roll-1', frameNumber: '01',
    originalFilename: 'frame,01.jpg', previewUrl: '/frame.jpg', favorite: true,
    caption: '雨后“路口”', notes: '投稿时保留暗部', position: 1, tagIds: [],
    createdAt: '2026-08-12T10:00:00Z', updatedAt: '2026-08-12T10:00:00Z', deletedAt: null
  }],
  tags: [],
  collections: [{
    id: 'collection-1', ownerId: 'jo', name: '投稿候选', notes: '', photoIds: ['photo-1'],
    createdAt: '2026-08-13T10:00:00Z', updatedAt: '2026-08-13T10:00:00Z'
  }],
  cloudConnections: [{
    id: 'connection-1', ownerId: 'jo', provider: 'baidu', accountLabel: 'Jo 的百度网盘',
    status: 'connected', grantedScopes: ['basic'], lastSyncedAt: null,
    createdAt: '2026-08-25T10:00:00Z', updatedAt: '2026-08-25T10:00:00Z'
  }],
  rollSources: [{
    rollId: 'roll-1', ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu',
    folderId: 'folder-1', folderPath: '/Film/Shanghai', folderWebUrl: 'https://pan.baidu.com/s/folder-1',
    recursive: true, syncStatus: 'idle', lastSyncedAt: null
  }],
  photoAssets: [{
    id: 'asset-1', ownerId: 'jo', photoId: 'photo-1', connectionId: 'connection-1',
    providerFileId: 'jpeg-1', filename: 'frame,01.jpg', relativePath: 'frame,01.jpg',
    extension: '.jpg', mimeType: 'image/jpeg', assetRole: 'preview', sizeBytes: 1024,
    remoteModifiedAt: '2026-08-25T10:00:00Z', remoteRevision: 'revision-1',
    webUrl: 'https://pan.baidu.com/s/jpeg-1', sourceStatus: 'active', previewStatus: 'ready',
    previewError: '', missingSince: null
  }, {
    id: 'asset-raw', ownerId: 'jo', photoId: 'photo-1', connectionId: 'connection-1',
    providerFileId: 'raw-1', filename: '001.ARW', relativePath: 'raw/001.ARW',
    extension: '.arw', mimeType: 'image/x-sony-arw', assetRole: 'raw', sizeBytes: 4096,
    remoteModifiedAt: '2026-08-25T10:00:00Z', remoteRevision: 'revision-raw',
    webUrl: null, sourceStatus: 'active', previewStatus: 'ready', previewError: '', missingSince: null
  }],
  syncRuns: []
}

describe('exportCollectionCsv', () => {
  it('preserves collection order and escapes spreadsheet values', () => {
    const csv = exportCollectionCsv({
      ...snapshot,
      photoAssets: [...snapshot.photoAssets].reverse()
    }, 'collection-1')

    expect(csv).toBe(
      '\uFEFF顺序,帧号,文件名,胶卷编号,卷名,胶片,说明,来源,网盘位置\r\n' +
      '1,01,"frame,01.jpg",FI-001,"上海，夏末",Kodak Portra 400,"雨后“路口”",百度网盘,https://pan.baidu.com/s/jpeg-1'
    )
  })

  it('selects the primary active asset deterministically and falls back to its relative path', () => {
    const withoutPreview = {
      ...snapshot,
      photoAssets: snapshot.photoAssets.map((asset) => asset.id === 'asset-1'
        ? { ...asset, sourceStatus: 'missing' as const }
        : asset)
    }

    expect(exportCollectionCsv(withoutPreview, 'collection-1')).toContain(',百度网盘,raw/001.ARW')
  })

  it('uses stable connection and asset keys for collator ties and ignores blank web URLs', () => {
    const tiedAssets = [{
      ...snapshot.photoAssets[0],
      id: 'asset-z',
      connectionId: 'connection-z',
      providerFileId: 'shared-id',
      relativePath: 'same/É.jpg',
      webUrl: 'https://pan.baidu.com/z'
    }, {
      ...snapshot.photoAssets[0],
      id: 'asset-a',
      connectionId: 'connection-a',
      providerFileId: 'shared-id',
      relativePath: 'same/É.jpg',
      webUrl: '   '
    }]
    const tiedSnapshot: ArchiveSnapshot = {
      ...snapshot,
      cloudConnections: [
        ...snapshot.cloudConnections,
        { ...snapshot.cloudConnections[0], id: 'connection-a' },
        { ...snapshot.cloudConnections[0], id: 'connection-z' }
      ],
      photoAssets: tiedAssets
    }

    const forward = exportCollectionCsv(tiedSnapshot, 'collection-1')
    const reversed = exportCollectionCsv({ ...tiedSnapshot, photoAssets: [...tiedAssets].reverse() }, 'collection-1')

    expect(forward).toBe(reversed)
    expect(forward).toContain(',百度网盘,same/É.jpg')
    expect(forward).not.toContain('https://pan.baidu.com/z')
  })
})

describe('exportArchiveJson', () => {
  it('produces a versioned portable archive without changing the snapshot', () => {
    const before = JSON.stringify(snapshot)
    const exported = JSON.parse(exportArchiveJson(snapshot, '2026-08-25T12:00:00Z'))

    expect(exported).toMatchObject({
      format: 'frame-index',
      version: 1,
      exportedAt: '2026-08-25T12:00:00Z'
    })
    expect(exported.archive.collections[0].name).toBe('投稿候选')
    expect(exported.archive.cloudConnections[0].accountLabel).toBe('Jo 的百度网盘')
    expect(exported.archive.photoAssets[0].providerFileId).toBe('jpeg-1')
    expect(exported.archive.photoAssets[1].relativePath).toBe('raw/001.ARW')
    expect(exported.archive.photos[0]).toMatchObject({ caption: '雨后“路口”', notes: '投稿时保留暗部' })
    expect(exported.archive.photos[0]).not.toHaveProperty('previewUrl')
    expect(JSON.stringify(snapshot)).toBe(before)
  })

  it('exports only the explicit portable schema and excludes every unknown key variant', () => {
    const malicious = {
      ...snapshot,
      access_token: 'top-level-token',
      Preview_URL: 'https://signed.example/variant',
      'preview-url': 'https://signed.example/punctuation',
      'api--key': 'api-key',
      'private--key': 'private-key',
      'pass-word': 'password',
      tokenCount: 42,
      nested: {
        refreshToken: 'refresh-token',
        client_secret: 'client-secret',
        credentialEnvelope: { encryptedAccessToken: 'ciphertext' },
        safe: [{ provider_file_id: 'provider-file-1', relative_path: 'raw/001.ARW' }]
      },
      rolls: snapshot.rolls.map((roll) => ({ ...roll, secretary: 'unknown extension' })),
      cloudConnections: snapshot.cloudConnections.map((connection) => ({
        ...connection,
        authorizationDate: '2026-08-25'
      })),
      photoAssets: snapshot.photoAssets.map((asset) => ({
        ...asset,
        credentialType: 'unknown extension'
      }))
    } as ArchiveSnapshot

    const exportedText = exportArchiveJson(malicious, '2026-08-25T12:00:00Z')
    const exported = JSON.parse(exportedText)

    expect(exported.archive.photoAssets[1]).toMatchObject({
      providerFileId: 'raw-1',
      relativePath: 'raw/001.ARW',
      sourceStatus: 'active',
      previewStatus: 'ready'
    })
    expect(exported.archive.cloudConnections[0]).toMatchObject({
      provider: 'baidu',
      status: 'connected',
      grantedScopes: ['basic']
    })
    expect(Object.keys(exported.archive.photos[0])).not.toContain('previewUrl')
    expect(exported.archive).not.toHaveProperty('access_token')
    expect(exported.archive).not.toHaveProperty('Preview_URL')
    expect(exported.archive).not.toHaveProperty('preview-url')
    expect(exported.archive).not.toHaveProperty('api--key')
    expect(exported.archive).not.toHaveProperty('private--key')
    expect(exported.archive).not.toHaveProperty('pass-word')
    expect(exported.archive).not.toHaveProperty('tokenCount')
    expect(exported.archive).not.toHaveProperty('nested')
    expect(exported.archive.rolls[0]).not.toHaveProperty('secretary')
    expect(exported.archive.cloudConnections[0]).not.toHaveProperty('authorizationDate')
    expect(exported.archive.photoAssets[0]).not.toHaveProperty('credentialType')
  })
})
