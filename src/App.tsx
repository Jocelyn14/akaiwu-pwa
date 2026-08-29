import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CloudConnection, RemoteFolder, SyncRun } from '@frame-index/baidu-contracts'
import { Archive, ArrowLeft, FolderHeart, Pencil, Search, Settings, Trash2, Wifi, WifiOff } from 'lucide-react'
import type { ArchiveSnapshot, Collection, Photo, Roll, Tag } from './domain/types'
import { ArchiveDatabase } from './data/archive-database'
import { createJpegPreview } from './domain/import'
import { ContactSheetView } from './components/ContactSheetView'
import { FavoritesView } from './components/FavoritesView'
import { ImportRollDialog, type RollImportInput, type RollMetadata } from './components/ImportRollDialog'
import { SearchView } from './components/SearchView'
import { SettingsView } from './components/SettingsView'
import { SyncReviewDialog } from './components/SyncReviewDialog'
import type { BaiduConnectionState } from './components/BaiduConnectionCard'
import { exportArchiveJson, exportCollectionCsv } from './domain/export'
import type { RemoteArchive } from './data/cloud-sync'
import { BaiduClient, BaiduClientError } from './data/baidu-client'
import './styles/app.css'

const emptySnapshot: ArchiveSnapshot = {
  rolls: [],
  photos: [],
  tags: [],
  collections: [],
  cloudConnections: [],
  rollSources: [],
  photoAssets: [],
  syncRuns: []
}

export type PreviewFile = (file: File) => Promise<string>

type SyncFocusTarget =
  | { kind: 'archive-import' }
  | { kind: 'manual-sync'; rollId: string }

interface FrameIndexAppProps {
  database: ArchiveDatabase
  ownerId: string
  previewFile?: PreviewFile
  remote?: RemoteArchive
  baiduClient?: BaiduClient
  onSignOut?: () => Promise<void>
}

type AppView = 'rolls' | 'favorites' | 'search' | 'settings'

async function previewFileAsDataUrl(file: File): Promise<string> {
  const blob = await createJpegPreview(file)
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('无法读取生成的预览图。'))
    reader.onload = () => resolve(String(reader.result))
    reader.readAsDataURL(blob)
  })
}

function rollPhotoCount(snapshot: ArchiveSnapshot, rollId: string): number {
  return snapshot.photos.filter((photo) => photo.rollId === rollId && !photo.deletedAt).length
}

function rollFavoriteCount(snapshot: ArchiveSnapshot, rollId: string): number {
  return snapshot.photos.filter(
    (photo) => photo.rollId === rollId && photo.favorite && !photo.deletedAt
  ).length
}

