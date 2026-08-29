import type { SyncRun } from '@frame-index/baidu-contracts'
import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SyncReviewDialog } from './SyncReviewDialog'

const syncRun: SyncRun = {
  id: 'sync-1', ownerId: 'jo', rollId: 'roll-1', status: 'planned',
  expiresAt: '2099-08-27T00:00:00.000Z', createdAt: '2026-08-26T00:00:00.000Z', completedAt: null,
  diff: {
    added: [{
      key: '001', displayName: '001', conflict: null,
      assets: [
        { id: 'jpeg-1', name: '001.jpg', path: '/胶片/上海雨夜/001.jpg', mimeType: 'image/jpeg', sizeBytes: 10, modifiedAt: '2026-08-26T00:00:00.000Z', revision: 'r1', webUrl: 'https://pan.baidu.com/disk/main#/index?path=%2F001.jpg', role: 'preview' },
        { id: 'tiff-1', name: '001.tif', path: '/胶片/上海雨夜/001.tif', mimeType: 'image/tiff', sizeBytes: 20, modifiedAt: '2026-08-26T00:00:00.000Z', revision: 'r1', webUrl: null, role: 'master' },
        { id: 'raw-1', name: '001.ARW', path: '/胶片/上海雨夜/001.ARW', mimeType: 'image/x-sony-arw', sizeBytes: 30, modifiedAt: '2026-08-26T00:00:00.000Z', revision: 'r1', webUrl: null, role: 'raw' }
      ]
    }],
    updated: [], restored: [], missingAssetIds: [], conflicts: []
  }
}

describe('SyncReviewDialog', () => {
  it('shows exact logical-photo counts and source asset details before applying', () => {
    render(<SyncReviewDialog syncRun={syncRun} busy={false} onCancel={vi.fn()} onConfirm={vi.fn()} />)

    expect(screen.getByText('新增 1 · 更新 0 · 失联 0 · 冲突 0')).toBeInTheDocument()
    expect(screen.getByText('001 · 3 个源资产')).toBeInTheDocument()
    expect(screen.getByText('JPEG 1 · TIFF 1 · RAW 1')).toBeInTheDocument()
    expect(screen.getByText('001.jpg')).toBeInTheDocument()
    expect(screen.getByText('001.tif')).toBeInTheDocument()
    expect(screen.getByText('001.ARW')).toBeInTheDocument()
  })

  it('disambiguates conflict assets with identical filenames by relative path', () => {
    const conflict = {
      key: 'duplicate', displayName: '重复文件', conflict: 'duplicate-extension' as const,
      assets: [
        { ...syncRun.diff.added[0]!.assets[0]!, id: 'left', name: '001.jpg', path: '/扫描/A/001.jpg' },
        { ...syncRun.diff.added[0]!.assets[0]!, id: 'right', name: '001.jpg', path: '/扫描/B/001.jpg' }
      ]
    }
    render(
      <SyncReviewDialog
        syncRun={{ ...syncRun, diff: { ...syncRun.diff, added: [], conflicts: [conflict] } }}
        busy={false}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />
    )

    expect(screen.getAllByText('001.jpg')).toHaveLength(2)
    expect(screen.getByText('/扫描/A/001.jpg')).toBeInTheDocument()
    expect(screen.getByText('/扫描/B/001.jpg')).toBeInTheDocument()
  })

  it('requires an explicit confirmation and disables both exits while applying', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const view = render(<SyncReviewDialog syncRun={syncRun} busy={false} onCancel={onCancel} onConfirm={onConfirm} />)

    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(onCancel).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('button', { name: '确认并应用同步' }))
    expect(onConfirm).toHaveBeenCalledOnce()

    view.rerender(<SyncReviewDialog syncRun={syncRun} busy onCancel={vi.fn()} onConfirm={onConfirm} />)
    expect(screen.getByRole('button', { name: '正在应用…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled()
  })

  it('traps focus, closes on Escape, and restores focus to the invoking action', async () => {
    const user = userEvent.setup()

    function Harness() {
      const [open, setOpen] = useState(false)
      return <>
        <button type="button" onClick={() => setOpen(true)}>手动同步入口</button>
        {open && <SyncReviewDialog syncRun={syncRun} busy={false} onCancel={() => setOpen(false)} onConfirm={vi.fn()} />}
      </>
    }

    render(<Harness />)
    const opener = screen.getByRole('button', { name: '手动同步入口' })
    await user.click(opener)

    const close = screen.getByRole('button', { name: '关闭同步确认' })
    const confirm = screen.getByRole('button', { name: '确认并应用同步' })
    expect(close).toHaveFocus()
    await user.tab({ shift: true })
    expect(confirm).toHaveFocus()
    await user.tab()
    expect(close).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(opener).toHaveFocus()
  })

  it('makes an expired plan visibly require regeneration and blocks apply', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const onRegenerate = vi.fn()
    render(
      <SyncReviewDialog
        syncRun={{ ...syncRun, expiresAt: '2020-01-01T00:00:00.000Z' }}
        busy={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
        onRegenerate={onRegenerate}
      />
    )

    expect(screen.getByRole('alert')).toHaveTextContent('同步计划已过期')
    await user.click(screen.getByRole('button', { name: '重新生成同步计划' }))
    expect(onRegenerate).toHaveBeenCalledOnce()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('requires regeneration for a failed plan even before its timestamp expires', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const onRegenerate = vi.fn()
    render(
      <SyncReviewDialog
        syncRun={{ ...syncRun, status: 'failed' }}
        busy={false}
        onCancel={vi.fn()}
        onConfirm={onConfirm}
        onRegenerate={onRegenerate}
      />
    )

    expect(screen.getByRole('alert')).toHaveTextContent('重新生成')
    await user.click(screen.getByRole('button', { name: '重新生成同步计划' }))
    expect(onRegenerate).toHaveBeenCalledOnce()
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('disables remote apply and remote cancel with a visible availability reason', () => {
    render(
      <SyncReviewDialog
        syncRun={syncRun}
        busy={false}
        applyDisabled
        cancelDisabled
        blockedReason="当前离线，请联网后重试。"
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />
    )

    expect(screen.getByText('当前离线，请联网后重试。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '确认并应用同步' })).toBeDisabled()
  })
})
