import type { CloudConnection } from '@frame-index/baidu-contracts'
import { Cloud, FolderOpen, Link, Unlink } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { BaiduAuthorization } from '../data/baidu-client'

export type BaiduConnectionState =
  | { status: 'loading'; connection: CloudConnection | null }
  | { status: 'error'; connection: CloudConnection | null; message: string }
  | { status: 'disconnected'; connection: null }
  | { status: 'connected'; connection: CloudConnection }
  | { status: 'needs_reauth'; connection: CloudConnection }

interface BaiduConnectionCardProps {
  state: BaiduConnectionState
  online: boolean
  busy?: boolean
  error?: string
  onConnect: () => void | BaiduAuthorization | Promise<void | BaiduAuthorization>
  onCompleteAuthorization?: (code: string, state: string) => void | Promise<void>
  onDisconnect: () => void | Promise<void>
  onChooseFolder: () => void
  onRetry: () => void
  chooseFolderButtonRef?: RefObject<HTMLButtonElement | null>
}

export function BaiduConnectionCard({
  state,
  online,
  busy = false,
  error,
  onConnect,
  onCompleteAuthorization,
  onDisconnect,
  onChooseFolder,
  onRetry,
  chooseFolderButtonRef
}: BaiduConnectionCardProps) {
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false)
  const [manualAuthorization, setManualAuthorization] = useState<Extract<BaiduAuthorization, { flow: 'manual' }> | null>(null)
  const [authorizationCode, setAuthorizationCode] = useState('')
  const disconnectButtonRef = useRef<HTMLButtonElement>(null)
  const connectButtonRef = useRef<HTMLButtonElement>(null)
  const confirmButtonRef = useRef<HTMLButtonElement>(null)
  const cancelButtonRef = useRef<HTMLButtonElement>(null)
  const restoreConfirmationFocus = useRef(false)
  const unavailable = !online || busy
  const connection = state.connection

  useEffect(() => {
    if (confirmingDisconnect) confirmButtonRef.current?.focus()
    if (!confirmingDisconnect && restoreConfirmationFocus.current) {
      restoreConfirmationFocus.current = false
      ;(disconnectButtonRef.current ?? connectButtonRef.current)?.focus()
    }
  }, [confirmingDisconnect, state.status])

  function closeConfirmation() {
    restoreConfirmationFocus.current = true
    setConfirmingDisconnect(false)
  }

  async function confirmDisconnect() {
    await onDisconnect()
    closeConfirmation()
  }

  async function startConnection() {
    const authorization = await onConnect()
    if (!authorization) return
    if (authorization.flow === 'redirect') {
      window.location.assign(authorization.authorizeUrl)
      return
    }
    setManualAuthorization(authorization)
    window.open(authorization.authorizeUrl, '_blank', 'noopener,noreferrer')
  }

  async function completeAuthorization(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const code = authorizationCode.trim()
    if (!code || !manualAuthorization || !onCompleteAuthorization) return
    await onCompleteAuthorization(code, manualAuthorization.state)
    setAuthorizationCode('')
    setManualAuthorization(null)
  }

  function handleConfirmationKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeConfirmation()
      return
    }
    if (event.key !== 'Tab') return
    if (event.shiftKey && document.activeElement === confirmButtonRef.current) {
      event.preventDefault()
      cancelButtonRef.current?.focus()
    } else if (!event.shiftKey && document.activeElement === cancelButtonRef.current) {
      event.preventDefault()
      confirmButtonRef.current?.focus()
    }
  }

  const badgeClass = state.status === 'loading' || state.status === 'error'
    ? connection?.status ?? 'disconnected'
    : state.status
  const badgeLabel = !online
    ? '需要联网'
    : state.status === 'loading'
      ? '正在检查'
      : state.status === 'error'
        ? '读取失败'
        : state.status === 'connected'
          ? '已连接'
          : state.status === 'needs_reauth'
            ? '需要授权'
            : '尚未连接'

  return (
    <section className="settings-card baidu-connection-card" aria-labelledby="baidu-connection-title" aria-busy={busy}>
      <div className="baidu-card-heading">
        <div>
          <p className="eyebrow">REMOTE SOURCE / BAIDU</p>
          <h2 id="baidu-connection-title"><Cloud size={22} /> 百度网盘</h2>
        </div>
        <span className={`connection-badge ${badgeClass}`}>
          {badgeLabel}
        </span>
      </div>

      {state.status === 'loading' && !connection ? (
        <p role="status">正在读取百度网盘连接状态…</p>
      ) : connection?.status === 'connected' ? (
        <div className="connection-account">
          <strong>{connection.accountLabel}</strong>
          <span>{connection.lastSyncedAt ? `最近同步 ${connection.lastSyncedAt.slice(0, 10)}` : '尚未同步文件夹'}</span>
        </div>
      ) : connection?.status === 'needs_reauth' ? (
        <p>授权已失效。档案与缓存缩略图仍然保留，重新授权后可继续浏览目录。</p>
      ) : state.status === 'disconnected' ? (
        <p>尚未连接。授权后可浏览个人网盘目录，扫描原片不会上传到 FRAME INDEX。</p>
      ) : (
        <p>暂时无法确认百度网盘连接状态，已保留上次记录。</p>
      )}

      {!online && <p className="remote-unavailable" role="status">连接、目录浏览和断开操作需要联网。</p>}
      {state.status === 'error' && (
        <div className="connection-status-error">
          <p className="field-error" role="alert">{state.message}</p>
          <button className="secondary-action compact" type="button" disabled={!online || busy} onClick={onRetry}>重试连接状态</button>
        </div>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}

      {manualAuthorization && (
        <form className="manual-authorization" onSubmit={(event) => void completeAuthorization(event)}>
          <p>已在新标签打开百度授权页。完成授权后，把页面显示的授权码粘贴到这里。</p>
          <label>
            百度授权码
            <input
              value={authorizationCode}
              onChange={(event) => setAuthorizationCode(event.target.value)}
              autoComplete="off"
              autoFocus
            />
          </label>
          <div className="connection-actions">
            <button className="primary-action" type="submit" disabled={unavailable || !authorizationCode.trim()}>完成连接</button>
            <button className="secondary-action" type="button" disabled={busy} onClick={() => { setManualAuthorization(null); setAuthorizationCode('') }}>取消</button>
          </div>
        </form>
      )}

      {!manualAuthorization && (confirmingDisconnect ? (
        <div className="disconnect-confirmation" role="group" aria-label="确认断开百度网盘" onKeyDown={handleConfirmationKeyDown}>
          <p>断开后仍会保留档案和缓存缩略图。</p>
          <div>
            <button ref={confirmButtonRef} className="secondary-action danger-action compact" type="button" disabled={unavailable} onClick={() => void confirmDisconnect()}>确认断开</button>
            <button ref={cancelButtonRef} className="secondary-action compact" type="button" disabled={busy} onClick={closeConfirmation}>取消</button>
          </div>
        </div>
      ) : state.status !== 'loading' && state.status !== 'error' ? (
        <div className="connection-actions">
          {state.status === 'connected' && (
            <button ref={chooseFolderButtonRef} className="primary-action" type="button" disabled={unavailable} onClick={onChooseFolder}>
              <FolderOpen size={15} /> 选择胶卷文件夹
            </button>
          )}
          {state.status === 'needs_reauth' && (
            <button ref={connectButtonRef} className="primary-action" type="button" disabled={unavailable} onClick={() => void startConnection()}>
              <Link size={15} /> 重新授权
            </button>
          )}
          {state.status === 'disconnected' && (
            <button ref={connectButtonRef} className="primary-action" type="button" disabled={unavailable} onClick={() => void startConnection()}>
              <Link size={15} /> 连接百度网盘
            </button>
          )}
          {(state.status === 'connected' || state.status === 'needs_reauth') && (
            <button ref={disconnectButtonRef} className="secondary-action" type="button" disabled={unavailable} onClick={() => setConfirmingDisconnect(true)}>
              <Unlink size={15} /> 断开连接
            </button>
          )}
        </div>
      ) : null)}
    </section>
  )
}
