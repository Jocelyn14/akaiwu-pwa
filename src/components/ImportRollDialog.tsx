import { useState, type FormEvent } from 'react'
import type { RemoteFolder } from '@frame-index/baidu-contracts'
import { ArrowDown, ArrowUp, Cloud, X } from 'lucide-react'
import { classifyImportFiles } from '../domain/import'
import type { FilmFormat, Roll } from '../domain/types'
import { BaiduFolderPicker, type FolderPage } from './BaiduFolderPicker'

export interface RollMetadata {
  title: string
  filmStock: string
  format: FilmFormat
  iso: string
  shotFrom: string
  shotTo: string
  location: string
  camera: string
  lens: string
  developmentDate: string
  developmentProcess: string
  scanDate: string
  scanMethod: string
  lab: string
  sourceLocation: string
  notes: string
}

export type RollImportInput = RollMetadata & (
  | { sourceType: 'local'; files: File[] }
  | { sourceType: 'baidu'; folder: RemoteFolder }
)

interface BaiduImportOption {
  online: boolean
  status: 'connected' | 'needs_reauth' | 'loading' | 'error' | 'disconnected'
  loadFolders: (parentId: string, cursor: string | null, signal: AbortSignal) => Promise<FolderPage>
}

interface ImportRollDialogProps {
  busy: boolean
  baidu?: BaiduImportOption
  initialRoll?: Roll
  onClose: () => void
  onPublish?: (input: RollImportInput) => Promise<void>
  onSave?: (input: RollMetadata) => Promise<void>
}

type PresetFieldName = 'filmStock' | 'developmentProcess' | 'scanMethod'

interface PresetFieldProps {
  label: string
  value: string
  options: string[]
  custom: boolean
  customLabel: string
  required?: boolean
  onSelect: (value: string) => void
  onCustomChange: (value: string) => void
}

const filmStockOptions = [
  'Kodak Portra 400', 'Kodak Portra 160', 'Kodak Gold 200', 'Kodak ColorPlus 200',
  'Kodak Ultramax 400', 'Kodak Ektar 100', 'Kodak Tri-X 400', 'Fujifilm 400',
  'Ilford HP5 Plus', 'Ilford FP4 Plus', 'Cinestill 800T', 'Fomapan 100'
]
const developmentProcessOptions = ['C-41', 'E-6', 'ECN-2', '黑白（B&W）']
const scanMethodOptions = ['Noritsu', 'Frontier', '相机翻拍', '平板扫描', '滚筒扫描']

function PresetField({
  label, value, options, custom, customLabel, required = false, onSelect, onCustomChange
}: PresetFieldProps) {
  return (
    <div className="preset-field">
      <label>
        <span>{label}</span>
        <select required={required} value={custom ? 'other' : value} onChange={(event) => onSelect(event.target.value)}>
          <option value="">{required ? '请选择' : '未填写'}</option>
          {options.map((option) => <option key={option} value={option}>{option}</option>)}
          <option value="other">其他</option>
        </select>
      </label>
      {custom && (
        <label>
          <span>{customLabel}</span>
          <input required value={value} onChange={(event) => onCustomChange(event.target.value)} />
        </label>
      )}
    </div>
  )
}

const initialForm: RollMetadata = {
  title: '', filmStock: '', format: '35mm', iso: '', shotFrom: '', shotTo: '',
  location: '', camera: '', lens: '', developmentDate: '', developmentProcess: '',
  scanDate: '', scanMethod: '', lab: '', sourceLocation: '', notes: ''
}

