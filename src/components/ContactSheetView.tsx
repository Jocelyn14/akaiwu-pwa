import type { Ref } from 'react'
import type { ArchiveSnapshot, Photo, Roll } from '../domain/types'
import { Cloud, ExternalLink, RefreshCw } from 'lucide-react'
import { safeWebUrl } from '../domain/safe-web-url'
import { PhotoGrid } from './PhotoGrid'

interface ContactSheetViewProps {
  roll: Roll
  snapshot: ArchiveSnapshot
  onFavorite: (photo: Photo) => Promise<void>
  onUpdateDetails: (photoId: string, caption: string, notes: string) => Promise<void>
  onCreateAndAssignTag: (photoId: string, name: string) => Promise<void>
  onToggleTag: (photoId: string, tagId: string, selected: boolean) => Promise<void>
  online: boolean
  connectionStatus: 'connected' | 'needs_reauth' | 'loading' | 'error' | 'disconnected' | 'unavailable'
  syncBusy: boolean
  onManualSync: (roll: Roll) => Promise<void>
  manualSyncButtonRef?: Ref<HTMLButtonElement>
  onRetryPreview: (photo: Photo) => Promise<void>
}

export function ContactSheetView({
  roll,
  snapshot,
  onFavorite,
  onUpdateDetails,
  onCreateAndAssignTag,
  onToggleTag,
  online,
  connectionStatus,
  syncBusy,
  onManualSync,
  manualSyncButtonRef,
  onRetryPreview
}: ContactSheetViewProps) {
  const photos = snapshot.photos
    .filter((photo) => photo.rollId === roll.id && !photo.deletedAt)
    .sort((left, right) => left.position - right.position)
  const source = snapshot.rollSources.find((item) => item.rollId === roll.id)
  const folderWebUrl = safeWebUrl(source?.folderWebUrl ?? null)
  const remoteActionsAvailable = Boolean(online && connectionStatus === 'connected' && source)
  const connectionMessage = !online
    ? '需要联网'
    : connectionStatus === 'needs_reauth'
      ? '需要重新授权'
      : connectionStatus === 'loading'
        ? '正在确认连接…'
        : connectionStatus !== 'connected'
          ? '远程服务不可用'
          : source?.syncStatus === 'error'
            ? '上次同步未完成'
            : ''

  return (
    <>
      {source && (
        <section className="roll-source" aria-label="胶卷来源">
          <div className="source-identity"><span className="provider-badge"><Cloud size={13} /> 百度网盘</span><strong>{source.folderPath}</strong></div>
          <div className="source-sync-state">
            <span>最近同步</span>
            <strong>{source.lastSyncedAt ? new Date(source.lastSyncedAt).toLocaleString('zh-CN') : '尚未完成'}</strong>
            {connectionMessage && <small className="source-error">{connectionMessage}</small>}
          </div>
          <div className="source-actions">
            {remoteActionsAvailable && folderWebUrl ? (
              <a className="secondary-action compact" href={folderWebUrl} target="_blank" rel="noreferrer noopener"><ExternalLink size={14} /> 在百度网盘打开</a>
            ) : (
              <button className="secondary-action compact" type="button" disabled><ExternalLink size={14} /> 在百度网盘打开</button>
            )}
            <button ref={manualSyncButtonRef} data-roll-id={roll.id} className="secondary-action compact" type="button" disabled={!remoteActionsAvailable || syncBusy} onClick={() => void onManualSync(roll)}>
              <RefreshCw size={14} /> {syncBusy ? '正在检查…' : '手动同步'}
            </button>
          </div>
        </section>
      )}
      <section className="roll-ledger">
        <div><span>胶片</span><strong>{roll.filmStock}</strong></div>
        <div><span>拍摄</span><strong>{[roll.shotFrom, roll.location].filter(Boolean).join(' · ') || '未记录'}</strong></div>
        <div><span>冲洗</span><strong>{[roll.developmentProcess, roll.developmentDate].filter(Boolean).join(' · ') || '未记录'}</strong></div>
        <div><span>扫描</span><strong>{[roll.scanMethod, roll.scanDate].filter(Boolean).join(' · ') || '未记录'}</strong></div>
        <div><span>原片</span><strong>{roll.sourceLocation || '未记录'}</strong></div>
      </section>
      <PhotoGrid
        photos={photos}
        rolls={[roll]}
        tags={snapshot.tags}
        assets={snapshot.photoAssets.filter((asset) => photos.some((photo) => photo.id === asset.photoId))}
        remoteActionsAvailable={remoteActionsAvailable}
        onRetryPreview={onRetryPreview}
        onFavorite={onFavorite}
        onUpdateDetails={onUpdateDetails}
        onCreateAndAssignTag={onCreateAndAssignTag}
        onToggleTag={onToggleTag}
      />
    </>
  )
}
