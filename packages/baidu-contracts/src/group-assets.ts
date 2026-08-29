import type { AssetGroup, AssetRole, RemoteFile } from './index.js'

const extensionRoles: Record<string, AssetRole> = {
  jpg: 'preview',
  jpeg: 'preview',
  png: 'preview',
  bmp: 'preview',
  gif: 'preview',
  tif: 'master',
  tiff: 'master',
  arw: 'raw',
  dng: 'raw',
  nef: 'raw',
  cr2: 'raw',
  cr3: 'raw',
}

const roleOrder: Record<AssetRole, number> = { preview: 0, master: 1, raw: 2 }
const naturalOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

const filename = (file: RemoteFile) => file.name.normalize('NFC')
const extension = (file: RemoteFile) => filename(file).split('.').at(-1)?.toLowerCase() ?? ''
const normalizeStem = (file: RemoteFile) => filename(file).replace(/\.[^.]+$/, '').toLowerCase()
const assetRole = (file: RemoteFile): AssetRole => extensionRoles[extension(file)] ?? 'preview'

const compareAssets = (left: RemoteFile & { role: AssetRole }, right: RemoteFile & { role: AssetRole }) =>
  roleOrder[left.role] - roleOrder[right.role] || naturalOrder.compare(left.path.normalize('NFC'), right.path.normalize('NFC'))

export const groupRemoteFiles = (files: RemoteFile[]): AssetGroup[] => {
  const byStem = new Map<string, RemoteFile[]>()

  for (const file of files) {
    const stem = normalizeStem(file)
    const group = byStem.get(stem)
    if (group) group.push(file)
    else byStem.set(stem, [file])
  }

  return [...byStem.entries()]
    .flatMap(([stem, matches]) => {
      const hasDuplicateExtension = new Set(matches.map(extension)).size !== matches.length
      if (hasDuplicateExtension) {
        return matches.map((file) => toGroup(`${stem}:${file.id}`, filename(file).replace(/\.[^.]+$/, ''), [file], 'duplicate-extension'))
      }
      return [toGroup(stem, displayName(matches), matches, null)]
    })
    .sort((left, right) => naturalOrder.compare(left.key, right.key))
}

const displayName = (files: RemoteFile[]) =>
  filename(
    [...files].sort((left, right) =>
      compareAssets({ ...left, role: assetRole(left) }, { ...right, role: assetRole(right) }),
    )[0]!,
  ).replace(/\.[^.]+$/, '')

const toGroup = (
  key: string,
  displayName: string,
  files: RemoteFile[],
  conflict: AssetGroup['conflict'],
): AssetGroup => ({
  key,
  displayName,
  conflict,
  assets: files.map((file) => ({ ...file, role: assetRole(file) })).sort(compareAssets),
})
