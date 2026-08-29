import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ArchiveDatabase } from './data/archive-database'
import { FrameIndexApp } from './App'
import type { ArchiveSnapshot, Photo, Roll } from './domain/types'
import type { RemoteArchive } from './data/cloud-sync'
import { BaiduClient, BaiduClientError } from './data/baidu-client'
import type { CloudConnection, PhotoAsset, RemoteFolder, RollSource, SyncRun } from '@frame-index/baidu-contracts'

const databases: ArchiveDatabase[] = []

function createDatabase(name = `frame-index-app-${crypto.randomUUID()}`): ArchiveDatabase {
  const database = new ArchiveDatabase(name, 'jo')
  databases.push(database)
  return database
}

function createRemote(): RemoteArchive {
  return {
    loadSnapshot: vi.fn(),
    publishRoll: vi.fn(),
    updateRoll: vi.fn(),
    flushMutations: vi.fn().mockResolvedValue(0),
    saveTag: vi.fn(),
    saveCollection: vi.fn(),
    saveCollectionOrder: vi.fn(),
    softDeleteRoll: vi.fn(),
    restoreRoll: vi.fn()
  }
}

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await Promise.all(databases.splice(0).map((database) => database.destroy()))
})

const roll: Roll = {
  id: 'roll-1', ownerId: 'jo', code: 'FI-001', title: '雨后街行',
  filmStock: 'Kodak Portra 400', format: '35mm', iso: 400,
  shotFrom: '2026-08-01', shotTo: '2026-08-02', location: '上海',
  camera: 'Leica M6', lens: '35mm', developmentDate: '2026-08-10',
  developmentProcess: 'C-41', scanDate: '2026-08-12', scanMethod: 'Noritsu',
  lab: '', sourceLocation: 'D:/Film/Shanghai', notes: '', importStatus: 'ready',
  createdAt: '2026-08-12T10:00:00Z', updatedAt: '2026-08-12T10:00:00Z', deletedAt: null
}

const photo: Photo = {
  id: 'photo-1', ownerId: 'jo', rollId: 'roll-1', frameNumber: '01',
  originalFilename: 'frame-01.jpg', previewUrl: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>',
  favorite: false, caption: '撑伞的人', notes: '', position: 1, tagIds: [],
  createdAt: '2026-08-12T10:00:00Z', updatedAt: '2026-08-12T10:00:00Z', deletedAt: null
}

const baiduConnection: CloudConnection = {
  id: 'connection-1', ownerId: 'jo', provider: 'baidu', accountLabel: 'Jo 的百度网盘',
  status: 'connected', grantedScopes: ['netdisk'], lastSyncedAt: null,
  createdAt: '2026-08-26T00:00:00.000Z', updatedAt: '2026-08-26T00:00:00.000Z'
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
}

