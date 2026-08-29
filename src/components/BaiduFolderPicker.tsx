import type { RemoteFolder } from '@frame-index/baidu-contracts'
import { ChevronRight, Folder, Search, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FolderPage } from '../data/baidu-client'

export type { FolderPage } from '../data/baidu-client'

interface Breadcrumb {
  id: string
  name: string
  path: string
}

interface BaiduFolderPickerProps {
  online: boolean
  loadFolders: (parentId: string, cursor: string | null, signal: AbortSignal) => Promise<FolderPage>
  onSelect: (folder: RemoteFolder) => void
  onClose: () => void
}

const rootBreadcrumb: Breadcrumb = { id: 'root', name: '根目录', path: '/' }
const focusableSelector = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

function mergeUniqueFolders(previous: RemoteFolder[], incoming: RemoteFolder[], replace: boolean): RemoteFolder[] {
  const unique = new Map<string, RemoteFolder>()
  for (const folder of replace ? incoming : [...previous, ...incoming]) {
    if (!unique.has(folder.id)) unique.set(folder.id, folder)
  }
  return [...unique.values()]
}

export function BaiduFolderPicker({ online, loadFolders, onSelect, onClose }: BaiduFolderPickerProps) {
  const [breadcrumbs, setBreadcrumbs] = useState<Breadcrumb[]>([rootBreadcrumb])
  const [folders, setFolders] = useState<RemoteFolder[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const requestSequence = useRef(0)
  const requestController = useRef<AbortController | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const current = breadcrumbs[breadcrumbs.length - 1] ?? rootBreadcrumb
  const normalizedQuery = query.trim().normalize('NFC').toLocaleLowerCase()
  const visibleFolders = normalizedQuery
    ? folders.filter((folder) =>
      `${folder.name}\n${folder.path}`.normalize('NFC').toLocaleLowerCase().includes(normalizedQuery)
    )
    : folders

  const fetchPage = useCallback(async (parentId: string, cursor: string | null) => {
    if (!online) return
    requestController.current?.abort()
    const controller = new AbortController()
    requestController.current = controller
    const requestId = ++requestSequence.current
    setLoading(true)
    setError('')
    try {
      const page = await loadFolders(parentId, cursor, controller.signal)
      if (requestId !== requestSequence.current) return
      setFolders((previous) => mergeUniqueFolders(previous, page.items, cursor === null))
      setNextCursor(page.nextCursor)
    } catch {
      if (controller.signal.aborted || requestId !== requestSequence.current) return
      setError('无法读取文件夹，请重试。')
    } finally {
      if (requestController.current === controller) requestController.current = null
      if (!controller.signal.aborted && requestId === requestSequence.current) setLoading(false)
    }
  }, [loadFolders, online])

  useEffect(() => {
    closeButtonRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!online) {
      requestController.current?.abort()
      requestController.current = null
      requestSequence.current += 1
      setLoading(false)
      return
    }
    void fetchPage(current.id, null)
    return () => {
      requestController.current?.abort()
      requestController.current = null
      requestSequence.current += 1
    }
  }, [current.id, fetchPage, online])

  function handleDialogKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = [...(dialogRef.current?.querySelectorAll<HTMLElement>(focusableSelector) ?? [])]
    if (focusable.length === 0) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first?.focus()
    }
  }

  function enterFolder(folder: RemoteFolder) {
    setQuery('')
    setFolders([])
    setNextCursor(null)
    setBreadcrumbs((previous) => [...previous, folder])
  }

  function openBreadcrumb(index: number) {
    if (index === breadcrumbs.length - 1) return
    setQuery('')
    setFolders([])
    setNextCursor(null)
    setBreadcrumbs((previous) => previous.slice(0, index + 1))
  }

  return (
    <div className="folder-picker-backdrop">
      <section ref={dialogRef} className="baidu-folder-picker" role="dialog" aria-modal="true" aria-labelledby="folder-picker-title" onKeyDown={handleDialogKeyDown}>
        <header>
          <div>
            <p className="eyebrow">BAIDU NETDISK / DIRECTORY INDEX</p>
            <h2 id="folder-picker-title">选择胶卷文件夹</h2>
          </div>
          <button ref={closeButtonRef} className="icon-button" type="button" aria-label="关闭文件夹选择器" onClick={onClose}><X /></button>
        </header>

        <nav className="folder-breadcrumbs" aria-label="文件夹路径">
          <ol>
            {breadcrumbs.map((breadcrumb, index) => (
              <li key={`${breadcrumb.id}-${index}`}>
                {index > 0 && <ChevronRight size={14} aria-hidden="true" />}
                <button
                  type="button"
                  aria-current={index === breadcrumbs.length - 1 ? 'page' : undefined}
                  onClick={() => openBreadcrumb(index)}
                >{breadcrumb.name}</button>
              </li>
            ))}
          </ol>
          <label className="folder-search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              aria-label="搜索当前目录"
              placeholder="搜索当前目录"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        </nav>

        <div className="folder-picker-body">
          {!online ? (
            <div className="folder-picker-message remote-unavailable" role="status">目录浏览需要联网。</div>
          ) : error ? (
            <div className="folder-picker-message">
              <p role="alert">{error}</p>
              <button className="secondary-action compact" type="button" onClick={() => void fetchPage(current.id, null)}>重试</button>
            </div>
          ) : (
            <>
              {loading && folders.length === 0 && <p className="folder-picker-message" role="status">正在读取文件夹…</p>}
              {!loading && folders.length === 0 && <p className="folder-picker-message">这个文件夹中没有子文件夹。</p>}
              {!loading && folders.length > 0 && visibleFolders.length === 0 && (
                <p className="folder-picker-message">当前已加载的文件夹中没有匹配项。</p>
              )}
              {visibleFolders.length > 0 && (
                <ul className="folder-list" aria-label={`${current.path} 中的文件夹`}>
                  {visibleFolders.map((folder) => (
                    <li key={folder.id}>
                      <button className="folder-open-button" type="button" disabled={!online || loading} aria-label={`打开文件夹 ${folder.name}`} onClick={() => enterFolder(folder)}>
                        <Folder size={18} aria-hidden="true" />
                        <span><strong>{folder.name}</strong><small>{folder.path}</small></span>
                        <ChevronRight size={17} aria-hidden="true" />
                      </button>
                      <button className="secondary-action compact" type="button" disabled={!online || loading} aria-label={`选择文件夹 ${folder.name}`} onClick={() => onSelect(folder)}>选择</button>
                    </li>
                  ))}
                </ul>
              )}
              {nextCursor && (
                <button className="folder-load-more" type="button" disabled={!online || loading} onClick={() => void fetchPage(current.id, nextCursor)}>
                  {loading ? '正在加载…' : '加载更多'}
                </button>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  )
}
