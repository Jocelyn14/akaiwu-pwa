import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Photo, PhotoAsset, Roll } from '../domain/types'
import { PhotoGrid } from './PhotoGrid'

const roll: Roll = {
  id: 'roll-1', ownerId: 'jo', code: 'FI-001', title: 'RAW only', filmStock: 'HP5',
  format: '35mm', iso: 400, shotFrom: '', shotTo: '', location: '', camera: '', lens: '',
  developmentDate: '', developmentProcess: 'B&W', scanDate: '', scanMethod: '', lab: '',
  sourceLocation: '', notes: '', importStatus: 'ready', createdAt: '', updatedAt: '', deletedAt: null
}

const photo: Photo = {
  id: 'photo-1', ownerId: 'jo', rollId: roll.id, frameNumber: '01', originalFilename: '01.ARW',
  previewUrl: '', favorite: false, caption: '', notes: '', position: 1, tagIds: [],
  createdAt: '', updatedAt: '', deletedAt: null
}

const failedAsset: PhotoAsset = {
  id: 'asset-1', ownerId: 'jo', photoId: photo.id, connectionId: 'connection-1', providerFileId: 'raw-1',
  filename: '01.ARW', relativePath: '01.ARW', extension: '.arw', mimeType: 'image/x-sony-arw',
  assetRole: 'raw', sizeBytes: 10, remoteModifiedAt: '', remoteRevision: 'r1', webUrl: null,
  sourceStatus: 'unreadable', previewStatus: 'failed', previewError: 'RAW 解码失败', missingSince: null
}

describe('PhotoGrid preview fallback', () => {
  it('renders a local placeholder for an empty preview while preserving retry details', async () => {
    const user = userEvent.setup()
    const retry = vi.fn().mockResolvedValue(undefined)
    render(
      <PhotoGrid
        photos={[photo]}
        rolls={[roll]}
        assets={[failedAsset]}
        remoteActionsAvailable
        onRetryPreview={retry}
        onFavorite={vi.fn()}
      />
    )

    expect(screen.getByRole('img', { name: '暂无预览 01.ARW' })).toHaveTextContent('暂无预览')
    expect(screen.getByText('RAW 解码失败')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重试预览 01.ARW' }))
    expect(retry).toHaveBeenCalledWith(photo)
  })

  it('switches a failed remote image to the same local placeholder', () => {
    render(
      <PhotoGrid
        photos={[{ ...photo, previewUrl: 'https://signed.example/01.jpg', originalFilename: '01.jpg' }]}
        rolls={[roll]}
        onFavorite={vi.fn()}
      />
    )

    fireEvent.error(screen.getByRole('img', { name: '01.jpg' }))

    expect(screen.getByRole('img', { name: '暂无预览 01.jpg' })).toHaveTextContent('暂无预览')
    expect(screen.queryByRole('img', { name: '01.jpg' })).not.toBeInTheDocument()
  })
})

describe('PhotoGrid details editor', () => {
  it('edits caption and notes accessibly and supports cancel without saving', async () => {
    const user = userEvent.setup()
    const save = vi.fn().mockResolvedValue(undefined)
    render(<PhotoGrid photos={[{ ...photo, caption: '旧说明', notes: '旧备注' }]} rolls={[roll]} onFavorite={vi.fn()} onUpdateDetails={save} />)

    await user.click(screen.getByRole('button', { name: '编辑照片信息 01.ARW' }))
    const caption = screen.getByLabelText('照片说明 01.ARW')
    const notes = screen.getByLabelText('照片备注 01.ARW')
    await user.clear(caption)
    await user.type(caption, '雨夜路口')
    await user.clear(notes)
    await user.type(notes, '投稿候选')
    await user.click(screen.getByRole('button', { name: '保存照片信息 01.ARW' }))
    expect(save).toHaveBeenCalledWith(photo.id, '雨夜路口', '投稿候选')

    await user.click(screen.getByRole('button', { name: '编辑照片信息 01.ARW' }))
    await user.clear(screen.getByLabelText('照片说明 01.ARW'))
    await user.click(screen.getByRole('button', { name: '取消编辑照片信息 01.ARW' }))
    expect(save).toHaveBeenCalledOnce()
    expect(screen.queryByLabelText('照片说明 01.ARW')).not.toBeInTheDocument()
  })
})