function downloadText(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

function baiduErrorMessage(error: unknown): string {
  return error instanceof BaiduClientError
    ? error.message
    : '百度网盘操作未完成，请稍后重试。'
}

function toBaiduConnectionState(connection: CloudConnection | null): BaiduConnectionState {
  if (!connection || connection.status === 'disconnected') {
    return { status: 'disconnected', connection: null }
  }
  return { status: connection.status, connection }
}

function syncPlanExpired(run: SyncRun): boolean {
  const expiresAt = Date.parse(run.expiresAt)
  return !Number.isFinite(expiresAt) || expiresAt <= Date.now()
}

export function FrameIndexApp({
  database,
  ownerId,
  previewFile = previewFileAsDataUrl,
  remote,
  baiduClient,
  onSignOut
}: FrameIndexAppProps) {
  const [snapshot, setSnapshot] = useState<ArchiveSnapshot>(emptySnapshot)
  const [loading, setLoading] = useState(true)
  const [archiveLoadError, setArchiveLoadError] = useState(false)
  const [archiveLoadAttempt, setArchiveLoadAttempt] = useState(0)
  const [importOpen, setImportOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [activeView, setActiveView] = useState<AppView>('rolls')
  const [selectedRollId, setSelectedRollId] = useState<string | null>(null)
  const [online, setOnline] = useState(() => navigator.onLine)
  const [baiduConnectionState, setBaiduConnectionState] = useState<BaiduConnectionState>({ status: 'loading', connection: null })
  const [baiduRefreshSequence, setBaiduRefreshSequence] = useState(0)
  const [baiduBusy, setBaiduBusy] = useState(false)
  const [baiduError, setBaiduError] = useState('')
  const [pendingSync, setPendingSync] = useState<{ run: SyncRun; kind: 'create' | 'manual'; rollTitle: string } | null>(null)
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncOperation, setSyncOperation] = useState<'apply' | 'cancel' | 'regenerate'>('apply')
  const [syncError, setSyncError] = useState('')
  const mutationFlushRef = useRef<Promise<number> | null>(null)
  const mutationFlushRequestRef = useRef(0)
  const syncFocusTargetRef = useRef<SyncFocusTarget | null>(null)
  const archiveImportTriggerRef = useRef<HTMLButtonElement | null>(null)
  const emptyImportTriggerRef = useRef<HTMLButtonElement | null>(null)
  const manualSyncTriggerRef = useRef<HTMLButtonElement | null>(null)
  const syncReviewWasOpenRef = useRef(false)
  const dismissedSyncRunIdsRef = useRef(new Set<string>())

  const resolveSyncFocusTarget = useCallback((): HTMLElement | null => {
    const target = syncFocusTargetRef.current
    if (!target) return null
    if (target.kind === 'archive-import') {
      return emptyImportTriggerRef.current ?? archiveImportTriggerRef.current
    }
    const trigger = manualSyncTriggerRef.current
    return trigger?.dataset.rollId === target.rollId ? trigger : null
  }, [])

  useLayoutEffect(() => {
    if (pendingSync) {
      syncReviewWasOpenRef.current = true
      return
    }
    if (!syncReviewWasOpenRef.current) return
    syncReviewWasOpenRef.current = false
    resolveSyncFocusTarget()?.focus()
  }, [pendingSync, resolveSyncFocusTarget])

  const flushLocalMutations = useCallback((): Promise<number> => {
    if (!remote) return Promise.resolve(0)
    mutationFlushRequestRef.current += 1
    if (mutationFlushRef.current) return mutationFlushRef.current
    const operation = (async () => {
      let flushedTotal = 0
      let requestAtStart: number
      do {
        requestAtStart = mutationFlushRequestRef.current
        flushedTotal += await remote.flushMutations(database)
      } while (navigator.onLine && mutationFlushRequestRef.current !== requestAtStart)
      return flushedTotal
    })()
    mutationFlushRef.current = operation
    const clear = () => {
      if (mutationFlushRef.current === operation) mutationFlushRef.current = null
    }
    void operation.then(clear, clear)
    return operation
  }, [database, remote])

  async function refreshArchive() {
    setSnapshot(await database.getSnapshot())
  }

  async function reloadCloudSnapshot() {
    if (!remote) throw new Error('远程档案服务不可用。')
    database.beginCloudHydration()
    try {
      await flushLocalMutations()
    } catch {
      setNotice('同步暂不可用，本地操作已排队。')
    }
    const cloudSnapshot = await remote.loadSnapshot(ownerId)
    await database.replaceSnapshot(cloudSnapshot)
    await refreshArchive()
  }

  useEffect(() => {
    let active = true
    const draftCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
    setLoading(true)
    setArchiveLoadError(false)
    const timeout = window.setTimeout(() => {
      if (!active) return
      setArchiveLoadError(true)
      setLoading(false)
    }, 8_000)
    database.purgeDrafts(draftCutoff)
      .then(() => database.getSnapshot())
      .then((archive) => {
        if (!active) return
        setSnapshot(archive)
        setArchiveLoadError(false)
      })
      .catch(() => {
        if (active) setArchiveLoadError(true)
      })
      .finally(() => {
        window.clearTimeout(timeout)
        if (active) setLoading(false)
      })
    return () => {
      active = false
      window.clearTimeout(timeout)
    }
  }, [archiveLoadAttempt, database])

  useEffect(() => {
    if (!remote) return
    const flush = () => {
      if (!navigator.onLine) return
      void flushLocalMutations().catch(() => setNotice('同步暂不可用，本地操作已排队。'))
    }
    window.addEventListener('online', flush)
    flush()
    return () => window.removeEventListener('online', flush)
  }, [flushLocalMutations, remote])

  useEffect(() => {
    const goOnline = () => setOnline(true)
    const goOffline = () => setOnline(false)
    window.addEventListener('online', goOnline)
    window.addEventListener('offline', goOffline)
    return () => {
      window.removeEventListener('online', goOnline)
      window.removeEventListener('offline', goOffline)
    }
  }, [])

  useEffect(() => {
    if (!baiduClient || !online) return
    const controller = new AbortController()
    setBaiduError('')
    setBaiduConnectionState((previous) => ({ status: 'loading', connection: previous.connection }))
    baiduClient.connection(controller.signal).then((connection) => {
      if (!controller.signal.aborted) setBaiduConnectionState(toBaiduConnectionState(connection))
    }).catch((error) => {
      if (controller.signal.aborted) return
      setBaiduConnectionState((previous) => ({
        status: 'error',
        connection: previous.connection,
        message: baiduErrorMessage(error)
      }))
    })
    return () => controller.abort()
  }, [baiduClient, baiduRefreshSequence, online])

  useEffect(() => {
    const cached = snapshot.cloudConnections.find((item) => item.provider === 'baidu') ?? null
    if (!cached) return
    setBaiduConnectionState((previous) => {
      if (previous.connection || (previous.status !== 'loading' && previous.status !== 'error')) return previous
      return { ...previous, connection: cached }
    })
  }, [snapshot.cloudConnections])

  useEffect(() => {
    if (loading || pendingSync) return
    const run = snapshot.syncRuns
      .filter((item) =>
        item.ownerId === ownerId
        && ['planned', 'failed', 'expired'].includes(item.status)
        && !dismissedSyncRunIdsRef.current.has(item.id)
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]
    if (!run || !snapshot.rollSources.some((source) => source.rollId === run.rollId)) return
    const roll = snapshot.rolls.find((item) => item.id === run.rollId && item.ownerId === ownerId)
    if (!roll) return
    const kind = roll.importStatus === 'draft' ? 'create' : 'manual'
    syncFocusTargetRef.current = kind === 'create'
      ? { kind: 'archive-import' }
      : { kind: 'manual-sync', rollId: roll.id }
    setPendingSync({ run, kind, rollTitle: roll.title })
  }, [loading, ownerId, pendingSync, snapshot.rollSources, snapshot.rolls, snapshot.syncRuns])

  const activeRolls = useMemo(
    () => snapshot.rolls
      .filter((roll) => roll.importStatus === 'ready' && !roll.deletedAt)
      .sort((left, right) => right.shotFrom.localeCompare(left.shotFrom)),
    [snapshot.rolls]
  )
  const draftRolls = useMemo(
    () => snapshot.rolls.filter((roll) => roll.importStatus === 'draft' && !roll.deletedAt),
    [snapshot.rolls]
  )
  const selectedRoll = activeRolls.find((roll) => roll.id === selectedRollId) ?? null
  const syncRemoteAvailable = Boolean(
    baiduClient && remote && online && baiduConnectionState.status === 'connected'
  )
  const syncBlockedReason = !online
    ? '当前离线，请联网后重试。'
    : baiduConnectionState.status === 'needs_reauth'
      ? '百度网盘授权已失效，请重新授权。'
      : baiduConnectionState.status === 'loading'
        ? '正在确认百度网盘连接，请稍候。'
        : '百度网盘服务暂不可用，请恢复连接后重试。'

  function openView(view: AppView) {
    setActiveView(view)
    setSelectedRollId(null)
  }

  function openImport() {
    syncFocusTargetRef.current = { kind: 'archive-import' }
    setImportOpen(true)
  }

  async function connectBaidu() {
    if (!baiduClient || !online) return
    setBaiduBusy(true)
    setBaiduError('')
    try {
      return await baiduClient.startOAuth()
    } catch (error) {
      setBaiduError(baiduErrorMessage(error))
    } finally {
      setBaiduBusy(false)
    }
  }

  async function completeBaiduAuthorization(code: string, state: string) {
    if (!baiduClient || !online) return
    setBaiduBusy(true)
    setBaiduError('')
    try {
      await baiduClient.completeOAuth(code, state)
      setBaiduRefreshSequence((sequence) => sequence + 1)
    } catch (error) {
      setBaiduError(baiduErrorMessage(error))
      throw error
    } finally {
      setBaiduBusy(false)
    }
  }

  async function disconnectBaidu() {
    if (!baiduClient || !online) return
    setBaiduBusy(true)
    setBaiduError('')
    try {
      await baiduClient.disconnect()
      setBaiduConnectionState({ status: 'disconnected', connection: null })
    } catch (error) {
      setBaiduError(baiduErrorMessage(error))
    } finally {
      setBaiduBusy(false)
    }
  }

  function selectBaiduFolder(folder: RemoteFolder) {
    setNotice(`已选择百度网盘文件夹：${folder.path}`)
  }

  async function planManualSync(roll: Roll) {
    if (!baiduClient || !online) {
      setNotice('手动同步需要联网。')
      return
    }
    syncFocusTargetRef.current = { kind: 'manual-sync', rollId: roll.id }
    if (baiduConnectionState.status === 'needs_reauth') {
      setNotice('百度网盘授权已失效，请重新授权。')
      return
    }
    setSyncBusy(true)
    setSyncError('')
    try {
      const run = await baiduClient.planSync(roll.id)
      setPendingSync({ run, kind: 'manual', rollTitle: roll.title })
    } catch (error) {
      setNotice(baiduErrorMessage(error))
    } finally {
      setSyncBusy(false)
    }
  }

  async function applyPendingSync() {
    if (!pendingSync || !baiduClient || !remote) return
    if (!online || baiduConnectionState.status !== 'connected') {
      setSyncError(syncBlockedReason)
      return
    }
    if (syncPlanExpired(pendingSync.run)) {
      setSyncError('同步计划已过期，请重新生成后再确认。')
      return
    }
    setSyncBusy(true)
    setSyncOperation('apply')
    setSyncError('')
    try {
      await baiduClient.applySync(pendingSync.run.rollId, pendingSync.run.id)
      const successMessage = pendingSync.kind === 'create'
        ? `已创建远程胶卷 · ${pendingSync.rollTitle}`
        : `已同步 ${pendingSync.rollTitle}`
      dismissedSyncRunIdsRef.current.add(pendingSync.run.id)
      try {
        await reloadCloudSnapshot()
        setNotice(successMessage)
      } catch {
        setNotice(`${successMessage}，但列表刷新失败，请刷新页面。`)
      } finally {
        setPendingSync(null)
      }
    } catch (error) {
      if (error instanceof BaiduClientError && error.code === 'SYNC_PLAN_EXPIRED') {
        await regeneratePendingSync('同步计划已过期，已重新生成，请再次确认。')
      } else {
        setSyncError(baiduErrorMessage(error))
      }
    } finally {
      setSyncBusy(false)
    }
  }

  async function regeneratePendingSync(successMessage = '') {
    if (!pendingSync || !baiduClient) return
    if (!online || baiduConnectionState.status !== 'connected') {
      setSyncError(syncBlockedReason)
      return
    }
    setSyncBusy(true)
    setSyncOperation('regenerate')
    setSyncError('')
    try {
      const run = await baiduClient.planSync(pendingSync.run.rollId)
      setPendingSync({ ...pendingSync, run })
      setSyncError(successMessage)
    } catch (error) {
      setSyncError(baiduErrorMessage(error))
    } finally {
      setSyncBusy(false)
    }
  }

  async function cancelPendingSync() {
    if (!pendingSync || syncBusy) return
    if (pendingSync.kind === 'manual') {
      dismissedSyncRunIdsRef.current.add(pendingSync.run.id)
      setPendingSync(null)
      setSyncError('')
      return
    }
    if (!baiduClient || !online || baiduConnectionState.status !== 'connected') {
      setSyncError(syncBlockedReason)
      return
    }
    setSyncBusy(true)
    setSyncOperation('cancel')
    setSyncError('')
    try {
      await baiduClient.abandonRollSource(pendingSync.run.rollId)
      const removed = await database.abandonDraft(pendingSync.run.rollId)
      if (!removed) throw new Error('Local draft is no longer safe to abandon')
      await refreshArchive()
      setPendingSync(null)
    } catch {
      setSyncError('无法取消远程建卷，请检查连接后重试。')
    } finally {
      setSyncBusy(false)
    }
  }

  async function retryPreview(photo: Photo) {
    if (!baiduClient || !online) {
      setNotice('重试预览需要联网。')
      return
    }
    try {
      await baiduClient.retryPreview(photo.id)
      setNotice(`已提交 ${photo.originalFilename} 的预览重试。`)
    } catch (error) {
      setNotice(baiduErrorMessage(error))
    }
  }

  async function toggleFavorite(photo: Photo) {
    await database.setFavorite(photo.id, !photo.favorite)
    await refreshArchive()
    if (remote && navigator.onLine) {
      try { await flushLocalMutations() } catch { setNotice('收藏已保存在本地，将在联网后同步。') }
    }
  }

  async function createCollection(name: string) {
    const now = new Date().toISOString()
    const collection: Collection = {
      id: crypto.randomUUID(),
      ownerId,
      name,
      notes: '',
      photoIds: [],
      createdAt: now,
      updatedAt: now
    }
    await database.saveCollection(collection)
    await refreshArchive()
    await flushCollectionChanges()
  }

  async function updatePhotoDetails(photoId: string, caption: string, notes: string) {
    await database.setPhotoDetails(photoId, caption, notes)
    await refreshArchive()
    if (remote && navigator.onLine) {
      try { await flushLocalMutations() } catch { setNotice('照片说明已保存在本地，将在联网后同步。') }
    }
  }

  async function addToCollection(collectionId: string, photoId: string) {
    await database.addPhotoToCollection(collectionId, photoId)
    await refreshArchive()
    await flushCollectionChanges()
  }

  async function removeFromCollection(collectionId: string, photoId: string) {
    await database.removePhotoFromCollection(collectionId, photoId)
    await refreshArchive()
    await flushCollectionChanges()
  }

  async function flushCollectionChanges() {
    if (remote && navigator.onLine) {
      try { await flushLocalMutations() } catch { setNotice('收藏夹已保存在本地，将在联网后同步。') }
    }
  }

  async function createAndAssignTag(photoId: string, name: string) {
    let tag = snapshot.tags.find((item) => item.name.localeCompare(name, 'zh-CN', { sensitivity: 'base' }) === 0)
    if (!tag) {
      tag = { id: crypto.randomUUID(), ownerId, name, color: '#e33c2f' } satisfies Tag
      await database.createAndAssignTag(photoId, tag)
    } else {
      await database.setPhotoTag(photoId, tag.id, true)
    }
    await refreshArchive()
    if (remote && navigator.onLine) {
      try { await flushLocalMutations() } catch { setNotice('标签已保存在本地，将在联网后同步。') }
    }
  }

  async function toggleTag(photoId: string, tagId: string, selected: boolean) {
    await database.setPhotoTag(photoId, tagId, selected)
    await refreshArchive()
    if (remote && navigator.onLine) {
      try { await flushLocalMutations() } catch { setNotice('标签已保存在本地，将在联网后同步。') }
    }
  }

  async function deleteSelectedRoll() {
    if (!selectedRoll) return
    if (remote) await remote.softDeleteRoll(selectedRoll.id)
    await database.softDeleteRoll(selectedRoll.id)
    setSelectedRollId(null)
    setNotice(`${selectedRoll.code} 已移到回收站，可在 30 天内恢复。`)
    await refreshArchive()
  }

  async function restoreRoll(roll: Roll) {
    if (remote) await remote.restoreRoll(roll.id)
    await database.restoreRoll(roll.id)
    setNotice(`${roll.code} · ${roll.title} 已恢复。`)
    await refreshArchive()
  }

  function exportArchive() {
    downloadText(
      `frame-index-${new Date().toISOString().slice(0, 10)}.json`,
      exportArchiveJson(snapshot, new Date().toISOString()),
      'application/json;charset=utf-8'
    )
  }

  function exportCollection(collectionId: string) {
    const collection = snapshot.collections.find((item) => item.id === collectionId)
    if (!collection) return
    downloadText(
      `${collection.name}.csv`,
      exportCollectionCsv(snapshot, collectionId),
      'text/csv;charset=utf-8'
    )
  }

  async function reorderCollection(collectionId: string, photoIds: string[]) {
    await database.reorderCollection(collectionId, photoIds)
    await refreshArchive()
    await flushCollectionChanges()
  }

  async function resumeDraft(roll: Roll) {
    const photos = snapshot.photos
      .filter((photo) => photo.rollId === roll.id && !photo.deletedAt)
      .sort((left, right) => left.position - right.position)
    const remoteSource = snapshot.rollSources.find((source) => source.rollId === roll.id)
    if ((remoteSource || photos.length === 0) && baiduClient) {
      if (!online || baiduConnectionState.status !== 'connected') {
        setNotice(syncBlockedReason)
        return
      }
      setImporting(true)
      try {
        const run = await baiduClient.planSync(roll.id)
        setPendingSync({ run, kind: 'create', rollTitle: roll.title })
      } catch (error) {
        setNotice(baiduErrorMessage(error))
      } finally {
        setImporting(false)
      }
      return
    }
    if (!photos.length) {
      setNotice('草稿中还没有可发布的预览，请重新导入这一卷。')
      return
    }
    const previewStates = photos.map((photo) => ({ photo, disposition: database.draftPreviewDisposition(photo) }))
    if (previewStates.some(({ disposition }) => disposition === 'invalid')) {
      setNotice('草稿中的预览数据已损坏或不可用于续传，请重新导入对应照片。')
      return
    }
    const photosToUpload = previewStates
      .filter(({ disposition }) => disposition === 'upload')
      .map(({ photo }) => photo)
    setImporting(true)
    try {
      const readyRoll = { ...roll, importStatus: 'ready' as const, updatedAt: new Date().toISOString() }
      if (remote) await remote.publishRoll(readyRoll, photosToUpload)
      await database.saveRoll(readyRoll, photos)
      setNotice(`${roll.code} 已从第 ${photos.length} 张预览继续发布。`)
      await refreshArchive()
    } catch {
      setNotice('续传仍未完成，草稿和已处理预览已保留。')
    } finally {
      setImporting(false)
    }
  }

  async function cancelDraft(roll: Roll) {
    if (!window.confirm(`取消导入“${roll.title}”？这份草稿将被删除。`)) return
    const source = snapshot.rollSources.find((item) => item.rollId === roll.id)
    if (source && (!baiduClient || !online || baiduConnectionState.status !== 'connected')) {
      setNotice(syncBlockedReason)
      return
    }
    setImporting(true)
    try {
      if (source && baiduClient) {
        try {
          await baiduClient.abandonRollSource(roll.id)
        } catch (error) {
          if (!(error instanceof BaiduClientError && error.code === 'SOURCE_NOT_FOUND')) throw error
        }
      }
      const removed = await database.abandonDraft(roll.id)
      if (!removed) {
        setNotice('这份草稿包含已处理的预览，暂不能直接取消。')
        return
      }
      await refreshArchive()
      setNotice(`已取消 ${roll.code} · ${roll.title}`)
    } catch (error) {
      setNotice(baiduErrorMessage(error))
    } finally {
      setImporting(false)
    }
  }

  async function updateRollMetadata(input: RollMetadata) {
    if (!selectedRoll || !remote || !online) {
      setNotice('编辑胶卷信息需要联网。')
      return
    }
    setImporting(true)
    const updated: Roll = {
      ...selectedRoll,
      title: input.title.trim(),
      filmStock: input.filmStock.trim(),
      format: input.format,
      iso: input.iso ? Number(input.iso) : null,
      shotFrom: input.shotFrom,
      shotTo: input.shotTo || input.shotFrom,
      location: input.location.trim(),
      camera: input.camera.trim(),
      lens: input.lens.trim(),
      developmentDate: input.developmentDate,
      developmentProcess: input.developmentProcess.trim(),
      scanDate: input.scanDate,
      scanMethod: input.scanMethod.trim(),
      lab: input.lab.trim(),
      sourceLocation: input.sourceLocation.trim(),
      notes: input.notes.trim(),
      updatedAt: new Date().toISOString()
    }
    try {
      await remote.updateRoll(updated)
      await database.saveRoll(updated, [])
      await refreshArchive()
      setEditOpen(false)
      setNotice(`已更新 ${updated.code} · ${updated.title}`)
    } catch {
      setNotice('胶卷信息保存失败，请稍后重试。')
    } finally {
      setImporting(false)
    }
  }

  async function publishRoll(input: RollImportInput) {
    setImporting(true)
    setNotice(null)
    const now = new Date().toISOString()
    const rollId = crypto.randomUUID()
    const roll: Roll = {
      id: rollId,
      ownerId,
      code: `FI-${String(snapshot.rolls.length + 1).padStart(3, '0')}`,
      title: input.title.trim(),
      filmStock: input.filmStock.trim(),
      format: input.format,
      iso: input.iso ? Number(input.iso) : null,
      shotFrom: input.shotFrom,
      shotTo: input.shotTo || input.shotFrom,
      location: input.location.trim(),
      camera: input.camera.trim(),
      lens: input.lens.trim(),
      developmentDate: input.developmentDate,
      developmentProcess: input.developmentProcess.trim(),
      scanDate: input.scanDate,
      scanMethod: input.scanMethod.trim(),
      lab: input.lab.trim(),
      sourceLocation: input.sourceLocation.trim(),
      notes: input.notes.trim(),
      importStatus: 'draft',
      createdAt: now,
      updatedAt: now,
      deletedAt: null
    }

    let importSession: Awaited<ReturnType<ArchiveDatabase['createDraftPhotoImportSession']>> | undefined
    try {
      await database.saveRoll(roll, [])
      if (input.sourceType === 'baidu') {
        if (!baiduClient || !remote || !online) throw new Error('百度网盘建卷需要联网。')
        if (baiduConnectionState.status === 'needs_reauth') throw new Error('百度网盘授权已失效，请重新授权。')
        const run = await baiduClient.createRollSource(roll, input.folder)
        setPendingSync({ run, kind: 'create', rollTitle: roll.title })
        setImportOpen(false)
        await refreshArchive()
        return
      }
      importSession = await database.createDraftPhotoImportSession(roll)
      const photos: Photo[] = []
      for (const [index, file] of input.files.entries()) {
        const photo: Photo = {
          id: crypto.randomUUID(),
          ownerId,
          rollId,
          frameNumber: String(index + 1).padStart(2, '0'),
          originalFilename: file.name,
          previewUrl: await previewFile(file),
          favorite: false,
          caption: '',
          notes: '',
          position: index + 1,
          tagIds: [],
          createdAt: now,
          updatedAt: now,
          deletedAt: null
        }
        photos.push(photo)
        await importSession.append(photo)
      }
      const readyRoll = { ...roll, importStatus: 'ready' as const, updatedAt: new Date().toISOString() }
      if (remote) await remote.publishRoll(readyRoll, photos)
      await database.saveRoll(readyRoll, [])
      await refreshArchive()
      setImportOpen(false)
      setNotice(`已发布 ${roll.code} · ${roll.title}`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '胶卷导入失败，请重试。')
      await refreshArchive()
      setImportOpen(false)
    } finally {
      importSession?.close()
      setImporting(false)
    }
  }

  return (
    <div className="app-shell">
      <aside className="side-rail">
        <a className="brand-lockup" href="#top" aria-label="FRAME INDEX 首页">
          <span className="brand-mark">FI</span>
          <span><strong>FRAME INDEX</strong><small>阿凱巫</small></span>
        </a>
        <nav className="primary-nav" aria-label="主要导航">
          <button className={`nav-item${activeView === 'rolls' ? ' active' : ''}`} type="button" onClick={() => openView('rolls')}><Archive size={18} />胶卷</button>
          <button className={`nav-item${activeView === 'favorites' ? ' active' : ''}`} type="button" onClick={() => openView('favorites')}><FolderHeart size={18} />收藏</button>
          <button className={`nav-item${activeView === 'search' ? ' active' : ''}`} type="button" onClick={() => openView('search')}><Search size={18} />搜索</button>
          <button className={`nav-item${activeView === 'settings' ? ' active' : ''}`} type="button" onClick={() => openView('settings')}><Settings size={18} />设置</button>
        </nav>
        <div className="connection-state">
          {online ? <Wifi size={15} /> : <WifiOff size={15} />}
          <span>{online ? '本地档案可用' : '离线浏览'}</span>
        </div>
      </aside>

      <main className="main-stage" id="top">
        <header className="stage-header">
          <div>
            {selectedRoll && (
              <button className="page-back" type="button" onClick={() => setSelectedRollId(null)}>
                <ArrowLeft size={15} /> 返回胶卷索引
              </button>
            )}
            <p className="eyebrow">
              {selectedRoll ? `${selectedRoll.code} / CONTACT SHEET` : activeView === 'favorites' ? 'ARCHIVE / FAVORITES' : activeView === 'search' ? 'ARCHIVE / SEARCH' : activeView === 'settings' ? 'SYSTEM / SETTINGS' : 'ARCHIVE / ROLLS'}
            </p>
            <h1>{selectedRoll ? '接触表' : activeView === 'favorites' ? '收藏与候选' : activeView === 'search' ? '组合检索' : activeView === 'settings' ? '档案设置' : '胶卷索引'}</h1>
          </div>
          {activeView === 'rolls' && !selectedRoll && (
            <button ref={archiveImportTriggerRef} className="primary-action" type="button" disabled={loading || archiveLoadError} onClick={openImport}>
              <span aria-hidden="true">＋</span> 新建胶卷
            </button>
          )}
          {selectedRoll && (
            <div className="stage-actions">
              <button className="secondary-action" type="button" disabled={!online || !remote} onClick={() => setEditOpen(true)}>
                <Pencil size={15} /> 编辑胶卷信息
              </button>
              <button className="secondary-action danger-action" type="button" onClick={() => void deleteSelectedRoll()}>
                <Trash2 size={15} /> 移到回收站
              </button>
            </div>
          )}
        </header>

        {notice && <div className="notice" role="status">{notice}</div>}

        {!loading && activeView === 'rolls' && !selectedRoll && draftRolls.length > 0 && (
          <section className="draft-strip" aria-label="未完成导入">
            <p className="eyebrow">RESUMABLE DRAFTS</p>
            {draftRolls.map((roll) => {
              const count = rollPhotoCount(snapshot, roll.id)
              return (
                <article key={roll.id}>
                  <div><strong>{roll.code} · {roll.title}</strong><span>已处理 {count} 张预览，草稿保留 7 天</span></div>
                  <div className="draft-actions">
                    <button className="secondary-action compact danger-action" type="button" disabled={importing} aria-label={`取消导入 ${roll.title}`} onClick={() => void cancelDraft(roll)}>取消导入</button>
                    <button className="secondary-action compact" type="button" disabled={importing} onClick={() => void resumeDraft(roll)}>继续发布</button>
                  </div>
                </article>
              )
            })}
          </section>
        )}

        {loading ? (
          <div className="loading-state">正在读取档案…</div>
        ) : archiveLoadError ? (
          <div className="loading-state" role="alert">
            <p>无法读取本机档案。请关闭其他已打开的阿凱巫页面后重试。</p>
            <button className="secondary-action" type="button" onClick={() => setArchiveLoadAttempt((attempt) => attempt + 1)}>
              重新读取档案
            </button>
          </div>
        ) : selectedRoll ? (
          <ContactSheetView
            roll={selectedRoll}
            snapshot={snapshot}
            onFavorite={toggleFavorite}
            onUpdateDetails={updatePhotoDetails}
            onCreateAndAssignTag={createAndAssignTag}
            onToggleTag={toggleTag}
            online={online}
            connectionStatus={baiduClient && remote ? baiduConnectionState.status : 'unavailable'}
            syncBusy={syncBusy}
            onManualSync={planManualSync}
            manualSyncButtonRef={manualSyncTriggerRef}
            onRetryPreview={retryPreview}
          />
        ) : activeView === 'favorites' ? (
          <FavoritesView
            snapshot={snapshot}
            onFavorite={toggleFavorite}
            onUpdateDetails={updatePhotoDetails}
            onCreateCollection={createCollection}
            onAddToCollection={addToCollection}
            onRemoveFromCollection={removeFromCollection}
            onExportCollection={exportCollection}
            onReorderCollection={reorderCollection}
          />
        ) : activeView === 'search' ? (
          <SearchView snapshot={snapshot} onFavorite={toggleFavorite} onUpdateDetails={updatePhotoDetails} />
        ) : activeView === 'settings' ? (
          <SettingsView
            snapshot={snapshot}
            onExportArchive={exportArchive}
            onRestoreRoll={restoreRoll}
            onSignOut={onSignOut}
            baidu={baiduClient ? {
              connectionState: baiduConnectionState,
              online,
              busy: baiduBusy,
              error: baiduError,
              onConnect: connectBaidu,
              onCompleteAuthorization: completeBaiduAuthorization,
              onDisconnect: disconnectBaidu,
              onRetryConnection: () => setBaiduRefreshSequence((sequence) => sequence + 1),
              loadFolders: (parentId, cursor, signal) => baiduClient.folders(parentId, cursor, signal),
              onSelectFolder: selectBaiduFolder
            } : undefined}
          />
        ) : activeRolls.length === 0 ? (
          <section className="empty-archive">
            <div className="register-line" aria-hidden="true"><span>00</span><span>36</span></div>
            <p className="eyebrow">NO ROLLS ARCHIVED</p>
            <h2>你的第一卷，从这里开始</h2>
            <p>导入 JPEG 预览，记录胶片与冲扫信息。原始扫描文件始终留在原位置。</p>
            <button ref={emptyImportTriggerRef} className="primary-action" type="button" onClick={openImport}>
              导入第一卷
            </button>
          </section>
        ) : (
          <section className="roll-index" aria-label="胶卷列表">
            {activeRolls.map((roll, index) => {
              const cover = snapshot.photos
                .filter((photo) => photo.rollId === roll.id && !photo.deletedAt)
                .sort((left, right) => left.position - right.position)[0]
              return (
                <button
                  className="roll-card"
                  key={roll.id}
                  type="button"
                  aria-label={`打开胶卷 ${roll.title}`}
                  onClick={() => setSelectedRollId(roll.id)}
                >
                  <div className="frame-index" aria-hidden="true">
                    <span>{String(index + 1).padStart(2, '0')}</span>
                    <i />
                    <span>{roll.code}</span>
                  </div>
                  <div className="roll-cover">
                    {cover ? <img src={cover.previewUrl} alt="" /> : <div className="cover-placeholder" />}
                    <span className="roll-format">{roll.format}</span>
                  </div>
                  <div className="roll-copy">
                    <p className="roll-meta">{roll.code} / {roll.location || '未记录地点'}</p>
                    <h2>{roll.title}</h2>
                    <p className="film-stock">{roll.filmStock}</p>
                    <dl>
                      <div><dt>冲洗</dt><dd>{roll.developmentProcess || '—'}</dd></div>
                      <div><dt>扫描</dt><dd>{roll.scanMethod || '—'}</dd></div>
                    </dl>
                    <p className="roll-count">
                      {rollPhotoCount(snapshot, roll.id)} 张 · 收藏 {rollFavoriteCount(snapshot, roll.id)}
                    </p>
                  </div>
                </button>
              )
            })}
          </section>
        )}
      </main>

      {importOpen && (
        <ImportRollDialog
          busy={importing}
          baidu={baiduClient ? {
            online,
            status: baiduConnectionState.status,
            loadFolders: (parentId, cursor, signal) => baiduClient.folders(parentId, cursor, signal)
          } : undefined}
          onClose={() => !importing && setImportOpen(false)}
          onPublish={publishRoll}
        />
      )}
      {editOpen && selectedRoll && (
        <ImportRollDialog
          busy={importing}
          initialRoll={selectedRoll}
          onClose={() => !importing && setEditOpen(false)}
          onSave={updateRollMetadata}
        />
      )}
      {pendingSync && (
        <SyncReviewDialog
          syncRun={pendingSync.run}
          busy={syncBusy}
          error={syncError}
          applyDisabled={!syncRemoteAvailable}
          cancelDisabled={pendingSync.kind === 'create' && !syncRemoteAvailable}
          blockedReason={!syncRemoteAvailable ? syncBlockedReason : ''}
          operation={syncOperation}
          onCancel={() => void cancelPendingSync()}
          onConfirm={() => void applyPendingSync()}
          onRegenerate={() => void regeneratePendingSync()}
        />
      )}
    </div>
  )
}
