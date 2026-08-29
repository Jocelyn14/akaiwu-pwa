import { createHash } from 'node:crypto'
import { constants as fileConstants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import sharp from 'sharp'

const maximumPreviewEdge = 2048
const maximumPreviewBytes = 64 * 1024 * 1024

function fail(message) {
  throw new Error(message)
}

function assertContained(root, candidate) {
  const fromRoot = relative(root, candidate)
  if (fromRoot === '' || (!fromRoot.startsWith(`..${sep}`) && fromRoot !== '..' && !isAbsolute(fromRoot))) return
  fail(`Storage path escapes the mounted volume: ${candidate}`)
}

function detectImageFormat(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'JPEG'
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'PNG'
  if (bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a') return 'GIF'
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'WebP'
  if (bytes.subarray(0, 4).equals(Buffer.from('49492a00', 'hex')) || bytes.subarray(0, 4).equals(Buffer.from('4d4d002a', 'hex'))) return 'TIFF/RAW'
  if (bytes.subarray(0, 2).toString('ascii') === 'BM') return 'BMP'
  if (bytes.subarray(4, 8).toString('ascii') === 'ftyp') return 'HEIF/RAW'
  return 'unrecognized bytes'
}

async function collectFiles(root, directory = root) {
  const files = []
  const names = (await readdir(directory)).sort()
  for (const name of names) {
    if ([...name].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
      fail('Storage paths must not contain control characters')
    }
    const path = join(directory, name)
    const status = await lstat(path)
    if (status.isSymbolicLink()) fail(`Storage volume contains a symlink: ${path}`)
    const resolvedPath = await realpath(path)
    assertContained(root, resolvedPath)
    if (status.isDirectory()) files.push(...await collectFiles(root, path))
    else if (status.isFile()) files.push(path)
    else fail(`Storage volume contains a non-regular entry: ${path}`)
  }
  return files
}

async function inspectFile(root, path) {
  const noFollow = fileConstants.O_NOFOLLOW ?? 0
  const handle = await open(path, fileConstants.O_RDONLY | noFollow)
  try {
    const status = await handle.stat()
    if (!status.isFile() || status.size <= 0) fail(`Storage object is empty or not a regular file: ${path}`)
    if (status.size > maximumPreviewBytes) fail(`Storage object exceeds the preview byte limit: ${path}`)
    const prefix = Buffer.alloc(12)
    const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0)
    const format = detectImageFormat(prefix.subarray(0, bytesRead))
    if (format !== 'JPEG') fail(`Storage object is ${format}, not a JPEG preview: ${path}`)
    let metadata
    try {
      metadata = await sharp(path, { failOn: 'error' }).metadata()
    } catch {
      fail(`Storage object is not a decodable JPEG preview: ${path}`)
    }
    if (metadata.format !== 'jpeg' || !metadata.width || !metadata.height) {
      fail(`Storage object is not a JPEG preview: ${path}`)
    }
    if (metadata.width > maximumPreviewEdge || metadata.height > maximumPreviewEdge) {
      fail(`Storage JPEG preview exceeds the ${maximumPreviewEdge}px edge limit: ${path}`)
    }
    if ((metadata.pages ?? 1) !== 1) fail(`Storage object is an animated or multi-page preview: ${path}`)
    try {
      await sharp(path, {
        failOn: 'error',
        limitInputPixels: maximumPreviewEdge * maximumPreviewEdge,
        sequentialRead: true,
      }).raw().toBuffer()
    } catch {
      fail(`Storage object is not a decodable JPEG preview: ${path}`)
    }
    const digest = createHash('sha256')
    for await (const chunk of handle.createReadStream({ autoClose: false, start: 0 })) digest.update(chunk)
    const relativePath = relative(root, path).split(sep).join('/')
    return `${relativePath}\t${status.size}\t${digest.digest('hex')}`
  } finally {
    await handle.close()
  }
}

async function main() {
  if (process.argv.length !== 3) fail('usage: verify-storage-volume.mjs ABSOLUTE_VOLUME_DIRECTORY')
  const requestedRoot = process.argv[2]
  if (!requestedRoot || !isAbsolute(requestedRoot)) fail('Storage volume directory must be absolute')
  if ((await lstat(requestedRoot)).isSymbolicLink()) fail('Storage volume root must not be a symlink')
  const root = await realpath(resolve(requestedRoot))
  const rootStatus = await lstat(root)
  if (!rootStatus.isDirectory()) fail('Storage volume path is not a directory')
  const files = await collectFiles(root)
  const manifest = []
  for (const path of files) manifest.push(await inspectFile(root, path))
  process.stdout.write(manifest.length === 0 ? '' : `${manifest.join('\n')}\n`)
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : 'Storage verification failed'
  process.stderr.write(`${message}\n`)
  process.exitCode = 1
})
