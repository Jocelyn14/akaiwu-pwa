import type { RemoteFolder } from '@frame-index/baidu-contracts'
import { Cloud, Download, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ArchiveSnapshot, Roll } from '../domain/types'
import type { BaiduAuthorization, FolderPage } from '../data/baidu-client'
import { BaiduConnectionCard } from './BaiduConnectionCard'
import type { BaiduConnectionState } from './BaiduConnectionCard'
import { BaiduFolderPicker } from './BaiduFolderPicker'

export interface BaiduSettingsState {
  connectionState: BaiduConnectionState
  online: boolean
  busy: boolean
  error: string
  onConnect: () => void | BaiduAuthorization | Promise<void | BaiduAuthorization>
  onCompleteAuthorization?: (code: string, state: string) => void | Promise<void>
  onDisconnect: () => void | Promise<void>
  onRetryConnection: () => void
  loadFolders: (parentId: string, cursor: string | null, signal: AbortSignal) => Promise<FolderPage>
  onSelectFolder: (folder: RemoteFolder) => void
}

interface SettingsViewProps {
  snapshot: ArchiveSnapshot
  onExportArchive: () => void
  onRestoreRoll: (roll: Roll) => Promise<void>
  onSignOut?: () => Promise<void>
  baidu?: BaiduSettingsState
}

export function SettingsView({ snapshot, onExportArchive, onRestoreRoll, onSignOut, baidu }: SettingsViewProps) {
  const [folderPickerOpen, setFolderPickerOpen] = useState(false)
  const folderPickerTriggerRef = useRef<HTMLButtonElement>(null)
  const restoreFolderPickerFocus = useRef(false)
  const deletedRolls = snapshot.rolls
    .filter((roll) => roll.deletedAt)
    .sort((left, right) => (right.deletedAt ?? '').localeCompare(left.deletedAt ?? ''))

  useEffect(() => {
    if (!folderPickerOpen && restoreFolderPickerFocus.current) {
      restoreFolderPickerFocus.current = false
      folderPickerTriggerRef.current?.focus()
    }
  }, [folderPickerOpen])

  function closeFolderPicker() {
    restoreFolderPickerFocus.current = true
    setFolderPickerOpen(false)
  }

  return (
    <div className="settings-grid">
      <section className="settings-card">
        <p className="eyebrow">PORTABLE METADATA</p>
        <h2>完整元数据</h2>
        <p>导出胶卷、照片、标签、投稿候选夹与网盘来源路径。预览图、令牌、密钥和凭据不会写入 JSON。</p>
        <button className="primary-action" type="button" onClick={onExportArchive}>
          <Download size={15} /> 导出完整 JSON
        </button>
      </section>

      <section className="settings-card">
        <p className="eyebrow">30-DAY RETENTION</p>
        <h2><Trash2 size={22} /> 回收站</h2>
        {deletedRolls.length ? (
          <div className="trash-list">
            {deletedRolls.map((roll) => (
              <article key={roll.id}>
                <div><strong>{roll.title}</strong><span>{roll.code} · 删除于 {roll.deletedAt?.slice(0, 10)}</span></div>
                <button className="secondary-action compact" type="button" aria-label={`恢复 ${roll.title}`} onClick={() => void onRestoreRoll(roll)}>
                  <RotateCcw size={14} /> 恢复
                </button>
              </article>
            ))}
          </div>
        ) : <p className="muted-copy">回收站为空。删除的胶卷和照片会在 30 天后永久清理。</p>}
      </section>

      {baidu ? (
        <BaiduConnectionCard
          state={baidu.connectionState}
          online={baidu.online}
          busy={baidu.busy}
          error={baidu.error}
          onConnect={baidu.onConnect}
          onCompleteAuthorization={baidu.onCompleteAuthorization}
          onDisconnect={baidu.onDisconnect}
          onChooseFolder={() => setFolderPickerOpen(true)}
          onRetry={baidu.onRetryConnection}
          chooseFolderButtonRef={folderPickerTriggerRef}
        />
      ) : (
        <section className="settings-card baidu-connection-card" aria-labelledby="local-baidu-title">
          <p className="eyebrow">REMOTE SOURCE / BAIDU</p>
          <h2 id="local-baidu-title"><Cloud size={22} /> 百度网盘</h2>
          <p>连接百度网盘需要启用私人云端档案</p>
        </section>
      )}

      <section className="settings-card connection-card">
        <p className="eyebrow">SYNC POLICY</p>
        <h2>预览与元数据同步</h2>
        <p>仅同步最长边约 2048px 的 JPEG 预览和档案字段；扫描原片始终留在你记录的位置。</p>
        {onSignOut && <button className="secondary-action" type="button" onClick={() => void onSignOut()}>退出当前账户</button>}
      </section>

      {baidu && folderPickerOpen && (
        <BaiduFolderPicker
          online={baidu.online}
          loadFolders={baidu.loadFolders}
          onSelect={(folder) => {
            baidu.onSelectFolder(folder)
            closeFolderPicker()
          }}
          onClose={closeFolderPicker}
        />
      )}
    </div>
  )
}
