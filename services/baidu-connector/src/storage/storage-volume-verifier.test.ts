import { cp, mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import sharp from 'sharp'

const verifier = join(process.cwd(), 'scripts', 'verify-storage-volume.mjs')
const temporaryDirectories: string[] = []

async function temporaryVolume(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'frame-index-storage-'))
  temporaryDirectories.push(directory)
  return directory
}

function verify(directory: string) {
  return spawnSync(process.execPath, [verifier, directory], { encoding: 'utf8' })
}

function shellPath(path: string): string {
  if (process.platform !== 'win32') return path
  return path.replaceAll('\\', '/').replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`)
}

function testShell(): string {
  return process.platform === 'win32'
    ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'sh.exe')
    : 'sh'
}

async function createRestoreFixture() {
  const repositoryRoot = join(process.cwd(), '..', '..')
  const fixture = await temporaryVolume()
  const fakeBin = join(fixture, 'bin')
  const backup = join(fixture, 'backup')
  const supabase = join(fixture, 'supabase')
  const callLog = join(fixture, 'docker-calls.log')
  await mkdir(fakeBin)
  await mkdir(backup)
  await mkdir(join(supabase, 'docker'), { recursive: true })
  await writeFile(join(supabase, 'docker', 'docker-compose.yml'), 'services: {}\n')
  await writeFile(join(backup, 'SHA256SUMS'), [
    'database.dump',
    'database.contents',
    'source-counts.manifest',
    'storage-files.manifest',
    'storage.tar.gz',
    'RESTORE-NOTICE.txt',
  ].map((filename) => `${'0'.repeat(64)}  ${filename}`).join('\n') + '\n')
  await writeFile(join(backup, 'database.dump'), 'dump')
  await writeFile(join(backup, 'database.contents'), 'dump-list\n')
  await writeFile(join(backup, 'source-counts.manifest'), [
    'cloud_connections=0',
    'photo_assets=0',
    'preview_objects=1',
    'private.cloud_credentials=0',
    'roll_sources=0',
    'sync_runs=0',
    '',
  ].join('\n'))
  await writeFile(join(backup, 'storage-files.manifest'), `preview.jpg\t1\t${'0'.repeat(64)}\n`)
  await writeFile(join(backup, 'storage.tar.gz'), 'archive fixture')
  await writeFile(join(fakeBin, 'sha256sum'), '#!/usr/bin/env sh\nexit 0\n', { mode: 0o755 })
  return { repositoryRoot, fixture, fakeBin, backup, supabase, callLog }
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })))
})

describe('storage volume verifier', () => {
  it('emits a deterministic relative path, size, and sha256 manifest for bounded JPEG previews', async () => {
    const volume = await temporaryVolume()
    const nested = join(volume, 'owner', 'roll')
    await mkdir(nested, { recursive: true })
    await sharp({ create: { width: 2048, height: 20, channels: 3, background: '#123456' } })
      .jpeg()
      .toFile(join(nested, 'b.jpg'))
    await sharp({ create: { width: 24, height: 24, channels: 3, background: '#abcdef' } })
      .jpeg()
      .toFile(join(volume, 'a.jpg'))

    const first = verify(volume)
    const second = verify(volume)

    expect(first.status).toBe(0)
    expect(second.stdout).toBe(first.stdout)
    expect(first.stdout.trim().split('\n')).toHaveLength(2)
    expect(first.stdout).toMatch(/^a\.jpg\t\d+\t[0-9a-f]{64}\nowner\/roll\/b\.jpg\t\d+\t[0-9a-f]{64}\n$/)
  })

  it.each(['jpeg', 'png', 'tiff'] as const)('rejects a 6000px %s image fixture', async (format) => {
    const volume = await temporaryVolume()
    const image = sharp({ create: { width: 6000, height: 10, channels: 3, background: '#333333' } })
    await image[format]().toFile(join(volume, `oversized.${format}`))

    const result = verify(volume)

    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(format === 'jpeg' ? /2048/ : /JPEG/)
  })

  it.each([
    ['gif', Buffer.from('GIF89a', 'ascii')],
    ['webp', Buffer.from('524946460c00000057454250', 'hex')],
    ['raw', Buffer.from('49492a0010000000435202', 'hex')],
  ])('rejects %s image magic even when the file is not decodable', async (_kind, bytes) => {
    const volume = await temporaryVolume()
    await writeFile(join(volume, 'original.bin'), bytes)

    const result = verify(volume)

    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/JPEG/)
  })

  it('fully decodes JPEG pixels instead of accepting metadata from a truncated scan', async () => {
    const volume = await temporaryVolume()
    const complete = await sharp({
      create: { width: 24, height: 24, channels: 3, background: '#123456' },
    }).jpeg().toBuffer()
    const truncated = complete.subarray(0, complete.length - 10)
    await expect(sharp(truncated, { failOn: 'error' }).metadata()).resolves.toMatchObject({ format: 'jpeg' })
    await writeFile(join(volume, 'truncated.jpg'), truncated)

    const result = verify(volume)

    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/decodable JPEG/)
  })

  it('emits the deterministic empty manifest for an empty preview volume', async () => {
    const empty = await temporaryVolume()
    const result = verify(empty)

    expect(result.status).toBe(0)
    expect(result.stdout).toBe('')
  })

  it('rejects symlinks', async () => {
    const volume = await temporaryVolume()
    const outside = join(await temporaryVolume(), 'outside.jpg')
    await writeFile(outside, 'outside')
    try {
      const { symlink } = await import('node:fs/promises')
      await symlink(outside, join(volume, 'escaped.jpg'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return
      throw error
    }
    expect(verify(volume).status).not.toBe(0)
  })

  it('preflights every fallible artifact check before database or target-volume mutation', async () => {
    const repositoryRoot = join(process.cwd(), '..', '..')
    const restore = await readFile(join(repositoryRoot, 'infra', 'restore.sh'), 'utf8')
    const pgRestore = restore.indexOf('pg_restore -U postgres -d postgres --clean --if-exists')
    const targetDeletion = restore.indexOf('find /target -mindepth 1 -delete')

    expect(restore).toContain('set -eu')
    expect(restore).toContain('trap cleanup_preflight EXIT')
    expect(restore).toContain("trap 'exit 129' HUP")
    expect(restore).toContain("trap 'exit 130' INT")
    expect(restore).toContain("trap 'exit 143' TERM")
    expect(pgRestore).toBeGreaterThan(0)
    expect(targetDeletion).toBeGreaterThan(pgRestore)
    for (const [failure, prerequisite] of [
      ['bad checksum', 'sha256sum -c SHA256SUMS'],
      ['unreadable dump', 'pg_restore --list -'],
      ['invalid source-count manifest', 'source-counts.manifest'],
      ['missing verifier image', 'docker image inspect "$connector_image"'],
      ['corrupt tar', 'tar -xzf /backup/storage.tar.gz -C /preflight'],
      ['mismatched Storage manifest', 'cmp -s "$backup_directory/storage-files.manifest" "$preflight_storage_manifest"'],
      ['preview count mismatch', 'preflight_preview_count'],
    ] as const) {
      const prerequisiteIndex = restore.indexOf(prerequisite)
      expect(prerequisiteIndex, `${failure} must be detected before pg_restore`).toBeGreaterThan(0)
      expect(prerequisiteIndex, `${failure} must leave pg_restore uninvoked`).toBeLessThan(pgRestore)
      expect(prerequisiteIndex, `${failure} must leave target deletion uninvoked`).toBeLessThan(targetDeletion)
    }
  })

  it.each(['bad-checksum', 'missing-image', 'corrupt-tar', 'mismatched-manifest'])(
    'leaves pg_restore and target deletion uninvoked after %s preflight failure',
    async (scenario) => {
      const repositoryRoot = join(process.cwd(), '..', '..')
      const fixture = await temporaryVolume()
      const fakeBin = join(fixture, 'bin')
      const backup = join(fixture, 'backup')
      const supabase = join(fixture, 'supabase')
      const callLog = join(fixture, 'docker-calls.log')
      await mkdir(fakeBin)
      await mkdir(backup)
      await mkdir(join(supabase, 'docker'), { recursive: true })
      await writeFile(join(supabase, 'docker', 'docker-compose.yml'), 'services: {}\n')
      await writeFile(join(backup, 'SHA256SUMS'), '')
      await writeFile(join(backup, 'database.dump'), 'dump')
      await writeFile(join(backup, 'database.contents'), 'dump-list\n')
      await writeFile(join(backup, 'source-counts.manifest'), [
        'cloud_connections=0',
        'photo_assets=0',
        'preview_objects=1',
        'private.cloud_credentials=0',
        'roll_sources=0',
        'sync_runs=0',
        '',
      ].join('\n'))
      await writeFile(join(backup, 'storage-files.manifest'), `preview.jpg\t1\t${'0'.repeat(64)}\n`)
      await writeFile(join(backup, 'storage.tar.gz'), 'corrupt archive fixture')
      await writeFile(join(fakeBin, 'sha256sum'), `#!/usr/bin/env sh
[ "$SCENARIO" != bad-checksum ]
`, { mode: 0o755 })
      await writeFile(join(fakeBin, 'docker'), `#!/usr/bin/env sh
printf '%s\\n' "$*" >> "$CALL_LOG"
case " $* " in
  *" volume inspect --format {{.Name}} supabase_storage "*) printf 'supabase_storage\n' ;;
  *" pg_restore --list - "*) cat "$EXPECTED_CONTENTS" ;;
  *" image inspect "*) [ "$SCENARIO" != missing-image ] ;;
  *" volume create "*) printf '%s\n' '${'a'.repeat(64)}' ;;
  *" tar -xzf /backup/storage.tar.gz -C /preflight "*) [ "$SCENARIO" != corrupt-tar ] ;;
  *" verify-storage-volume.mjs /volume "*)
    if [ "$SCENARIO" = mismatched-manifest ]; then
      printf 'different.jpg\\t1\\t%s\\n' '${'1'.repeat(64)}'
    else
      cat "$STORED_MANIFEST"
    fi
    ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 })

      const shell = process.platform === 'win32'
        ? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'sh.exe')
        : 'sh'
      const script = [
        'PATH="$1:$PATH"',
        'SCENARIO=$2',
        'CALL_LOG=$6',
        'EXPECTED_CONTENTS=$7',
        'STORED_MANIFEST=$8',
        'export PATH SCENARIO CALL_LOG EXPECTED_CONTENTS STORED_MANIFEST',
        '"$3" "$4" "$5"',
      ].join('; ')
      const result = spawnSync(shell, [
        '-c', script, 'restore-test', shellPath(fakeBin), scenario,
        shellPath(join(repositoryRoot, 'infra', 'restore.sh')), shellPath(backup), shellPath(supabase),
        shellPath(callLog), shellPath(join(backup, 'database.contents')),
        shellPath(join(backup, 'storage-files.manifest')),
      ], { encoding: 'utf8' })
      const calls = await readFile(callLog, 'utf8').catch(() => '')

      expect(result.status, result.stderr).not.toBe(0)
      expect(calls).not.toContain('pg_restore -U postgres -d postgres --clean --if-exists')
      expect(calls).not.toContain('find /target -mindepth 1 -delete')
    },
  )

  it('derives the Storage manifest from the completed tar snapshot and accepts zero previews', async () => {
    const repositoryRoot = join(process.cwd(), '..', '..')
    const backup = await readFile(join(repositoryRoot, 'infra', 'backup.sh'), 'utf8')
    const tarCreation = backup.indexOf('tar -czf /backup/storage.tar.gz')
    const snapshotExtraction = backup.indexOf('tar -xzf /backup/storage.tar.gz -C /snapshot')
    const verification = backup.indexOf('verify-storage-volume.mjs /volume')

    expect(backup).toContain('trap cleanup_snapshot EXIT')
    expect(backup).toContain("trap 'exit 129' HUP")
    expect(backup).toContain("trap 'exit 130' INT")
    expect(backup).toContain("trap 'exit 143' TERM")
    expect(tarCreation).toBeGreaterThan(0)
    expect(snapshotExtraction).toBeGreaterThan(tarCreation)
    expect(verification).toBeGreaterThan(snapshotExtraction)
    expect(backup).toContain('snapshot_preview_count')
    expect(backup).toContain('test -f "$backup_directory/storage-files.manifest"')
    expect(backup).not.toContain('test -s "$backup_directory/storage-files.manifest"')
    expect(backup).toMatch(/cd "\$backup_directory"[\s\S]*sha256sum[\s\S]*storage-files\.manifest[\s\S]*> SHA256SUMS/)
  })

  it('verifies only relative files from the supplied backup after the directory is moved', async () => {
    const repositoryRoot = join(process.cwd(), '..', '..')
    const fixture = await temporaryVolume()
    const fakeBin = join(fixture, 'bin')
    const originalBackup = join(fixture, 'original-backup')
    const movedBackup = join(fixture, 'moved-backup')
    const staleBackup = join(fixture, 'stale-backup')
    const supabase = join(fixture, 'supabase')
    const callLog = join(fixture, 'docker-calls.log')
    const checksumFiles = [
      'database.dump',
      'database.contents',
      'source-counts.manifest',
      'storage-files.manifest',
      'storage.tar.gz',
      'RESTORE-NOTICE.txt',
    ]
    await mkdir(fakeBin)
    await mkdir(originalBackup)
    await mkdir(join(supabase, 'docker'), { recursive: true })
    await writeFile(join(supabase, 'docker', 'docker-compose.yml'), 'services: {}\n')
    for (const filename of checksumFiles) {
      await writeFile(join(originalBackup, filename), `fixture:${filename}\n`)
    }
    const relativeChecksums = (await Promise.all(checksumFiles.map(async (filename) => {
      const bytes = await readFile(join(originalBackup, filename))
      return `${createHash('sha256').update(bytes).digest('hex')}  ${filename}`
    }))).join('\n') + '\n'
    await writeFile(join(originalBackup, 'SHA256SUMS'), relativeChecksums)
    await rename(originalBackup, movedBackup)
    await cp(movedBackup, staleBackup, { recursive: true })
    await writeFile(join(fakeBin, 'docker'), `#!/usr/bin/env sh
printf '%s\\n' "$*" >> "$CALL_LOG"
case "$*" in
  "volume inspect --format {{.Name}} supabase_storage") printf 'supabase_storage\\n' ;;
  *) exit 42 ;;
esac
`, { mode: 0o755 })

    const runRestore = (backupDirectory: string) => spawnSync(testShell(), [
      '-c',
      'PATH="$1:$PATH"; CALL_LOG=$5; export PATH CALL_LOG; "$2" "$3" "$4"',
      'portable-backup-test', shellPath(fakeBin),
      shellPath(join(repositoryRoot, 'infra', 'restore.sh')),
      shellPath(backupDirectory), shellPath(supabase), shellPath(callLog),
    ], { encoding: 'utf8' })

    const movedResult = runRestore(movedBackup)
    expect(movedResult.status, movedResult.stderr).toBe(42)
    expect(await readFile(callLog, 'utf8')).toContain('pg_restore --list -')

    await writeFile(callLog, '')
    await writeFile(join(movedBackup, 'database.dump'), 'corrupt moved dump\n')
    const staleAbsoluteChecksums = (await Promise.all(checksumFiles.map(async (filename) => {
      const bytes = await readFile(join(staleBackup, filename))
      return `${createHash('sha256').update(bytes).digest('hex')}  ${shellPath(join(staleBackup, filename))}`
    }))).join('\n') + '\n'
    await writeFile(join(movedBackup, 'SHA256SUMS'), staleAbsoluteChecksums)

    const staleResult = runRestore(movedBackup)
    expect(staleResult.status).not.toBe(42)
    expect(await readFile(callLog, 'utf8')).toBe('')
  })

  it('lets Docker allocate disposable volumes and guards the configured target volume', async () => {
    const repositoryRoot = join(process.cwd(), '..', '..')
    const backup = await readFile(join(repositoryRoot, 'infra', 'backup.sh'), 'utf8')
    const restore = await readFile(join(repositoryRoot, 'infra', 'restore.sh'), 'utf8')

    expect(backup).toContain('created_snapshot_volume=$(docker volume create)')
    expect(restore).toContain('created_preflight_volume=$(docker volume create)')
    expect(backup).not.toContain('frame-index-backup-snapshot-')
    expect(restore).not.toContain('frame-index-restore-preflight-')
    expect(backup).toContain('if [ "$created_snapshot_volume" = "$storage_volume" ]')
    expect(restore).toContain('if [ "$created_preflight_volume" = "$storage_volume" ]')
  })

  it.each(['backup.sh', 'restore.sh'] as const)(
    'rejects unsafe named Storage volumes before any Docker action in %s',
    async (scriptName) => {
      const repositoryRoot = join(process.cwd(), '..', '..')
      const fixture = await temporaryVolume()
      const fakeBin = join(fixture, 'bin')
      const supabase = join(fixture, 'supabase')
      const callLog = join(fixture, 'docker-calls.log')
      await mkdir(fakeBin)
      await mkdir(join(supabase, 'docker'), { recursive: true })
      await writeFile(join(supabase, 'docker', 'docker-compose.yml'), 'services: {}\n')
      await writeFile(join(fakeBin, 'sha256sum'), '#!/usr/bin/env sh\nexit 0\n', { mode: 0o755 })
      await writeFile(join(fakeBin, 'docker'), `#!/usr/bin/env sh
printf '%s\\n' "$*" >> "$CALL_LOG"
case "$*" in
  "volume inspect --format {{.Name}} $VALID_VOLUME") printf '%s\\n' "$VALID_VOLUME" ;;
  *) exit 42 ;;
esac
`, { mode: 0o755 })

      const restoreFixture = scriptName === 'restore.sh' ? await createRestoreFixture() : null
      const maliciousVolumes = [
        '',
        '/',
        '/var/lib/frame-index',
        './relative',
        '../relative',
        'folder/name',
        'folder\\name',
        'name:tag',
        '-leading-dash',
        'two words',
        'line\nbreak',
        'a'.repeat(129),
      ]
      const runScript = async (storageVolume: string, suffix: string) => {
        await writeFile(callLog, '')
        const output = join(fixture, `output-${suffix}`)
        await mkdir(output)
        const backup = restoreFixture?.backup ?? output
        const script = [
          'PATH="$1:$PATH"',
          'CALL_LOG=$5',
          'VALID_VOLUME=$6',
          'export PATH CALL_LOG VALID_VOLUME',
          '"$2" "$3" "$4"',
        ].join('; ')
        const result = spawnSync(testShell(), [
          '-c', script, 'named-volume-test', shellPath(fakeBin),
          shellPath(join(repositoryRoot, 'infra', scriptName)),
          shellPath(scriptName === 'restore.sh' ? backup : output), shellPath(supabase),
          shellPath(callLog), 'valid_volume-1.2',
        ], {
          encoding: 'utf8',
          env: { ...process.env, SUPABASE_STORAGE_VOLUME: storageVolume },
        })
        return { result, calls: await readFile(callLog, 'utf8') }
      }

      for (const [index, maliciousVolume] of maliciousVolumes.entries()) {
        const { result, calls } = await runScript(maliciousVolume, `bad-${index}`)
        expect(result.status, `${JSON.stringify(maliciousVolume)}: ${result.stderr}`).not.toBe(0)
        expect(calls, JSON.stringify(maliciousVolume)).toBe('')
      }

      const { result, calls } = await runScript('valid_volume-1.2', 'valid')
      expect(result.status).toBe(42)
      expect(calls.split('\n')[0]).toBe('volume inspect --format {{.Name}} valid_volume-1.2')
      expect(calls.split('\n').filter(Boolean)).toHaveLength(2)
    },
  )

  it.each([
    ['stale-target', 1],
    ['target-collision', 1],
    ['create-failure', 44],
  ] as const)('never removes an unowned volume in the %s fixture', async (scenario, expectedStatus) => {
    const { repositoryRoot, fakeBin, backup, supabase, callLog } = await createRestoreFixture()
    const generatedVolume = 'a'.repeat(64)
    const staleTarget = 'frame-index-restore-preflight-20260827T000000Z-1234'
    const targetVolume = scenario === 'target-collision' ? generatedVolume : staleTarget
    await writeFile(join(fakeBin, 'docker'), `#!/usr/bin/env sh
printf '%s\\n' "$*" >> "$CALL_LOG"
case " $* " in
  *" volume inspect --format {{.Name}} "*) printf '%s\n' "$TARGET_VOLUME" ;;
  *" pg_restore --list - "*) cat "$EXPECTED_CONTENTS" ;;
  *" image inspect "*) exit 0 ;;
  *" volume create "*)
    if [ "$SCENARIO" = create-failure ]; then exit 44; fi
    if [ "$SCENARIO" = target-collision ]; then printf '%s\\n' "$TARGET_VOLUME"; else printf '%s\\n' "$GENERATED_VOLUME"; fi
    ;;
  *" tar -xzf /backup/storage.tar.gz -C /preflight "*) exit 0 ;;
  *" verify-storage-volume.mjs /volume "*) printf 'different.jpg\\t1\\t%s\\n' '${'1'.repeat(64)}' ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 })

    const script = [
      'PATH="$1:$PATH"',
      'SCENARIO=$2',
      'CALL_LOG=$6',
      'EXPECTED_CONTENTS=$7',
      'GENERATED_VOLUME=$8',
      'TARGET_VOLUME=$9',
      'SUPABASE_STORAGE_VOLUME=$TARGET_VOLUME',
      'export PATH SCENARIO CALL_LOG EXPECTED_CONTENTS GENERATED_VOLUME TARGET_VOLUME SUPABASE_STORAGE_VOLUME',
      '"$3" "$4" "$5"',
    ].join('; ')
    const result = spawnSync(testShell(), [
      '-c', script, 'restore-ownership-test', shellPath(fakeBin), scenario,
      shellPath(join(repositoryRoot, 'infra', 'restore.sh')), shellPath(backup), shellPath(supabase),
      shellPath(callLog), shellPath(join(backup, 'database.contents')), generatedVolume, targetVolume,
    ], { encoding: 'utf8' })
    const calls = await readFile(callLog, 'utf8').catch(() => '')

    expect(result.status, result.stderr).toBe(expectedStatus)
    expect(calls).not.toContain(`volume rm -f ${targetVolume}`)
    expect(calls).not.toContain('pg_restore -U postgres -d postgres --clean --if-exists')
    expect(calls).not.toContain('find /target -mindepth 1 -delete')
    if (scenario === 'stale-target') {
      expect(calls).toContain('volume create\n')
      expect(calls).toContain(`volume rm -f ${generatedVolume}`)
    } else {
      expect(calls).not.toContain('volume rm -f')
    }
  })

  it.each([
    ['TERM', 143],
    ['INT', 130],
  ] as const)('exits immediately on %s during restore preflight and cleans up once', async (signal, expectedStatus) => {
    const { repositoryRoot, fakeBin, backup, supabase, callLog } = await createRestoreFixture()
    const generatedVolume = 'b'.repeat(64)
    await writeFile(join(fakeBin, 'docker'), `#!/usr/bin/env sh
printf '%s\\n' "$*" >> "$CALL_LOG"
case " $* " in
  *" volume inspect --format {{.Name}} supabase_storage "*) printf 'supabase_storage\n' ;;
  *" pg_restore --list - "*) cat "$EXPECTED_CONTENTS" ;;
  *" image inspect "*) exit 0 ;;
  *" volume create "*) printf '%s\\n' "$GENERATED_VOLUME" ;;
  *" tar -xzf /backup/storage.tar.gz -C /preflight "*) kill -s "$SIGNAL" "$PPID"; exit 0 ;;
  *" verify-storage-volume.mjs /volume "*) cat "$STORED_MANIFEST" ;;
  *" aclexplode "*) printf 'f|f|f|f\\n' ;;
  *" preview_objects= "*) cat "$SOURCE_COUNTS" ;;
  *" cloud_connections= "*) printf 'cloud_connections=0\\nphoto_assets=0\\nprivate.cloud_credentials=0\\nroll_sources=0\\nsync_runs=0\\n' ;;
  *" psql "*) printf '0\\n' ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 })

    const script = [
      'PATH="$1:$PATH"',
      'SIGNAL=$2',
      'CALL_LOG=$6',
      'EXPECTED_CONTENTS=$7',
      'STORED_MANIFEST=$8',
      'SOURCE_COUNTS=$9',
      'GENERATED_VOLUME=${10}',
      'export PATH SIGNAL CALL_LOG EXPECTED_CONTENTS STORED_MANIFEST SOURCE_COUNTS GENERATED_VOLUME',
      '"$3" "$4" "$5" && printf "continued\\n" >> "$CALL_LOG"',
    ].join('; ')
    const result = spawnSync(testShell(), [
      '-c', script, 'restore-signal-test', shellPath(fakeBin), signal,
      shellPath(join(repositoryRoot, 'infra', 'restore.sh')), shellPath(backup), shellPath(supabase),
      shellPath(callLog), shellPath(join(backup, 'database.contents')),
      shellPath(join(backup, 'storage-files.manifest')), shellPath(join(backup, 'source-counts.manifest')),
      generatedVolume,
    ], { encoding: 'utf8' })
    const calls = await readFile(callLog, 'utf8').catch(() => '')

    expect(result.status, result.stderr).toBe(expectedStatus)
    expect(calls).not.toContain('continued')
    expect(calls).not.toContain('pg_restore -U postgres -d postgres --clean --if-exists')
    expect(calls).not.toContain('find /target -mindepth 1 -delete')
    expect(calls.match(new RegExp(`volume rm -f ${generatedVolume}`, 'g'))).toHaveLength(1)
  })
})
