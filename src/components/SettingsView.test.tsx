import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { ArchiveSnapshot } from '../domain/types'
import { SettingsView } from './SettingsView'

const snapshot: ArchiveSnapshot = {
  rolls: [], photos: [], tags: [], collections: [], cloudConnections: [],
  rollSources: [], photoAssets: [], syncRuns: []
}

describe('SettingsView Baidu boundary', () => {
  it('explains local mode instead of presenting a broken connection action', () => {
    render(<SettingsView snapshot={snapshot} onExportArchive={vi.fn()} onRestoreRoll={vi.fn()} />)

    expect(screen.getByText('连接百度网盘需要启用私人云端档案')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '连接百度网盘' })).not.toBeInTheDocument()
  })

  it('restores focus to the folder picker trigger after the modal closes', async () => {
    const user = userEvent.setup()
    render(<SettingsView
      snapshot={snapshot}
      onExportArchive={vi.fn()}
      onRestoreRoll={vi.fn()}
      baidu={{
        connectionState: {
          status: 'connected',
          connection: {
            id: 'connection-1', ownerId: 'jo', provider: 'baidu', accountLabel: 'Jo 的网盘',
            status: 'connected', grantedScopes: [], lastSyncedAt: null,
            createdAt: '2026-08-26T00:00:00.000Z', updatedAt: '2026-08-26T00:00:00.000Z'
          }
        },
        online: true,
        busy: false,
        error: '',
        onConnect: vi.fn(),
        onDisconnect: vi.fn(),
        onRetryConnection: vi.fn(),
        loadFolders: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
        onSelectFolder: vi.fn()
      }}
    />)

    const trigger = screen.getByRole('button', { name: '选择胶卷文件夹' })
    await user.click(trigger)
    expect(screen.getByRole('button', { name: '关闭文件夹选择器' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })
})