describe('FrameIndexApp', () => {
  it('recovers when the local archive cannot be opened', async () => {
    vi.useFakeTimers()
    const database = createDatabase()
    vi.spyOn(database, 'purgeDrafts')
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockResolvedValueOnce()
    vi.spyOn(database, 'getSnapshot').mockResolvedValue({
      rolls: [], photos: [], tags: [], collections: [], cloudConnections: [],
      rollSources: [], photoAssets: [], syncRuns: []
    })

    render(<FrameIndexApp database={database} ownerId="jo" />)

    await act(() => vi.advanceTimersByTimeAsync(8_000))
    expect(screen.getByRole('alert')).toHaveTextContent('无法读取本机档案')
    expect(screen.queryByText('正在读取档案…')).not.toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '重新读取档案' }))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(screen.getByText('你的第一卷，从这里开始')).toBeInTheDocument()
    vi.useRealTimers()
  })

  it('preserves the last known Baidu connection when a refresh fails and offers retry', async () => {
    const user = userEvent.setup()
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ connection: baiduConnection }))
      .mockRejectedValueOnce(new Error('temporary network detail'))
      .mockResolvedValueOnce(jsonResponse({ connection: baiduConnection }))
    vi.stubGlobal('fetch', fetcher)
    render(<FrameIndexApp database={createDatabase()} ownerId="jo" baiduClient={new BaiduClient(async () => 'session-token')} />)

    await user.click(await screen.findByRole('button', { name: /^设置$/ }))
    expect(await screen.findByText('Jo 的百度网盘')).toBeInTheDocument()

    act(() => window.dispatchEvent(new Event('offline')))
    expect(await screen.findByText('需要联网')).toBeInTheDocument()
    act(() => window.dispatchEvent(new Event('online')))

    expect(await screen.findByRole('alert')).toHaveTextContent('无法连接百度网盘服务，请检查网络后重试。')
    expect(screen.getByText('Jo 的百度网盘')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '连接百度网盘' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '重试连接状态' }))
    expect(await screen.findByRole('button', { name: '选择胶卷文件夹' })).toBeEnabled()
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('publishes the first roll from the empty archive import flow', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    render(
      <FrameIndexApp
        database={database}
        ownerId="jo"
        previewFile={async () => 'data:image/jpeg;base64,preview'}
      />
    )

    expect(await screen.findByText('你的第一卷，从这里开始')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '导入第一卷' }))
    await user.type(screen.getByLabelText('卷名'), '雨后街行')
    await user.selectOptions(screen.getByLabelText('胶片型号'), 'Kodak Portra 400')
    await user.type(screen.getByLabelText('拍摄地点'), '上海')
    await user.selectOptions(screen.getByLabelText('冲洗工艺'), 'C-41')
    await user.selectOptions(screen.getByLabelText('扫描方式'), 'Noritsu')
    await user.upload(
      screen.getByLabelText('JPEG 预览'),
      new File(['jpeg'], 'frame-01.jpg', { type: 'image/jpeg' })
    )
    await user.click(screen.getByRole('button', { name: '发布胶卷' }))

    expect(await screen.findByText('雨后街行')).toBeInTheDocument()
    expect(screen.getByText('1 张 · 收藏 0')).toBeInTheDocument()

    const snapshot = await database.getSnapshot()
    expect(snapshot.rolls[0]).toMatchObject({ title: '雨后街行', importStatus: 'ready' })
    expect(snapshot.photos[0]).toMatchObject({ originalFilename: 'frame-01.jpg' })
  })

  it('persists custom film, development and scanning values selected through Other', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    render(<FrameIndexApp database={database} ownerId="jo" previewFile={async () => 'preview'} />)

    await user.click(await screen.findByRole('button', { name: '导入第一卷' }))
    await user.type(screen.getByLabelText('卷名'), '自定义胶卷')
    expect(screen.getByRole('option', { name: '135' })).toHaveValue('35mm')

    await user.selectOptions(screen.getByLabelText('胶片型号'), 'other')
    await user.type(screen.getByLabelText('其他胶片型号'), 'Fomapan 200')
    await user.selectOptions(screen.getByLabelText('冲洗工艺'), 'other')
    await user.type(screen.getByLabelText('其他冲洗工艺'), 'Rodinal 1+50')
    await user.selectOptions(screen.getByLabelText('扫描方式'), 'other')
    await user.type(screen.getByLabelText('其他扫描方式'), 'Epson V850')
    await user.upload(
      screen.getByLabelText('JPEG 预览'),
      new File(['jpeg'], 'custom-01.jpg', { type: 'image/jpeg' })
    )
    await user.click(screen.getByRole('button', { name: '发布胶卷' }))
    await screen.findByRole('button', { name: '打开胶卷 自定义胶卷' })

    expect((await database.getSnapshot()).rolls[0]).toMatchObject({
      filmStock: 'Fomapan 200',
      format: '35mm',
      developmentProcess: 'Rodinal 1+50',
      scanMethod: 'Epson V850'
    })
  })

  it('explains why TIFF originals cannot be imported', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const database = createDatabase()
    render(<FrameIndexApp database={database} ownerId="jo" />)

    await user.click(await screen.findByRole('button', { name: '导入第一卷' }))
    await user.upload(
      screen.getByLabelText('JPEG 预览'),
      new File(['tiff'], 'master-01.tif', { type: 'image/tiff' })
    )

    expect(screen.getByText('TIFF 原片请先导出为 JPEG 预览后再导入。')).toBeInTheDocument()
  })

  it('naturally sorts selected previews and preserves a manual order change', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    render(<FrameIndexApp database={database} ownerId="jo" previewFile={async () => 'preview'} />)

    await user.click(await screen.findByRole('button', { name: '导入第一卷' }))
    await user.type(screen.getByLabelText('卷名'), '排序测试')
    await user.selectOptions(screen.getByLabelText('胶片型号'), 'Kodak Gold 200')
    await user.upload(screen.getByLabelText('JPEG 预览'), [
      new File(['a'], 'frame-10.jpg', { type: 'image/jpeg' }),
      new File(['b'], 'frame-2.jpg', { type: 'image/jpeg' })
    ])
    await user.click(screen.getByRole('button', { name: '上移 frame-10.jpg' }))
    await user.click(screen.getByRole('button', { name: '发布胶卷' }))
    await screen.findByRole('button', { name: '打开胶卷 排序测试' })

    expect((await database.getSnapshot()).photos
      .sort((left, right) => left.position - right.position)
      .map((item) => item.originalFilename)).toEqual([
      'frame-10.jpg',
      'frame-2.jpg'
    ])
  })

  it('publishes a complete 36-frame roll in natural filename order', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    render(<FrameIndexApp database={database} ownerId="jo" previewFile={async () => 'preview'} />)

    await user.click(await screen.findByRole('button', { name: '导入第一卷' }))
    await user.type(screen.getByLabelText('卷名'), '完整一卷')
    await user.selectOptions(screen.getByLabelText('胶片型号'), 'Kodak Tri-X 400')
    await user.upload(
      screen.getByLabelText('JPEG 预览'),
      Array.from({ length: 36 }, (_, index) => 36 - index).map((frame) =>
        new File(['jpeg'], `frame-${frame}.jpg`, { type: 'image/jpeg' })
      )
    )
    await user.click(screen.getByRole('button', { name: '发布胶卷' }))
    await screen.findByRole('button', { name: '打开胶卷 完整一卷' }, { timeout: 10_000 })

    const photos = (await database.getSnapshot()).photos.sort((left, right) => left.position - right.position)
    expect(photos).toHaveLength(36)
    expect(photos.map((item) => item.originalFilename)).toEqual(
      Array.from({ length: 36 }, (_, index) => `frame-${index + 1}.jpg`)
    )
  }, 10_000)

  it('keeps an interrupted remote import as a resumable draft', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const remote = createRemote()
    vi.mocked(remote.publishRoll).mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce()
    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} previewFile={async () => 'data:image/jpeg;base64,AA=='} />)

    await user.click(await screen.findByRole('button', { name: '导入第一卷' }))
    await user.type(screen.getByLabelText('卷名'), '断点续传')
    await user.selectOptions(screen.getByLabelText('胶片型号'), 'Ilford HP5 Plus')
    await user.upload(screen.getByLabelText('JPEG 预览'), new File(['jpeg'], 'frame-01.jpg', { type: 'image/jpeg' }))
    await user.click(screen.getByRole('button', { name: '发布胶卷' }))
    expect(await screen.findByRole('button', { name: '继续发布' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '继续发布' }))
    expect(await screen.findByRole('button', { name: '打开胶卷 断点续传' })).toBeInTheDocument()
    expect((await database.getSnapshot()).rolls[0]?.importStatus).toBe('ready')
  })

  it('opens a contact sheet, favorites a frame and shows it in favorites', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    await database.saveRoll(roll, [photo])
    render(<FrameIndexApp database={database} ownerId="jo" />)

    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    expect(screen.getByRole('heading', { name: '接触表' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '收藏 frame-01.jpg' }))
    await user.click(screen.getByRole('button', { name: /^收藏$/ }))

    expect(await screen.findByText('frame-01.jpg')).toBeInTheDocument()
    expect((await database.getSnapshot()).photos[0]?.favorite).toBe(true)
  })

  it('edits the original roll metadata from the contact sheet', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    await database.saveRoll(roll, [photo])
    const updateRoll = vi.fn().mockResolvedValue(undefined)
    const remote = { ...createRemote(), updateRoll } as RemoteArchive
    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} />)

    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    await user.click(screen.getByRole('button', { name: '编辑胶卷信息' }))

    expect(screen.getByRole('dialog', { name: '编辑胶卷信息' })).toBeInTheDocument()
    expect(screen.getByLabelText('卷名')).toHaveValue('雨后街行')
    expect(screen.getByLabelText('胶片型号')).toHaveValue('Kodak Portra 400')
    await user.clear(screen.getByLabelText('卷名'))
    await user.type(screen.getByLabelText('卷名'), '哈尔滨冬日')
    await user.selectOptions(screen.getByLabelText('扫描方式'), 'Frontier')
    await user.click(screen.getByRole('button', { name: '保存胶卷信息' }))

    expect(updateRoll).toHaveBeenCalledWith(expect.objectContaining({
      id: roll.id, title: '哈尔滨冬日', scanMethod: 'Frontier'
    }))
    expect((await database.getSnapshot()).rolls[0]).toMatchObject({ title: '哈尔滨冬日', scanMethod: 'Frontier' })
    expect(await screen.findByRole('status')).toHaveTextContent('已更新 FI-001 · 哈尔滨冬日')
    expect(screen.getByText('Frontier · 2026-08-12')).toBeInTheDocument()
  })

  it('finds a photo with combined Chinese metadata words', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    await database.saveRoll(roll, [photo])
    render(<FrameIndexApp database={database} ownerId="jo" />)

    await user.click(await screen.findByRole('button', { name: /^搜索$/ }))
    await user.type(screen.getByLabelText('检索档案'), '上海 撑伞')

    expect(screen.getByText('frame-01.jpg')).toBeInTheDocument()
    expect(screen.getByText('1 个结果')).toBeInTheDocument()
  })

  it('creates a named candidate collection and adds a favorite once', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    await database.saveRoll(roll, [{ ...photo, favorite: true }])
    render(<FrameIndexApp database={database} ownerId="jo" />)

    await user.click(await screen.findByRole('button', { name: /^收藏$/ }))
    await user.click(screen.getByRole('button', { name: '新建候选夹' }))
    await user.type(screen.getByLabelText('收藏夹名称'), '年度投稿候选')
    await user.click(screen.getByRole('button', { name: '创建收藏夹' }))
    await user.click(await screen.findByRole('button', { name: '加入 年度投稿候选' }))

    expect(await screen.findByText('年度投稿候选 · 1 张')).toBeInTheDocument()
    expect((await database.getSnapshot()).collections[0]?.photoIds).toEqual(['photo-1'])
  })

  it('continues a zero-preview Baidu draft by rebuilding its remote sync plan', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const draft = {
      ...roll, importStatus: 'draft' as const, title: '网盘待发布', updatedAt: '2099-08-27T00:00:00.000Z'
    }
    await database.replaceSnapshot({
      rolls: [draft], photos: [], tags: [], collections: [], cloudConnections: [baiduConnection],
      rollSources: [], photoAssets: [], syncRuns: []
    })
    const run: SyncRun = {
      id: 'sync-resumed', ownerId: 'jo', rollId: draft.id, status: 'planned',
      expiresAt: '2099-08-27T00:00:00.000Z', createdAt: '2026-08-26T09:00:00.000Z', completedAt: null,
      diff: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] }
    }
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      planSync: vi.fn().mockResolvedValue(run)
    } as unknown as BaiduClient

    render(<FrameIndexApp database={database} ownerId="jo" remote={createRemote()} baiduClient={baiduClient} />)
    await user.click(await screen.findByRole('button', { name: '继续发布' }))

    expect(await screen.findByRole('heading', { name: '确认同步变更' })).toBeInTheDocument()
    expect(baiduClient.planSync).toHaveBeenCalledWith(draft.id)
    expect(screen.queryByText('草稿中还没有可发布的预览，请重新导入这一卷。')).not.toBeInTheDocument()
  })

  it('cancels an empty stale draft from the resumable drafts list', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const draft = {
      ...roll, importStatus: 'draft' as const, title: '不再导入', updatedAt: '2099-08-27T00:00:00.000Z'
    }
    await database.saveRoll(draft, [])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)

    render(<FrameIndexApp database={database} ownerId="jo" />)
    await user.click(await screen.findByRole('button', { name: '取消导入 不再导入' }))

    expect(confirm).toHaveBeenCalledWith('取消导入“不再导入”？这份草稿将被删除。')
    expect((await database.getSnapshot()).rolls).toEqual([])
    await vi.waitFor(() => {
      expect(screen.queryByRole('button', { name: '继续发布' })).not.toBeInTheDocument()
    })
    expect(await screen.findByRole('status')).toHaveTextContent('已取消 FI-001 · 不再导入')
  })

  it('still resumes an offline local draft after sign-in cloud hydration returns no copy', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const draft = { ...roll, importStatus: 'draft' as const, title: '离线待续传', updatedAt: '2099-08-27T00:00:00Z' }
    const localPhoto = { ...photo, previewUrl: 'data:image/jpeg;base64,QQ==' }
    await database.saveRoll(draft, [localPhoto])
    await database.replaceSnapshot({
      rolls: [], photos: [], tags: [], collections: [], cloudConnections: [], rollSources: [], photoAssets: [], syncRuns: []
    })
    const remote = createRemote()
    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} />)

    await user.click(await screen.findByRole('button', { name: '继续发布' }))

    expect(remote.publishRoll).toHaveBeenCalledWith(expect.objectContaining({ id: draft.id }), [localPhoto])
    expect((await database.getSnapshot()).rolls[0]).toMatchObject({ id: draft.id, importStatus: 'ready' })
  })

  it('resumes every local data preview after the first frame was only partially published', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const draft = { ...roll, importStatus: 'draft' as const, title: '部分续传', updatedAt: '2099-08-27T00:00:00Z' }
    const first = { ...photo, previewUrl: 'data:image/jpeg;base64,QQ==', position: 1 }
    const second = { ...photo, id: 'photo-2', frameNumber: '02', originalFilename: 'frame-02.jpg', previewUrl: 'data:image/jpeg;base64,Qg==', position: 2 }
    await database.saveRoll(draft, [first, second])
    await database.replaceSnapshot({
      rolls: [{ ...draft, title: '云端部分草稿' }],
      photos: [{ ...first, previewUrl: 'https://signed.example/frame-01.jpg' }],
      tags: [], collections: [], cloudConnections: [], rollSources: [], photoAssets: [], syncRuns: []
    })
    const remote = createRemote()
    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} />)

    await user.click(await screen.findByRole('button', { name: '继续发布' }))

    expect(remote.publishRoll).toHaveBeenCalledWith(
      expect.objectContaining({ id: draft.id, importStatus: 'ready' }),
      [first, second]
    )
    expect((await database.getSnapshot()).rolls[0]).toMatchObject({ id: draft.id, importStatus: 'ready' })
  })

  it('skips an already-uploaded signed frame and uploads only remaining local bytes on resume', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const draft = { ...roll, importStatus: 'draft' as const, title: '升级前续传', updatedAt: '2099-08-27T00:00:00Z' }
    const stale = { ...photo, previewUrl: 'https://signed.example/expired-frame-01.jpg', position: 1 }
    const fresh = { ...stale, previewUrl: 'https://signed.example/fresh-frame-01.jpg' }
    const remaining = { ...photo, id: 'photo-2', frameNumber: '02', originalFilename: 'frame-02.jpg', previewUrl: 'data:image/jpeg;base64,Qg==', position: 2 }
    await database.saveRoll(draft, [stale, remaining])
    await database.replaceSnapshot({
      rolls: [draft], photos: [fresh], tags: [], collections: [], cloudConnections: [], rollSources: [], photoAssets: [], syncRuns: []
    })
    const remote = createRemote()
    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} />)

    await user.click(await screen.findByRole('button', { name: '继续发布' }))

    expect(remote.publishRoll).toHaveBeenCalledWith(
      expect.objectContaining({ id: draft.id, importStatus: 'ready' }),
      [remaining]
    )
    expect((await database.getSnapshot()).photos).toEqual([fresh, remaining])
  })

  it('does not trust a persisted signed draft preview after restart when hydration fails', async () => {
    const user = userEvent.setup()
    const name = `frame-index-restart-${crypto.randomUUID()}`
    const hydratedDatabase = createDatabase(name)
    const draft = { ...roll, importStatus: 'draft' as const, title: '离线重启', updatedAt: '2099-08-27T00:00:00Z' }
    const signed = { ...photo, previewUrl: 'https://signed.example/fresh-frame-01.jpg' }
    const remaining = { ...photo, id: 'photo-2', frameNumber: '02', originalFilename: 'frame-02.jpg', previewUrl: 'data:image/jpeg;base64,Qg==', position: 2 }
    await hydratedDatabase.saveRoll(draft, [remaining])
    await hydratedDatabase.replaceSnapshot({
      rolls: [draft], photos: [signed], tags: [], collections: [], cloudConnections: [], rollSources: [], photoAssets: [], syncRuns: []
    })

    const restarted = createDatabase(name)
    const remote = createRemote()
    render(<FrameIndexApp database={restarted} ownerId="jo" remote={remote} />)
    await user.click(await screen.findByRole('button', { name: '继续发布' }))

    expect(remote.publishRoll).not.toHaveBeenCalled()
    expect((await restarted.getSnapshot()).rolls[0]?.importStatus).toBe('draft')
    expect(await screen.findByRole('status')).toHaveTextContent('预览数据已损坏')
  })

  it('keeps the draft and publishes nothing when any resumable preview bytes are malformed', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const draft = { ...roll, importStatus: 'draft' as const, title: '损坏续传', updatedAt: '2099-08-27T00:00:00Z' }
    const malformed = { ...photo, previewUrl: 'data:image/jpeg;base64,NOT-BASE64!' }
    const valid = { ...photo, id: 'photo-2', frameNumber: '02', originalFilename: 'frame-02.jpg', previewUrl: 'data:image/jpeg;base64,Qg==', position: 2 }
    await database.saveRoll(draft, [malformed, valid])
    const remote = createRemote()
    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} />)

    await user.click(await screen.findByRole('button', { name: '继续发布' }))

    expect(remote.publishRoll).not.toHaveBeenCalled()
    expect((await database.getSnapshot()).rolls[0]).toMatchObject({ id: draft.id, importStatus: 'draft' })
    expect(await screen.findByRole('status')).toHaveTextContent('预览数据已损坏')
    expect(screen.getByRole('button', { name: '继续发布' })).toBeEnabled()
  })

  it('edits photo caption and notes offline and makes the saved text searchable', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const onlineState = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    await database.saveRoll(roll, [photo])
    render(<FrameIndexApp database={database} ownerId="jo" remote={createRemote()} />)

    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    await user.click(screen.getByRole('button', { name: '编辑照片信息 frame-01.jpg' }))
    await user.clear(screen.getByLabelText('照片说明 frame-01.jpg'))
    await user.type(screen.getByLabelText('照片说明 frame-01.jpg'), '雨夜路口')
    await user.type(screen.getByLabelText('照片备注 frame-01.jpg'), '投稿时保留暗部')
    await user.click(screen.getByRole('button', { name: '保存照片信息 frame-01.jpg' }))

    expect((await database.getSnapshot()).photos[0]).toMatchObject({ caption: '雨夜路口', notes: '投稿时保留暗部' })
    expect(await database.getQueuedMutations()).toEqual([
      expect.objectContaining({ type: 'photo.details.set', ownerId: 'jo', caption: '雨夜路口', notes: '投稿时保留暗部' })
    ])
    await user.click(screen.getByRole('button', { name: /^搜索$/ }))
    await user.type(screen.getByLabelText('检索档案'), '保留暗部')
    expect(screen.getByText('frame-01.jpg')).toBeInTheDocument()
    onlineState.mockRestore()
  })

  it('creates, reorders, and removes candidate photos while offline before syncing the final order', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const remote = createRemote()
    const secondPhoto = { ...photo, id: 'photo-2', originalFilename: 'frame-02.jpg', frameNumber: '02', position: 2 }
    const onlineState = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    await database.saveRoll(roll, [{ ...photo, favorite: true }, { ...secondPhoto, favorite: true }])
    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} />)

    await user.click(await screen.findByRole('button', { name: /^收藏$/ }))
    await user.click(screen.getByRole('button', { name: '新建候选夹' }))
    await user.type(screen.getByLabelText('收藏夹名称'), '离线投稿')
    await user.click(screen.getByRole('button', { name: '创建收藏夹' }))
    await user.click((await screen.findAllByRole('button', { name: '加入 离线投稿' }))[0]!)
    await user.click(await screen.findByRole('button', { name: '加入 离线投稿' }))
    await user.click(await screen.findByRole('button', { name: '上移 frame-02.jpg' }))
    await user.click(screen.getByRole('button', { name: '移出 frame-02.jpg' }))

    expect((await database.getSnapshot()).collections[0]?.photoIds).toEqual(['photo-1'])
    expect(await database.getQueuedMutations()).toEqual([
      expect.objectContaining({ type: 'collection.upsert', ownerId: 'jo', photoIds: ['photo-1'] })
    ])
    expect(remote.saveCollection).not.toHaveBeenCalled()
    expect(remote.saveCollectionOrder).not.toHaveBeenCalled()
    expect(remote.flushMutations).not.toHaveBeenCalled()
    onlineState.mockRestore()
  })

  it('creates a searchable tag directly from a contact sheet frame', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    await database.saveRoll(roll, [photo])
    render(<FrameIndexApp database={database} ownerId="jo" />)

    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    await user.click(screen.getByRole('button', { name: '编辑标签 frame-01.jpg' }))
    await user.type(screen.getByLabelText('新标签名称 frame-01.jpg'), '夜雨')
    await user.click(screen.getByRole('button', { name: '创建并添加标签' }))
    await user.click(screen.getByRole('button', { name: /^搜索$/ }))
    await user.type(screen.getByLabelText('检索档案'), '夜雨')

    expect(screen.getByText('frame-01.jpg')).toBeInTheDocument()
    const snapshot = await database.getSnapshot()
    expect(snapshot.tags[0]?.name).toBe('夜雨')
    expect(snapshot.photos[0]?.tagIds).toEqual([snapshot.tags[0]?.id])
  })

  it('creates a new tag locally while offline and queues its definition before assignment', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const onlineState = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    const remote = createRemote()
    await database.saveRoll(roll, [photo])
    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} />)

    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    await user.click(screen.getByRole('button', { name: '编辑标签 frame-01.jpg' }))
    await user.type(screen.getByLabelText('新标签名称 frame-01.jpg'), '夜雨')
    await user.click(screen.getByRole('button', { name: '创建并添加标签' }))

    const local = await database.getSnapshot()
    expect(local.tags).toEqual([expect.objectContaining({ ownerId: 'jo', name: '夜雨' })])
    expect(local.photos[0]?.tagIds).toEqual([local.tags[0]?.id])
    expect((await database.getQueuedMutations()).map((mutation) => mutation.type)).toEqual([
      'tag.upsert',
      'tag.add'
    ])
    expect(remote.saveTag).not.toHaveBeenCalled()
    expect(remote.flushMutations).not.toHaveBeenCalled()
    onlineState.mockRestore()
  })

  it('keeps a new local tag queued when the online flush fails', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const remote = createRemote()
    vi.mocked(remote.flushMutations).mockImplementation(async (store) => {
      if ((await store.getQueuedMutations()).length > 0) throw new Error('offline')
      return 0
    })
    await database.saveRoll(roll, [photo])
    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} />)

    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    await user.click(screen.getByRole('button', { name: '编辑标签 frame-01.jpg' }))
    await user.type(screen.getByLabelText('新标签名称 frame-01.jpg'), '夜雨')
    await user.click(screen.getByRole('button', { name: '创建并添加标签' }))

    expect(await screen.findByRole('status')).toHaveTextContent('标签已保存在本地，将在联网后同步。')
    const local = await database.getSnapshot()
    expect(local.tags[0]).toMatchObject({ ownerId: 'jo', name: '夜雨' })
    expect(local.photos[0]?.tagIds).toEqual([local.tags[0]?.id])
    expect(await database.getQueuedMutations()).toHaveLength(2)
    expect(remote.saveTag).not.toHaveBeenCalled()
  })

  it('moves a roll to the 30-day trash and restores it from settings', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    await database.saveRoll(roll, [photo])
    render(<FrameIndexApp database={database} ownerId="jo" />)

    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    await user.click(screen.getByRole('button', { name: '移到回收站' }))
    expect(await screen.findByText('你的第一卷，从这里开始')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^设置$/ }))
    await user.click(screen.getByRole('button', { name: '恢复 雨后街行' }))
    await user.click(screen.getByRole('button', { name: /^胶卷$/ }))

    expect(await screen.findByRole('button', { name: '打开胶卷 雨后街行' })).toBeInTheDocument()
    expect((await database.getSnapshot()).rolls[0]?.deletedAt).toBeNull()
  })

  it('creates a Baidu roll only after reviewing and confirming the first sync', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const folder: RemoteFolder = {
      id: 'shanghai-rain', name: '上海雨夜', path: '/胶片/上海雨夜',
      webUrl: 'https://pan.baidu.com/disk/main#/index?path=%2F胶片%2F上海雨夜'
    }
    let pendingRoll: Roll | null = null
    const syncRun: SyncRun = {
      id: 'sync-1', ownerId: 'jo', rollId: '', status: 'planned',
      expiresAt: '2099-08-27T00:00:00.000Z', createdAt: '2026-08-26T00:00:00.000Z', completedAt: null,
      diff: {
        added: [{
          key: '001', displayName: '001', conflict: null,
          assets: [
            { id: 'jpeg-1', name: '001.jpg', path: '/胶片/上海雨夜/001.jpg', mimeType: 'image/jpeg', sizeBytes: 10, modifiedAt: '2026-08-26T00:00:00.000Z', revision: 'r1', webUrl: 'https://pan.baidu.com/disk/main#/index?path=%2F001.jpg', role: 'preview' },
            { id: 'tiff-1', name: '001.tif', path: '/胶片/上海雨夜/001.tif', mimeType: 'image/tiff', sizeBytes: 20, modifiedAt: '2026-08-26T00:00:00.000Z', revision: 'r1', webUrl: null, role: 'master' },
            { id: 'raw-1', name: '001.ARW', path: '/胶片/上海雨夜/001.ARW', mimeType: 'image/x-sony-arw', sizeBytes: 30, modifiedAt: '2026-08-26T00:00:00.000Z', revision: 'r1', webUrl: null, role: 'raw' }
          ]
        }], updated: [], restored: [], missingAssetIds: [], conflicts: []
      }
    }
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      folders: vi.fn().mockResolvedValue({ items: [folder], nextCursor: null }),
      createRollSource: vi.fn().mockImplementation(async (createdRoll: Roll) => {
        pendingRoll = createdRoll
        return { ...syncRun, rollId: createdRoll.id }
      }),
      applySync: vi.fn().mockResolvedValue(undefined)
    } as unknown as BaiduClient
    const remote = createRemote()
    const previewFile = vi.fn()
    vi.mocked(remote.loadSnapshot).mockImplementation(async (): Promise<ArchiveSnapshot> => {
      const createdRoll = pendingRoll
      if (!createdRoll) throw new Error('roll was not created')
      const readyRoll = { ...createdRoll, importStatus: 'ready' as const }
      return {
        rolls: [readyRoll],
        photos: [{ ...photo, id: 'remote-photo-1', rollId: readyRoll.id, frameNumber: '001', originalFilename: '001.jpg', previewUrl: '/previews/001.jpg' }],
        tags: [], collections: [], cloudConnections: [baiduConnection],
        rollSources: [{ rollId: readyRoll.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: folder.id, folderPath: folder.path, folderWebUrl: folder.webUrl, recursive: true, syncStatus: 'idle', lastSyncedAt: '2026-08-26T08:30:00.000Z' }],
        photoAssets: syncRun.diff.added[0]!.assets.map((asset, index) => ({
          id: `asset-${index}`, ownerId: 'jo', photoId: 'remote-photo-1', connectionId: 'connection-1', providerFileId: asset.id,
          filename: asset.name, relativePath: asset.path, extension: asset.name.split('.').pop()!, mimeType: asset.mimeType,
          assetRole: asset.role, sizeBytes: asset.sizeBytes, remoteModifiedAt: asset.modifiedAt, remoteRevision: asset.revision,
          webUrl: asset.webUrl, sourceStatus: 'active', previewStatus: 'ready', previewError: '', missingSince: null
        })),
        syncRuns: [{ ...syncRun, rollId: readyRoll.id, status: 'completed', completedAt: '2026-08-26T08:30:00.000Z' }]
      }
    })

    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} baiduClient={baiduClient} previewFile={previewFile} />)
    await user.click(await screen.findByRole('button', { name: '导入第一卷' }))
    await user.click(screen.getByRole('radio', { name: '百度网盘文件夹' }))
    await user.click(screen.getByRole('button', { name: '选择百度网盘文件夹' }))
    await user.click(await screen.findByRole('button', { name: '选择文件夹 上海雨夜' }))
    expect(screen.getByText('/胶片/上海雨夜')).toBeInTheDocument()
    expect(screen.queryByLabelText('JPEG 预览')).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('卷名'), '上海雨夜')
    await user.selectOptions(screen.getByLabelText('胶片型号'), 'Kodak Portra 400')
    await user.click(screen.getByRole('button', { name: '检查并创建胶卷' }))

    expect(await screen.findByText('新增 1 · 更新 0 · 失联 0 · 冲突 0')).toBeInTheDocument()
    expect((await database.getSnapshot()).rolls[0]?.importStatus).toBe('draft')
    await user.click(screen.getByRole('button', { name: '确认并应用同步' }))

    expect(await screen.findByRole('button', { name: '打开胶卷 上海雨夜' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /新建胶卷/ })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: '打开胶卷 上海雨夜' }))
    expect(screen.getAllByText('001.jpg')).toHaveLength(1)
    expect(screen.getByText('3 个源资产')).toBeInTheDocument()
    expect(previewFile).not.toHaveBeenCalled()
    expect((await database.getSnapshot()).rolls[0]?.importStatus).toBe('ready')
  })

  it('keeps favorite and tag controls intact when every source asset is missing', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const source: RollSource = {
      rollId: roll.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: 'folder-1',
      folderPath: '/胶片/雨后街行', folderWebUrl: null, recursive: true, syncStatus: 'idle', lastSyncedAt: null
    }
    const asset: PhotoAsset = {
      id: 'asset-1', ownerId: 'jo', photoId: photo.id, connectionId: 'connection-1', providerFileId: 'file-1',
      filename: 'frame-01.jpg', relativePath: '/胶片/雨后街行/frame-01.jpg', extension: 'jpg', mimeType: 'image/jpeg',
      assetRole: 'preview', sizeBytes: 10, remoteModifiedAt: '2026-08-26T00:00:00.000Z', remoteRevision: 'r1',
      webUrl: null, sourceStatus: 'missing', previewStatus: 'ready', previewError: '', missingSince: '2026-08-26T08:00:00.000Z'
    }
    await database.replaceSnapshot({
      rolls: [roll], photos: [{ ...photo, favorite: true, tagIds: ['tag-1'] }],
      tags: [{ id: 'tag-1', ownerId: 'jo', name: '夜雨', color: '#e33c2f' }], collections: [],
      cloudConnections: [baiduConnection], rollSources: [source], photoAssets: [asset], syncRuns: []
    })

    render(<FrameIndexApp database={database} ownerId="jo" />)
    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))

    expect(screen.getByText('源文件不可用')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '取消收藏 frame-01.jpg' })).toBeEnabled()
    expect(screen.getByText('夜雨')).toBeInTheDocument()
    expect(screen.getByText('远程服务不可用')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /手动同步/ })).toBeDisabled()
  })

  it('keeps initial review open on abandon failure, then releases the folder and local draft on retry', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const folder: RemoteFolder = { id: 'folder-1', name: 'Film', path: '/Film', webUrl: null }
    const run: SyncRun = {
      id: 'sync-create', ownerId: 'jo', rollId: '', status: 'planned',
      expiresAt: '2099-08-27T00:00:00.000Z', createdAt: '2026-08-26T00:00:00.000Z', completedAt: null,
      diff: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] }
    }
    const abandonRollSource = vi.fn()
      .mockRejectedValueOnce(new Error('temporary'))
      .mockResolvedValueOnce(undefined)
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      folders: vi.fn().mockResolvedValue({ items: [folder], nextCursor: null }),
      createRollSource: vi.fn().mockImplementation(async (createdRoll: Roll) => ({ ...run, rollId: createdRoll.id })),
      abandonRollSource
    } as unknown as BaiduClient

    render(<FrameIndexApp database={database} ownerId="jo" remote={createRemote()} baiduClient={baiduClient} />)
    const opener = await screen.findByRole('button', { name: '导入第一卷' })
    await user.click(opener)
    await user.click(screen.getByRole('radio', { name: '百度网盘文件夹' }))
    await user.click(screen.getByRole('button', { name: '选择百度网盘文件夹' }))
    await user.click(await screen.findByRole('button', { name: '选择文件夹 Film' }))
    await user.type(screen.getByLabelText('卷名'), '待取消远程卷')
    await user.selectOptions(screen.getByLabelText('胶片型号'), 'Kodak Portra 400')
    await user.click(screen.getByRole('button', { name: '检查并创建胶卷' }))
    await screen.findByRole('heading', { name: '确认同步变更' })

    act(() => window.dispatchEvent(new Event('offline')))
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '确认并应用同步' })).toBeDisabled()
    act(() => window.dispatchEvent(new Event('online')))
    await user.click(await screen.findByRole('button', { name: '取消' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('无法取消远程建卷')
    expect((await database.getSnapshot()).rolls).toHaveLength(1)
    expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement)

    await user.click(screen.getByRole('button', { name: '取消' }))
    await vi.waitFor(() => expect(screen.queryByRole('heading', { name: '确认同步变更' })).not.toBeInTheDocument())
    expect((await database.getSnapshot()).rolls).toEqual([])
    expect(abandonRollSource).toHaveBeenCalledTimes(2)
    const currentOpener = screen.getByRole('button', { name: '导入第一卷' })
    expect(currentOpener).toHaveFocus()
  })

  it('restores a pending remote draft review after reload and can abandon it safely', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const draft = {
      ...roll, importStatus: 'draft' as const, title: '待确认远程卷',
      createdAt: '2026-08-27T09:00:00.000Z', updatedAt: '2026-08-27T09:00:00.000Z'
    }
    const source: RollSource = {
      rollId: draft.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: 'folder-1',
      folderPath: '/Film/Pending', folderWebUrl: null, recursive: true, syncStatus: 'planning', lastSyncedAt: null
    }
    const run: SyncRun = {
      id: 'restored-create', ownerId: 'jo', rollId: draft.id, status: 'planned',
      expiresAt: '2099-08-27T00:00:00.000Z', createdAt: '2026-08-27T09:00:00.000Z', completedAt: null,
      diff: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] }
    }
    await database.replaceSnapshot({
      rolls: [draft], photos: [], tags: [], collections: [], cloudConnections: [baiduConnection],
      rollSources: [source], photoAssets: [], syncRuns: [run]
    })
    const abandonRollSource = vi.fn().mockResolvedValue(undefined)
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      abandonRollSource
    } as unknown as BaiduClient

    render(<FrameIndexApp database={database} ownerId="jo" remote={createRemote()} baiduClient={baiduClient} />)

    expect(await screen.findByRole('heading', { name: '确认同步变更' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '取消' }))

    await vi.waitFor(() => expect(screen.queryByRole('heading', { name: '确认同步变更' })).not.toBeInTheDocument())
    expect(abandonRollSource).toHaveBeenCalledWith(draft.id)
    expect((await database.getSnapshot()).rolls).toEqual([])
  })

  it('restores a pending remote draft review after reload and can continue it', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const draft = {
      ...roll, importStatus: 'draft' as const, title: '待继续远程卷',
      createdAt: '2026-08-27T09:00:00.000Z', updatedAt: '2026-08-27T09:00:00.000Z'
    }
    const source: RollSource = {
      rollId: draft.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: 'folder-1',
      folderPath: '/Film/Pending', folderWebUrl: null, recursive: true, syncStatus: 'planning', lastSyncedAt: null
    }
    const run: SyncRun = {
      id: 'restored-continue', ownerId: 'jo', rollId: draft.id, status: 'planned',
      expiresAt: '2099-08-27T00:00:00.000Z', createdAt: '2026-08-27T09:00:00.000Z', completedAt: null,
      diff: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] }
    }
    const completed = { ...run, status: 'completed' as const, completedAt: '2026-08-27T09:01:00.000Z' }
    await database.replaceSnapshot({
      rolls: [draft], photos: [], tags: [], collections: [], cloudConnections: [baiduConnection],
      rollSources: [source], photoAssets: [], syncRuns: [run]
    })
    const remote = createRemote()
    vi.mocked(remote.loadSnapshot).mockResolvedValue({
      rolls: [{ ...draft, importStatus: 'ready' }], photos: [], tags: [], collections: [],
      cloudConnections: [baiduConnection], rollSources: [{ ...source, syncStatus: 'idle' }],
      photoAssets: [], syncRuns: [completed]
    })
    const applySync = vi.fn().mockResolvedValue(undefined)
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      applySync
    } as unknown as BaiduClient

    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} baiduClient={baiduClient} />)

    expect(await screen.findByRole('heading', { name: '确认同步变更' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '确认并应用同步' }))

    await vi.waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已创建远程胶卷'))
    expect(applySync).toHaveBeenCalledWith(draft.id, run.id)
    expect((await database.getSnapshot()).rolls[0]?.importStatus).toBe('ready')
  })

  it('restores an expired remote draft plan and regenerates it after refresh', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const draft = {
      ...roll, importStatus: 'draft' as const, title: '过期待确认卷',
      createdAt: '2026-08-27T09:00:00.000Z', updatedAt: '2026-08-27T09:00:00.000Z'
    }
    const source: RollSource = {
      rollId: draft.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: 'folder-1',
      folderPath: '/Film/Expired', folderWebUrl: null, recursive: true, syncStatus: 'planning', lastSyncedAt: null
    }
    const expired: SyncRun = {
      id: 'expired-create', ownerId: 'jo', rollId: draft.id, status: 'expired',
      expiresAt: '2026-08-26T00:00:00.000Z', createdAt: '2026-08-26T00:00:00.000Z', completedAt: null,
      diff: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] }
    }
    const refreshed = {
      ...expired, id: 'refreshed-create', status: 'planned' as const, expiresAt: '2099-08-27T00:00:00.000Z'
    }
    await database.replaceSnapshot({
      rolls: [draft], photos: [], tags: [], collections: [], cloudConnections: [baiduConnection],
      rollSources: [source], photoAssets: [], syncRuns: [expired]
    })
    const planSync = vi.fn().mockResolvedValue(refreshed)
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      planSync,
      abandonRollSource: vi.fn()
    } as unknown as BaiduClient

    render(<FrameIndexApp database={database} ownerId="jo" remote={createRemote()} baiduClient={baiduClient} />)

    await user.click(await screen.findByRole('button', { name: '重新生成同步计划' }))
    expect(planSync).toHaveBeenCalledWith(draft.id)
    expect(await screen.findByRole('button', { name: '确认并应用同步' })).toBeEnabled()
    expect((await database.getSnapshot()).rolls[0]?.importStatus).toBe('draft')
  })

  it('restores a failed remote draft plan and still offers a safe abandon', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const draft = {
      ...roll, importStatus: 'draft' as const, title: '失败待确认卷',
      createdAt: '2026-08-27T09:00:00.000Z', updatedAt: '2026-08-27T09:00:00.000Z'
    }
    const source: RollSource = {
      rollId: draft.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: 'folder-1',
      folderPath: '/Film/Failed', folderWebUrl: null, recursive: true, syncStatus: 'error', lastSyncedAt: null
    }
    const failed: SyncRun = {
      id: 'failed-create', ownerId: 'jo', rollId: draft.id, status: 'failed',
      expiresAt: '2099-08-27T00:00:00.000Z', createdAt: '2026-08-27T09:00:00.000Z', completedAt: null,
      diff: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] }
    }
    await database.replaceSnapshot({
      rolls: [draft], photos: [], tags: [], collections: [], cloudConnections: [baiduConnection],
      rollSources: [source], photoAssets: [], syncRuns: [failed]
    })
    const abandonRollSource = vi.fn().mockResolvedValue(undefined)
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      planSync: vi.fn(),
      abandonRollSource
    } as unknown as BaiduClient

    render(<FrameIndexApp database={database} ownerId="jo" remote={createRemote()} baiduClient={baiduClient} />)

    expect(await screen.findByRole('button', { name: '重新生成同步计划' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '取消' }))
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(abandonRollSource).toHaveBeenCalledWith(draft.id)
    expect((await database.getSnapshot()).rolls).toEqual([])
  })

  it('offers an owner retry when a remote preview failed', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const asset: PhotoAsset = {
      id: 'asset-1', ownerId: 'jo', photoId: photo.id, connectionId: 'connection-1', providerFileId: 'file-1',
      filename: 'frame-01.ARW', relativePath: '/胶片/雨后街行/frame-01.ARW', extension: 'ARW', mimeType: 'image/x-sony-arw',
      assetRole: 'raw', sizeBytes: 10, remoteModifiedAt: '2026-08-26T00:00:00.000Z', remoteRevision: 'r1',
      webUrl: null, sourceStatus: 'unreadable', previewStatus: 'failed', previewError: 'RAW 解码失败', missingSince: null
    }
    await database.replaceSnapshot({
      rolls: [roll], photos: [photo], tags: [], collections: [], cloudConnections: [baiduConnection],
      rollSources: [{ rollId: roll.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: 'folder-1', folderPath: '/胶片/雨后街行', folderWebUrl: null, recursive: true, syncStatus: 'error', lastSyncedAt: null }],
      photoAssets: [asset], syncRuns: []
    })
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      retryPreview: vi.fn().mockResolvedValue(undefined)
    } as unknown as BaiduClient

    render(<FrameIndexApp database={database} ownerId="jo" baiduClient={baiduClient} remote={createRemote()} />)
    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    expect(screen.getByText('RAW 解码失败')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重试预览 frame-01.jpg' }))

    expect(await screen.findByRole('status')).toHaveTextContent('已提交 frame-01.jpg 的预览重试。')
  })

  it('reviews manual sync, keeps cancellation inert, and disables remote actions offline', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const source: RollSource = {
      rollId: roll.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: 'folder-1',
      folderPath: '/胶片/雨后街行', folderWebUrl: 'https://pan.baidu.com/disk/main#/index?path=%2F胶片%2F雨后街行',
      recursive: true, syncStatus: 'idle', lastSyncedAt: '2026-08-26T08:30:00.000Z'
    }
    const run: SyncRun = {
      id: 'manual-sync-1', ownerId: 'jo', rollId: roll.id, status: 'planned',
      expiresAt: '2099-08-27T00:00:00.000Z', createdAt: '2026-08-26T09:00:00.000Z', completedAt: null,
      diff: { added: [], updated: [], restored: [], missingAssetIds: ['file-1'], conflicts: [] }
    }
    const initialSnapshot: ArchiveSnapshot = {
      rolls: [roll], photos: [photo], tags: [], collections: [], cloudConnections: [baiduConnection],
      rollSources: [source], photoAssets: [], syncRuns: []
    }
    await database.replaceSnapshot(initialSnapshot)
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      planSync: vi.fn().mockResolvedValue(run),
      applySync: vi.fn().mockResolvedValue(undefined)
    } as unknown as BaiduClient
    const remote = createRemote()
    vi.mocked(remote.loadSnapshot).mockResolvedValue({
      ...initialSnapshot,
      rollSources: [{ ...source, lastSyncedAt: '2026-08-26T09:01:00.000Z' }],
      syncRuns: [{ ...run, status: 'completed', completedAt: '2026-08-26T09:01:00.000Z' }]
    })

    render(<FrameIndexApp database={database} ownerId="jo" baiduClient={baiduClient} remote={remote} />)
    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    const openFolder = screen.getByRole('link', { name: '在百度网盘打开' })
    expect(openFolder).toHaveAttribute('target', '_blank')
    expect(openFolder).toHaveAttribute('rel', expect.stringContaining('noreferrer'))
    expect(openFolder).toHaveAttribute('rel', expect.stringContaining('noopener'))

    act(() => window.dispatchEvent(new Event('offline')))
    expect(await screen.findByText('需要联网')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '在百度网盘打开' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /手动同步/ })).toBeDisabled()
    act(() => window.dispatchEvent(new Event('online')))

    const manualSync = await screen.findByRole('button', { name: /手动同步/ })
    await user.click(manualSync)
    expect(await screen.findByText('新增 0 · 更新 0 · 失联 1 · 冲突 0')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('heading', { name: '确认同步变更' })).not.toBeInTheDocument()
    expect(manualSync).toHaveFocus()
    expect((await database.getSnapshot()).syncRuns).toEqual([])

    await user.click(screen.getByRole('button', { name: /手动同步/ }))
    await user.click(await screen.findByRole('button', { name: '确认并应用同步' }))
    await vi.waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已同步 雨后街行'))
    expect(screen.getByRole('button', { name: /手动同步/ })).toHaveFocus()
    expect((await database.getSnapshot()).syncRuns[0]?.status).toBe('completed')
  })

  it('keeps a cached Baidu photo and local favorite/tag queue usable while every remote action is offline', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const onlineState = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true)
    const tag = { id: 'tag-street', ownerId: 'jo', name: '街头', color: '#e33c2f' }
    const source: RollSource = {
      rollId: roll.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: 'folder-1',
      folderPath: '/胶片/雨后街行', folderWebUrl: 'https://pan.baidu.com/folder-1', recursive: true,
      syncStatus: 'idle', lastSyncedAt: '2026-08-26T08:30:00.000Z'
    }
    const asset: PhotoAsset = {
      id: 'asset-1', ownerId: 'jo', photoId: photo.id, connectionId: 'connection-1', providerFileId: 'file-1',
      filename: 'frame-01.ARW', relativePath: 'raw/frame-01.ARW', extension: '.arw', mimeType: 'image/x-sony-arw',
      assetRole: 'raw', sizeBytes: 10, remoteModifiedAt: '2026-08-26T00:00:00.000Z', remoteRevision: 'r1',
      webUrl: 'https://pan.baidu.com/file-1', sourceStatus: 'active', previewStatus: 'failed',
      previewError: '使用缓存缩略图', missingSince: null
    }
    await database.replaceSnapshot({
      rolls: [roll], photos: [photo], tags: [tag], collections: [], cloudConnections: [baiduConnection],
      rollSources: [source], photoAssets: [asset], syncRuns: []
    })
    const remote = createRemote()
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      planSync: vi.fn(),
      retryPreview: vi.fn(),
      folders: vi.fn()
    } as unknown as BaiduClient

    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} baiduClient={baiduClient} />)
    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    await vi.waitFor(() => expect(baiduClient.connection).toHaveBeenCalledOnce())
    const flushCallsBeforeOffline = vi.mocked(remote.flushMutations).mock.calls.length

    onlineState.mockReturnValue(false)
    act(() => window.dispatchEvent(new Event('offline')))

    expect(await screen.findByText('需要联网')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '撑伞的人' })).toHaveAttribute('src', photo.previewUrl)
    expect(screen.getByRole('button', { name: '在百度网盘打开' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /手动同步/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: '重试预览 frame-01.jpg' })).toBeDisabled()
    await user.click(screen.getByText('1 个源资产'))
    expect(screen.getByRole('button', { name: '在百度网盘打开 frame-01.ARW' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: '收藏 frame-01.jpg' }))
    await user.click(screen.getByRole('button', { name: '编辑标签 frame-01.jpg' }))
    await user.click(screen.getByRole('button', { name: /街头/ }))

    expect((await database.getSnapshot()).photos[0]).toMatchObject({ favorite: true, tagIds: ['tag-street'] })
    expect(await database.getQueuedMutations()).toHaveLength(2)
    expect(remote.flushMutations).toHaveBeenCalledTimes(flushCallsBeforeOffline)

    await user.click(screen.getByRole('button', { name: /^设置$/ }))
    expect(screen.getByRole('button', { name: '选择胶卷文件夹' })).toBeDisabled()
    onlineState.mockRestore()
  })

  it('drains a mutation queued while the current online flush is still in flight', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    await database.saveRoll(roll, [photo])
    let releaseFirstMutationFlush!: () => void
    const firstMutationFlush = new Promise<void>((resolve) => { releaseFirstMutationFlush = resolve })
    let heldMutationFlush = false
    const remote = createRemote()
    vi.mocked(remote.flushMutations).mockImplementation(async (store) => {
      const queued = await store.getQueuedMutations()
      if (queued.length > 0 && !heldMutationFlush) {
        heldMutationFlush = true
        await firstMutationFlush
      }
      await store.clearQueuedMutations(queued.map((mutation) => mutation.id))
      return queued.length
    })

    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} />)
    await vi.waitFor(() => expect(remote.flushMutations).toHaveBeenCalledTimes(1))
    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    await user.click(screen.getByRole('button', { name: '收藏 frame-01.jpg' }))
    await vi.waitFor(() => expect(remote.flushMutations).toHaveBeenCalledTimes(2))
    await user.click(await screen.findByRole('button', { name: '取消收藏 frame-01.jpg' }))
    await vi.waitFor(async () => expect(await database.getQueuedMutations()).toHaveLength(1))

    releaseFirstMutationFlush()

    await vi.waitFor(() => expect(remote.flushMutations).toHaveBeenCalledTimes(3))
    await vi.waitFor(async () => expect(await database.getQueuedMutations()).toEqual([]))
  })

  it('keeps queued favorite and tag overlays when a racing flush fails during post-apply hydration', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const tag = { id: 'tag-1', ownerId: 'jo', name: '夜雨', color: '#e33c2f' }
    const source: RollSource = {
      rollId: roll.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: 'folder-1',
      folderPath: '/Film', folderWebUrl: null, recursive: true, syncStatus: 'idle', lastSyncedAt: null
    }
    const initial: ArchiveSnapshot = {
      rolls: [roll], photos: [photo], tags: [tag], collections: [], cloudConnections: [baiduConnection],
      rollSources: [source], photoAssets: [], syncRuns: []
    }
    await database.replaceSnapshot(initial)
    await database.setFavorite(photo.id, true, 1)
    await database.setPhotoTag(photo.id, tag.id, true, 2)
    let rejectFlush!: (error: Error) => void
    const racingFlush = new Promise<number>((_resolve, reject) => { rejectFlush = reject })
    const remote = createRemote()
    vi.mocked(remote.flushMutations).mockReturnValue(racingFlush)
    vi.mocked(remote.loadSnapshot).mockResolvedValue(initial)
    const run: SyncRun = {
      id: 'sync-race', ownerId: 'jo', rollId: roll.id, status: 'planned',
      expiresAt: '2099-08-27T00:00:00.000Z', createdAt: '2026-08-26T09:00:00.000Z', completedAt: null,
      diff: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] }
    }
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      planSync: vi.fn().mockResolvedValue(run),
      applySync: vi.fn().mockResolvedValue(undefined)
    } as unknown as BaiduClient

    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} baiduClient={baiduClient} />)
    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    await user.click(await screen.findByRole('button', { name: /手动同步/ }))
    await user.click(await screen.findByRole('button', { name: '确认并应用同步' }))
    await vi.waitFor(() => expect(baiduClient.applySync).toHaveBeenCalledOnce())
    rejectFlush(new Error('offline queue unavailable'))

    await vi.waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已同步 雨后街行'))
    expect((await database.getSnapshot()).photos[0]).toMatchObject({ favorite: true, tagIds: [tag.id] })
    expect(await database.getQueuedMutations()).toHaveLength(2)
    expect(remote.flushMutations).toHaveBeenCalledTimes(1)
  })

  it('refreshes plan state after the server rejects apply as expired', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const source: RollSource = {
      rollId: roll.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: 'folder-1',
      folderPath: '/Film', folderWebUrl: null, recursive: true, syncStatus: 'idle', lastSyncedAt: null
    }
    await database.replaceSnapshot({
      rolls: [roll], photos: [photo], tags: [], collections: [], cloudConnections: [baiduConnection],
      rollSources: [source], photoAssets: [], syncRuns: []
    })
    const firstRun: SyncRun = {
      id: 'sync-old', ownerId: 'jo', rollId: roll.id, status: 'planned',
      expiresAt: '2099-08-27T00:00:00.000Z', createdAt: '2026-08-26T09:00:00.000Z', completedAt: null,
      diff: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] }
    }
    const refreshedRun = { ...firstRun, id: 'sync-new', expiresAt: '2099-08-28T00:00:00.000Z' }
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      planSync: vi.fn().mockResolvedValueOnce(firstRun).mockResolvedValueOnce(refreshedRun),
      applySync: vi.fn().mockRejectedValue(new BaiduClientError('SYNC_PLAN_EXPIRED'))
    } as unknown as BaiduClient

    render(<FrameIndexApp database={database} ownerId="jo" remote={createRemote()} baiduClient={baiduClient} />)
    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    await user.click(await screen.findByRole('button', { name: /手动同步/ }))
    await user.click(await screen.findByRole('button', { name: '确认并应用同步' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('已重新生成')
    expect(baiduClient.planSync).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('heading', { name: '确认同步变更' })).toBeInTheDocument()
  })

  it('does not report a completed sync as failed when the following snapshot refresh fails', async () => {
    const user = userEvent.setup()
    const database = createDatabase()
    const source: RollSource = {
      rollId: roll.id, ownerId: 'jo', connectionId: 'connection-1', provider: 'baidu', folderId: 'folder-1',
      folderPath: '/Film', folderWebUrl: null, recursive: true, syncStatus: 'idle', lastSyncedAt: null
    }
    await database.replaceSnapshot({
      rolls: [roll], photos: [photo], tags: [], collections: [], cloudConnections: [baiduConnection],
      rollSources: [source], photoAssets: [], syncRuns: []
    })
    const run: SyncRun = {
      id: 'sync-applied', ownerId: 'jo', rollId: roll.id, status: 'planned',
      expiresAt: '2099-08-27T00:00:00.000Z', createdAt: '2026-08-26T09:00:00.000Z', completedAt: null,
      diff: { added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [] }
    }
    const remote = createRemote()
    vi.mocked(remote.loadSnapshot).mockRejectedValue(new Error('snapshot unavailable'))
    const baiduClient = {
      connection: vi.fn().mockResolvedValue(baiduConnection),
      planSync: vi.fn().mockResolvedValue(run),
      applySync: vi.fn().mockResolvedValue(undefined)
    } as unknown as BaiduClient

    render(<FrameIndexApp database={database} ownerId="jo" remote={remote} baiduClient={baiduClient} />)
    await user.click(await screen.findByRole('button', { name: '打开胶卷 雨后街行' }))
    await user.click(await screen.findByRole('button', { name: /手动同步/ }))
    await user.click(await screen.findByRole('button', { name: '确认并应用同步' }))

    expect(await screen.findByRole('status')).toHaveTextContent('已同步 雨后街行，但列表刷新失败，请刷新页面。')
    expect(screen.queryByRole('heading', { name: '确认同步变更' })).not.toBeInTheDocument()
    expect(baiduClient.applySync).toHaveBeenCalledOnce()
  })
})
