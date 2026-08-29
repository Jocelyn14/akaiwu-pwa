import type { RemoteFolder } from '@frame-index/baidu-contracts'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { BaiduFolderPicker, type FolderPage } from './BaiduFolderPicker'

const film: RemoteFolder = { id: 'film', name: '胶片', path: '/胶片', webUrl: null }
const shanghai: RemoteFolder = { id: 'shanghai', name: '上海雨夜', path: '/胶片/上海雨夜', webUrl: null }

describe('BaiduFolderPicker', () => {
  it('loads folders, navigates with native breadcrumb buttons, and selects a folder', async () => {
    const user = userEvent.setup()
    const loadFolders = vi.fn<(parentId: string, cursor: string | null, signal: AbortSignal) => Promise<FolderPage>>()
      .mockResolvedValueOnce({ items: [film], nextCursor: null })
      .mockResolvedValueOnce({ items: [shanghai], nextCursor: null })
      .mockResolvedValueOnce({ items: [film], nextCursor: null })
      .mockResolvedValueOnce({ items: [shanghai], nextCursor: null })
    const onSelect = vi.fn()
    render(<BaiduFolderPicker online loadFolders={loadFolders} onSelect={onSelect} onClose={vi.fn()} />)

    expect(screen.getByRole('button', { name: '关闭文件夹选择器' })).toHaveFocus()
    expect(await screen.findByRole('button', { name: '打开文件夹 胶片' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '打开文件夹 胶片' }))
    expect(await screen.findByRole('button', { name: '选择文件夹 上海雨夜' })).toBeEnabled()
    expect(screen.getByRole('navigation', { name: '文件夹路径' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '根目录' }))
    expect(await screen.findByRole('button', { name: '打开文件夹 胶片' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: '打开文件夹 胶片' }))
    await user.click(await screen.findByRole('button', { name: '选择文件夹 上海雨夜' }))
    expect(onSelect).toHaveBeenCalledWith(shanghai)
  })

  it('appends a paginated page with 加载更多', async () => {
    const user = userEvent.setup()
    const second: RemoteFolder = { id: 'second', name: '第二页', path: '/第二页', webUrl: null }
    const duplicateSecond = { ...second, name: '第二页重复项' }
    const loadFolders = vi.fn<(parentId: string, cursor: string | null, signal: AbortSignal) => Promise<FolderPage>>()
      .mockResolvedValueOnce({ items: [film, film], nextCursor: 'page-2' })
      .mockResolvedValueOnce({ items: [film, second, duplicateSecond], nextCursor: null })
    render(<BaiduFolderPicker online loadFolders={loadFolders} onSelect={vi.fn()} onClose={vi.fn()} />)

    await user.click(await screen.findByRole('button', { name: '加载更多' }))
    expect(await screen.findByText('第二页')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '打开文件夹 胶片' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: '打开文件夹 第二页' })).toHaveLength(1)
    expect(loadFolders).toHaveBeenLastCalledWith('root', 'page-2', expect.any(AbortSignal))
    expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument()
  })

  it('filters the loaded folders by name or path and clears the query on navigation', async () => {
    const user = userEvent.setup()
    const archive: RemoteFolder = { id: 'archive', name: '法国胶卷', path: '/摄影/法国胶卷', webUrl: null }
    const loadFolders = vi.fn<(parentId: string, cursor: string | null, signal: AbortSignal) => Promise<FolderPage>>()
      .mockResolvedValueOnce({ items: [film, archive], nextCursor: null })
      .mockResolvedValueOnce({ items: [shanghai], nextCursor: null })
    render(<BaiduFolderPicker online loadFolders={loadFolders} onSelect={vi.fn()} onClose={vi.fn()} />)

    const search = await screen.findByRole('searchbox', { name: '搜索当前目录' })
    await user.type(search, '法国')
    expect(screen.getByRole('button', { name: '打开文件夹 法国胶卷' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '打开文件夹 胶片' })).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, '/摄影')
    expect(screen.getByRole('button', { name: '打开文件夹 法国胶卷' })).toBeInTheDocument()
    await user.clear(search)
    await user.click(screen.getByRole('button', { name: '打开文件夹 胶片' }))
    expect(await screen.findByRole('searchbox', { name: '搜索当前目录' })).toHaveValue('')
  })

  it('shows loading and recoverable errors instead of an empty folder', async () => {
    const user = userEvent.setup()
    let rejectLoad: (error: Error) => void = () => undefined
    const loadFolders = vi.fn<(parentId: string, cursor: string | null, signal: AbortSignal) => Promise<FolderPage>>()
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectLoad = reject }))
      .mockResolvedValueOnce({ items: [film], nextCursor: null })
    render(<BaiduFolderPicker online loadFolders={loadFolders} onSelect={vi.fn()} onClose={vi.fn()} />)

    expect(screen.getByRole('status')).toHaveTextContent('正在读取文件夹…')
    rejectLoad(new Error('private provider detail'))
    expect(await screen.findByRole('alert')).toHaveTextContent('无法读取文件夹，请重试。')
    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('胶片')).toBeInTheDocument()
  })

  it('does not browse while offline and disables remote controls', async () => {
    const loadFolders = vi.fn<(parentId: string, cursor: string | null, signal: AbortSignal) => Promise<FolderPage>>()
    render(<BaiduFolderPicker online={false} loadFolders={loadFolders} onSelect={vi.fn()} onClose={vi.fn()} />)

    expect(screen.getByText('目录浏览需要联网。')).toBeInTheDocument()
    await waitFor(() => expect(loadFolders).not.toHaveBeenCalled())
  })

  it('traps focus inside the modal and closes with Escape', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<BaiduFolderPicker online loadFolders={vi.fn().mockResolvedValue({ items: [film], nextCursor: null })} onSelect={vi.fn()} onClose={onClose} />)

    const close = screen.getByRole('button', { name: '关闭文件夹选择器' })
    const select = await screen.findByRole('button', { name: '选择文件夹 胶片' })
    select.focus()
    await user.tab()
    expect(close).toHaveFocus()
    await user.tab({ shift: true })
    expect(select).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('aborts folder requests on navigation, offline transitions, and unmount', async () => {
    const signals: AbortSignal[] = []
    const loadFolders = vi.fn<(parentId: string, cursor: string | null, signal: AbortSignal) => Promise<FolderPage>>()
      .mockImplementation((_parentId, _cursor, signal) => {
        signals.push(signal)
        if (signals.length === 1) return Promise.resolve({ items: [film], nextCursor: null })
        return new Promise(() => undefined)
      })
    const view = render(<BaiduFolderPicker online loadFolders={loadFolders} onSelect={vi.fn()} onClose={vi.fn()} />)
    const user = userEvent.setup()

    await user.click(await screen.findByRole('button', { name: '打开文件夹 胶片' }))
    await waitFor(() => expect(signals).toHaveLength(2))
    await user.click(screen.getByRole('button', { name: '根目录' }))
    expect(signals[1]?.aborted).toBe(true)
    await waitFor(() => expect(signals).toHaveLength(3))

    view.rerender(<BaiduFolderPicker online={false} loadFolders={loadFolders} onSelect={vi.fn()} onClose={vi.fn()} />)
    expect(signals[2]?.aborted).toBe(true)
    view.rerender(<BaiduFolderPicker online loadFolders={loadFolders} onSelect={vi.fn()} onClose={vi.fn()} />)
    await waitFor(() => expect(signals).toHaveLength(4))
    view.unmount()
    expect(signals[3]?.aborted).toBe(true)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