export function ImportRollDialog({ busy, baidu, initialRoll, onClose, onPublish, onSave }: ImportRollDialogProps) {
  const editing = Boolean(initialRoll)
  const [form, setForm] = useState<RollMetadata>(() => initialRoll ? {
    title: initialRoll.title, filmStock: initialRoll.filmStock, format: initialRoll.format,
    iso: initialRoll.iso?.toString() ?? '', shotFrom: initialRoll.shotFrom, shotTo: initialRoll.shotTo,
    location: initialRoll.location, camera: initialRoll.camera, lens: initialRoll.lens,
    developmentDate: initialRoll.developmentDate, developmentProcess: initialRoll.developmentProcess,
    scanDate: initialRoll.scanDate, scanMethod: initialRoll.scanMethod, lab: initialRoll.lab,
    sourceLocation: initialRoll.sourceLocation, notes: initialRoll.notes
  } : initialForm)
  const [sourceType, setSourceType] = useState<'local' | 'baidu'>('local')
  const [files, setFiles] = useState<File[]>([])
  const [fileErrors, setFileErrors] = useState<string[]>([])
  const [selectedFolder, setSelectedFolder] = useState<RemoteFolder | null>(null)
  const [folderPickerOpen, setFolderPickerOpen] = useState(false)
  const [customFields, setCustomFields] = useState<Record<PresetFieldName, boolean>>(() => ({
    filmStock: Boolean(initialRoll?.filmStock && !filmStockOptions.includes(initialRoll.filmStock)),
    developmentProcess: Boolean(initialRoll?.developmentProcess && !developmentProcessOptions.includes(initialRoll.developmentProcess)),
    scanMethod: Boolean(initialRoll?.scanMethod && !scanMethodOptions.includes(initialRoll.scanMethod))
  }))

  function update(name: keyof typeof form, value: string) {
    setForm((current) => ({ ...current, [name]: value }))
  }

  function selectPreset(name: PresetFieldName, value: string) {
    const custom = value === 'other'
    setCustomFields((current) => ({ ...current, [name]: custom }))
    update(name, custom ? '' : value)
  }

  function moveFile(index: number, direction: -1 | 1) {
    const destination = index + direction
    if (destination < 0 || destination >= files.length) return
    setFiles((current) => {
      const ordered = [...current]
      const [file] = ordered.splice(index, 1)
      if (file) ordered.splice(destination, 0, file)
      return ordered
    })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (editing && onSave) {
      await onSave(form)
      return
    }
    if (!onPublish) return
    if (sourceType === 'baidu') {
      if (!selectedFolder) {
        setFileErrors(['请选择一个百度网盘文件夹。'])
        return
      }
      await onPublish({ ...form, sourceType: 'baidu', folder: selectedFolder })
      return
    }
    if (!files.length) {
      setFileErrors(['请选择至少一张 JPEG 预览。'])
      return
    }
    await onPublish({ ...form, sourceType: 'local', files })
  }

  return (
    <div className="dialog-backdrop" role="presentation">
      <section className="import-dialog" role="dialog" aria-modal="true" aria-labelledby="import-title">
        <header>
          <div><p className="eyebrow">{editing ? 'EDIT ARCHIVE ROLL' : 'NEW ARCHIVE ROLL'}</p><h2 id="import-title">{editing ? '编辑胶卷信息' : '新建胶卷'}</h2></div>
          <button className="icon-button" type="button" aria-label="关闭" onClick={onClose}><X /></button>
        </header>
        <form onSubmit={submit}>
          <div className="form-section">
            <p className="section-label">01 / 胶卷</p>
            <div className="field-grid two-columns">
              <label><span>卷名</span><input required value={form.title} onChange={(e) => update('title', e.target.value)} /></label>
              <PresetField
                label="胶片型号"
                value={form.filmStock}
                options={filmStockOptions}
                custom={customFields.filmStock}
                customLabel="其他胶片型号"
                required
                onSelect={(value) => selectPreset('filmStock', value)}
                onCustomChange={(value) => update('filmStock', value)}
              />
              <label><span>规格</span><select value={form.format} onChange={(e) => update('format', e.target.value)}><option value="35mm">135</option><option>120</option><option value="large-format">大画幅</option><option value="other">其他</option></select></label>
              <label><span>ISO</span><input inputMode="numeric" value={form.iso} onChange={(e) => update('iso', e.target.value)} /></label>
              <label><span>拍摄开始</span><input type="date" value={form.shotFrom} onChange={(e) => update('shotFrom', e.target.value)} /></label>
              <label><span>拍摄结束</span><input type="date" value={form.shotTo} onChange={(e) => update('shotTo', e.target.value)} /></label>
              <label><span>拍摄地点</span><input value={form.location} onChange={(e) => update('location', e.target.value)} /></label>
              <label><span>相机</span><input value={form.camera} onChange={(e) => update('camera', e.target.value)} /></label>
              <label><span>镜头</span><input value={form.lens} onChange={(e) => update('lens', e.target.value)} /></label>
            </div>
          </div>

          <div className="form-section">
            <p className="section-label">02 / 冲扫</p>
            <div className="field-grid two-columns">
              <label><span>冲洗日期</span><input type="date" value={form.developmentDate} onChange={(e) => update('developmentDate', e.target.value)} /></label>
              <PresetField
                label="冲洗工艺"
                value={form.developmentProcess}
                options={developmentProcessOptions}
                custom={customFields.developmentProcess}
                customLabel="其他冲洗工艺"
                onSelect={(value) => selectPreset('developmentProcess', value)}
                onCustomChange={(value) => update('developmentProcess', value)}
              />
              <label><span>扫描日期</span><input type="date" value={form.scanDate} onChange={(e) => update('scanDate', e.target.value)} /></label>
              <PresetField
                label="扫描方式"
                value={form.scanMethod}
                options={scanMethodOptions}
                custom={customFields.scanMethod}
                customLabel="其他扫描方式"
                onSelect={(value) => selectPreset('scanMethod', value)}
                onCustomChange={(value) => update('scanMethod', value)}
              />
              <label><span>实验室</span><input value={form.lab} onChange={(e) => update('lab', e.target.value)} /></label>
              <label><span>原片位置</span><input placeholder="硬盘目录、网盘路径或链接" value={form.sourceLocation} onChange={(e) => update('sourceLocation', e.target.value)} /></label>
            </div>
            <label><span>备注</span><textarea rows={3} value={form.notes} onChange={(e) => update('notes', e.target.value)} /></label>
          </div>

          {!editing && <div className="form-section">
            <p className="section-label">03 / 来源</p>
            <fieldset className="source-selector">
              <legend className="visually-hidden">照片来源</legend>
              <label className={sourceType === 'local' ? 'selected' : ''}>
                <input aria-label="本地 JPEG" type="radio" name="source-type" checked={sourceType === 'local'} onChange={() => { setSourceType('local'); setFileErrors([]) }} />
                <span><strong>本地 JPEG</strong><small>压缩预览保存在本地档案</small></span>
              </label>
              <label className={sourceType === 'baidu' ? 'selected' : ''}>
                <input aria-label="百度网盘文件夹" type="radio" name="source-type" checked={sourceType === 'baidu'} disabled={!baidu} onChange={() => { setSourceType('baidu'); setFileErrors([]) }} />
                <span><strong>百度网盘文件夹</strong><small>只保存远程引用与缓存缩略图</small></span>
              </label>
            </fieldset>

            {sourceType === 'local' ? (
              <label className="file-drop">
                <span>JPEG 预览</span>
                <strong>{files.length ? `已选择 ${files.length} 张` : '选择整卷 JPEG 预览'}</strong>
                <small>最长边会缩至 2048px；TIFF 原片不会上传。</small>
                <input
                  aria-label="JPEG 预览"
                  type="file"
                  accept="image/jpeg,.jpg,.jpeg"
                  multiple
                  onChange={(event) => {
                    const result = classifyImportFiles([...event.target.files ?? []])
                    setFiles(result.accepted)
                    setFileErrors(result.rejected.map((item) => item.reason))
                  }}
                />
              </label>
            ) : selectedFolder ? (
              <div className="remote-folder-selection">
                <Cloud size={22} aria-hidden="true" />
                <div><span>已选择文件夹</span><strong>{selectedFolder.path}</strong><small>JPEG / TIFF / RAW 等格式数量将在同步检查中确认；浏览器不会读取原片字节。</small></div>
                <button className="secondary-action compact" type="button" disabled={!baidu?.online || baidu.status !== 'connected'} onClick={() => setFolderPickerOpen(true)}>更换</button>
              </div>
            ) : (
              <div className="remote-folder-empty">
                <p>{!baidu?.online ? '选择网盘文件夹需要联网。' : baidu?.status === 'needs_reauth' ? '百度网盘需要重新授权。' : baidu?.status !== 'connected' ? '正在确认百度网盘连接…' : '从百度网盘选择一卷胶片所在的文件夹。'}</p>
                <button className="secondary-action" type="button" disabled={!baidu?.online || baidu.status !== 'connected'} onClick={() => setFolderPickerOpen(true)}>选择百度网盘文件夹</button>
              </div>
            )}
            {sourceType === 'local' && files.length > 0 && (
              <ol className="selected-file-order" aria-label="预览顺序">
                {files.map((file, index) => (
                  <li key={`${file.name}-${file.lastModified}`}>
                    <span>{String(index + 1).padStart(2, '0')} · {file.name}</span>
                    <span>
                      <button type="button" aria-label={`上移 ${file.name}`} disabled={index === 0} onClick={() => moveFile(index, -1)}><ArrowUp size={14} /></button>
                      <button type="button" aria-label={`下移 ${file.name}`} disabled={index === files.length - 1} onClick={() => moveFile(index, 1)}><ArrowDown size={14} /></button>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {fileErrors.map((message) => <p className="field-error" key={message}>{message}</p>)}
          </div>}

          <footer>
            <button className="secondary-action" type="button" onClick={onClose} disabled={busy}>取消</button>
            <button className="primary-action" type="submit" disabled={busy}>{busy ? (editing ? '正在保存…' : '正在导入…') : editing ? '保存胶卷信息' : sourceType === 'baidu' ? '检查并创建胶卷' : '发布胶卷'}</button>
          </footer>
        </form>
      </section>
      {!editing && folderPickerOpen && baidu && (
        <BaiduFolderPicker
          online={baidu.online}
          loadFolders={baidu.loadFolders}
          onClose={() => setFolderPickerOpen(false)}
          onSelect={(folder) => {
            setSelectedFolder(folder)
            update('sourceLocation', folder.path)
            setFileErrors([])
            setFolderPickerOpen(false)
          }}
        />
      )}
    </div>
  )
}
