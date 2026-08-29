import type { AssetGroup, SyncRun } from '@frame-index/baidu-contracts'
import { AlertTriangle, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

interface SyncReviewDialogProps {
  syncRun: SyncRun
  busy: boolean
  error?: string
  applyDisabled?: boolean
  cancelDisabled?: boolean
  blockedReason?: string
  operation?: 'apply' | 'cancel' | 'regenerate'
  onCancel: () => void
  onConfirm: () => void
  onRegenerate?: () => void
}

const focusableSelector = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

function DiffGroup({ label, groups, showPaths = false }: { label: string; groups: readonly AssetGroup[]; showPaths?: boolean }) {
  if (!groups.length) return null
  return (
    <section className="sync-diff-section">
      <h3>{label}</h3>
      <ul>
        {groups.map((group) => (
          <li key={`${label}-${group.key}`}>
            <strong>{group.displayName} · {group.assets.length} 个源资产</strong>
            <ul className="sync-asset-list">
              {group.assets.map((asset) => <li key={asset.id}><span>{asset.name}{showPaths && <small>{asset.path}</small>}</span><small>{asset.role.toUpperCase()}</small></li>)}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  )
}

function formatCounts(run: SyncRun): string {
  const counts = new Map<string, number>()
  const groups = [...run.diff.added, ...run.diff.updated, ...run.diff.restored, ...run.diff.conflicts]
  for (const asset of groups.flatMap((group) => group.assets)) {
    const extension = asset.name.split('.').pop()?.toLowerCase() ?? ''
    const label = ['jpg', 'jpeg'].includes(extension)
      ? 'JPEG'
      : ['tif', 'tiff'].includes(extension)
        ? 'TIFF'
        : asset.role === 'raw'
          ? 'RAW'
          : extension.toUpperCase() || '其他'
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  const preferred = ['JPEG', 'TIFF', 'RAW']
  return [...counts.entries()]
    .sort(([left], [right]) => {
      const leftIndex = preferred.indexOf(left)
      const rightIndex = preferred.indexOf(right)
      if (leftIndex >= 0 || rightIndex >= 0) return (leftIndex < 0 ? preferred.length : leftIndex) - (rightIndex < 0 ? preferred.length : rightIndex)
      return left.localeCompare(right)
    })
    .map(([label, count]) => `${label} ${count}`)
    .join(' · ')
}

export function SyncReviewDialog({
  syncRun,
  busy,
  error = '',
  applyDisabled = false,
  cancelDisabled = false,
  blockedReason = '',
  operation = 'apply',
  onCancel,
  onConfirm,
  onRegenerate
}: SyncReviewDialogProps) {
  const { diff } = syncRun
  const formats = formatCounts(syncRun)
  const dialogRef = useRef<HTMLElement>(null)
  const cancelRef = useRef(onCancel)
  const cancelAvailableRef = useRef(false)
  const [clock, setClock] = useState(() => Date.now())
  const expiresAt = Date.parse(syncRun.expiresAt)
  const expired = !Number.isFinite(expiresAt) || expiresAt <= clock
  const requiresRegeneration = expired || syncRun.status === 'expired' || syncRun.status === 'failed'
  const cancelAvailable = !busy && !cancelDisabled
  cancelRef.current = onCancel
  cancelAvailableRef.current = cancelAvailable

  useEffect(() => {
    const delay = expiresAt - Date.now()
    if (!Number.isFinite(delay) || delay <= 0) {
      setClock(Date.now())
      return
    }
    const timer = window.setTimeout(
      () => setClock(Date.now()),
      Math.min(delay, 2_147_483_647)
    )
    return () => window.clearTimeout(timer)
  }, [expiresAt, syncRun.id])

  useEffect(() => {
    const priorFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = dialogRef.current

    function focusFirst() {
      const focusable = dialog?.querySelector<HTMLElement>(focusableSelector)
      ;(focusable ?? dialog)?.focus()
    }

    function handleFocus(event: FocusEvent) {
      if (dialog && event.target instanceof Node && !dialog.contains(event.target)) focusFirst()
    }

    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (cancelAvailableRef.current) cancelRef.current()
        return
      }
      if (event.key !== 'Tab' || !dialog) return
      const focusable = [...dialog.querySelectorAll<HTMLElement>(focusableSelector)]
      if (focusable.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }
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

    focusFirst()
    document.addEventListener('focusin', handleFocus)
    document.addEventListener('keydown', handleKey, true)
    return () => {
      document.removeEventListener('focusin', handleFocus)
      document.removeEventListener('keydown', handleKey, true)
      if (priorFocus?.isConnected) priorFocus.focus()
    }
  }, [])

  const primaryLabel = busy
    ? operation === 'regenerate' ? '正在重新生成…' : operation === 'cancel' ? '正在取消…' : '正在应用…'
    : requiresRegeneration ? '重新生成同步计划' : '确认并应用同步'
  const primaryDisabled = busy || applyDisabled || (requiresRegeneration && !onRegenerate)
  const primaryAction = requiresRegeneration ? onRegenerate : onConfirm

  return (
    <div className="dialog-backdrop sync-review-backdrop">
      <section ref={dialogRef} className="sync-review-dialog" role="dialog" aria-modal="true" aria-labelledby="sync-review-title" tabIndex={-1}>
        <header>
          <div><p className="eyebrow">REMOTE SOURCE / SYNC PLAN</p><h2 id="sync-review-title">确认同步变更</h2></div>
          <button className="icon-button" type="button" aria-label="关闭同步确认" disabled={!cancelAvailable} onClick={onCancel}><X /></button>
        </header>
        <div className="sync-review-body">
          <p className="sync-counts">新增 {diff.added.length} · 更新 {diff.updated.length} · 失联 {diff.missingAssetIds.length} · 冲突 {diff.conflicts.length}</p>
          {formats && <p className="sync-format-counts">{formats}</p>}
          {diff.restored.length > 0 && <p className="sync-restored">恢复 {diff.restored.length}</p>}
          <p className="sync-review-note">确认前不会改动胶卷、收藏、标签或源文件。</p>
          {blockedReason && <p className="remote-unavailable" role="status">{blockedReason}</p>}
          {requiresRegeneration && <p className="field-error" role="alert">{syncRun.status === 'failed' ? '上次同步计划未完成，请重新生成后再确认。' : '同步计划已过期，请重新生成后再确认。'}</p>}
          <DiffGroup label="新增" groups={diff.added} />
          <DiffGroup label="更新" groups={diff.updated} />
          <DiffGroup label="恢复" groups={diff.restored} />
          <DiffGroup label="冲突" groups={diff.conflicts} showPaths />
          {diff.missingAssetIds.length > 0 && (
            <section className="sync-diff-section missing"><h3>失联资产</h3><p><AlertTriangle size={15} /> {diff.missingAssetIds.length} 个资产将标记为失联，缓存与个人标记保留。</p></section>
          )}
          {error && <p className="field-error" role="alert">{error}</p>}
        </div>
        <footer>
          <button className="secondary-action" type="button" disabled={!cancelAvailable} onClick={onCancel}>{busy && operation === 'cancel' ? '正在取消…' : '取消'}</button>
          <button className="primary-action" type="button" disabled={primaryDisabled} onClick={primaryAction}>{primaryLabel}</button>
        </footer>
      </section>
    </div>
  )
}
