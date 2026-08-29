import type { CloudConnection } from '@frame-index/baidu-contracts'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { BaiduConnectionCard } from './BaiduConnectionCard'

const connected: CloudConnection = {
  id: 'connection-1', ownerId: 'jo', provider: 'baidu', accountLabel: 'Jo 的百度网盘',
  status: 'connected', grantedScopes: ['netdisk'], lastSyncedAt: '2026-08-26T00:00:00.000Z',
  createdAt: '2026-08-25T00:00:00.000Z', updatedAt: '2026-08-26T00:00:00.000Z'
}

describe('BaiduConnectionCard', () => {
  it('starts a connection from the disconnected state', async () => {
    const user = userEvent.setup()
    const onConnect = vi.fn()
    render(<BaiduConnectionCard state={{ status: 'disconnected', connection: null }} online onConnect={onConnect} onDisconnect={vi.fn()} onChooseFolder={vi.fn()} onRetry={vi.fn()} />)

    expect(screen.getByText('尚未连接')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '连接百度网盘' }))
    expect(onConnect).toHaveBeenCalledOnce()
  })

  it('keeps the OOB code entry visible in the card after opening Baidu authorization', async () => {
    const user = userEvent.setup()
    const openAuthorization = vi.spyOn(window, 'open').mockImplementation(() => null)
    const onConnect = vi.fn().mockResolvedValue({
      authorizeUrl: 'https://openapi.baidu.com/oauth/2.0/authorize',
      flow: 'manual' as const,
      state: 'one-time-state'
    })
    const onCompleteAuthorization = vi.fn().mockResolvedValue(undefined)
    render(
      <BaiduConnectionCard
        state={{ status: 'disconnected', connection: null }}
        online
        onConnect={onConnect}
        onCompleteAuthorization={onCompleteAuthorization}
        onDisconnect={vi.fn()}
        onChooseFolder={vi.fn()}
        onRetry={vi.fn()}
      />
    )

    await user.click(screen.getByRole('button', { name: '连接百度网盘' }))

    expect(openAuthorization).toHaveBeenCalledWith(
      'https://openapi.baidu.com/oauth/2.0/authorize',
      '_blank',
      'noopener,noreferrer'
    )
    const codeInput = await screen.findByRole('textbox', { name: '百度授权码' })
    await user.type(codeInput, ' pasted-code ')
    await user.click(screen.getByRole('button', { name: '完成连接' }))
    expect(onCompleteAuthorization).toHaveBeenCalledWith('pasted-code', 'one-time-state')
  })

  it('shows the account and offers folder browsing when connected', () => {
    render(<BaiduConnectionCard state={{ status: 'connected', connection: connected }} online onConnect={vi.fn()} onDisconnect={vi.fn()} onChooseFolder={vi.fn()} onRetry={vi.fn()} />)

    expect(screen.getByText('Jo 的百度网盘')).toBeInTheDocument()
    expect(screen.getByText('最近同步 2026-08-26')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '选择胶卷文件夹' })).toBeEnabled()
  })

  it('offers reauthorization without enabling folder browsing', () => {
    render(<BaiduConnectionCard state={{ status: 'needs_reauth', connection: { ...connected, status: 'needs_reauth' } }} online onConnect={vi.fn()} onDisconnect={vi.fn()} onChooseFolder={vi.fn()} onRetry={vi.fn()} />)

    expect(screen.getByRole('button', { name: '重新授权' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: '选择胶卷文件夹' })).not.toBeInTheDocument()
  })

  it('requires an explicit confirmation before disconnecting', async () => {
    const user = userEvent.setup()
    const onDisconnect = vi.fn()
    render(<BaiduConnectionCard state={{ status: 'connected', connection: connected }} online onConnect={vi.fn()} onDisconnect={onDisconnect} onChooseFolder={vi.fn()} onRetry={vi.fn()} />)

    const trigger = screen.getByRole('button', { name: '断开连接' })
    await user.click(trigger)
    expect(screen.getByText('断开后仍会保留档案和缓存缩略图。')).toBeInTheDocument()
    expect(onDisconnect).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '确认断开' })).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: '取消' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: '断开连接' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: '断开连接' }))
    await user.click(screen.getByRole('button', { name: '确认断开' }))
    expect(onDisconnect).toHaveBeenCalledOnce()
    expect(screen.queryByText('断开后仍会保留档案和缓存缩略图。')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '断开连接' })).toHaveFocus()
  })

  it('keeps loading and refresh errors distinct from disconnected actions', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    const { rerender } = render(
      <BaiduConnectionCard state={{ status: 'loading', connection: null }} online onConnect={vi.fn()} onDisconnect={vi.fn()} onChooseFolder={vi.fn()} onRetry={onRetry} />
    )

    expect(screen.getByText('正在读取百度网盘连接状态…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /连接百度网盘|重新授权/ })).not.toBeInTheDocument()

    rerender(
      <BaiduConnectionCard state={{ status: 'error', connection: connected, message: '无法读取连接状态。' }} online onConnect={vi.fn()} onDisconnect={vi.fn()} onChooseFolder={vi.fn()} onRetry={onRetry} />
    )
    expect(screen.getByText('Jo 的百度网盘')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('无法读取连接状态。')
    expect(screen.queryByRole('button', { name: /连接百度网盘|重新授权/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重试连接状态' }))
    expect(onRetry).toHaveBeenCalledOnce()
  })

  it('disables every remote action while offline and explains why', () => {
    const view = render(<BaiduConnectionCard state={{ status: 'connected', connection: connected }} online={false} onConnect={vi.fn()} onDisconnect={vi.fn()} onChooseFolder={vi.fn()} onRetry={vi.fn()} />)

    expect(screen.getByText('需要联网')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '选择胶卷文件夹' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '断开连接' })).toBeDisabled()

    view.rerender(<BaiduConnectionCard state={{ status: 'disconnected', connection: null }} online={false} onConnect={vi.fn()} onDisconnect={vi.fn()} onChooseFolder={vi.fn()} onRetry={vi.fn()} />)
    expect(screen.getByRole('button', { name: '连接百度网盘' })).toBeDisabled()
  })
})
