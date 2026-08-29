export type GateEnvironment = Readonly<Record<string, string | undefined>>

export interface RealBaiduGateReadiness {
  enabled: boolean
  missing: string[]
}

export interface BaiduFixtureMutation {
  fileApiUrl: string
  accessToken: string
  folderPath: string
  sourceFilename: string
  targetFilename: string
}

export interface FixtureWaitOptions {
  attempts?: number
  intervalMs?: number
  fetcher?: typeof fetch
}

const requiredEnvironment = [
  'REAL_FRAME_INDEX_URL',
  'REAL_TEST_EMAIL',
  'REAL_TEST_PASSWORD',
  'REAL_TEST_BAIDU_ACCOUNT_LABEL',
  'REAL_TEST_FOLDER_NAME',
  'REAL_TEST_FOLDER_PATH',
  'REAL_TEST_ROLL_TITLE',
  'REAL_TEST_JPEG_FILENAME',
  'REAL_TEST_RENAMED_JPEG_FILENAME',
  'REAL_TEST_TIFF_RAW_FILENAME',
  'REAL_TEST_MUTATION_ACCESS_TOKEN',
  'BAIDU_AUTHORIZE_URL',
  'BAIDU_TOKEN_URL',
  'BAIDU_FILE_API_URL',
  'BAIDU_MULTIMEDIA_API_URL',
  'BAIDU_CLIENT_ID',
  'BAIDU_CLIENT_SECRET',
  'BAIDU_REDIRECT_URI',
] as const

const requiredFlags = [
  'REAL_BAIDU_APP_APPROVED',
  'REAL_BAIDU_MANUAL_OAUTH',
  'REAL_TEST_STORAGE_READY',
  'REAL_TEST_DISPOSABLE_FOLDER',
] as const

function isHttpsUrl(value: string | undefined): boolean {
  try {
    return new URL(value ?? '').protocol === 'https:'
  } catch {
    return false
  }
}

function isSafeFilename(value: string | undefined): value is string {
  const filename = value?.trim() ?? ''
  return filename.length > 0 && filename !== '.' && filename !== '..' &&
    !filename.includes('/') && !filename.includes('\\') &&
    ![...filename].some((character) => character.charCodeAt(0) < 32)
}

function isDedicatedFolderPath(value: string | undefined): value is string {
  const path = value?.trim() ?? ''
  return path.startsWith('/') && path !== '/' && !path.includes('\\')
}

export function evaluateRealBaiduGate(environment: GateEnvironment): RealBaiduGateReadiness {
  const missing = [
    ...requiredEnvironment.filter((name) => !environment[name]?.trim()),
    ...requiredFlags
      .filter((name) => environment[name] !== '1')
      .map((name) => `${name}=1`),
  ]
  if (!isHttpsUrl(environment.REAL_FRAME_INDEX_URL)) missing.push('HTTPS REAL_FRAME_INDEX_URL')
  if (!isHttpsUrl(environment.BAIDU_REDIRECT_URI)) missing.push('HTTPS BAIDU_REDIRECT_URI')
  if (!isHttpsUrl(environment.BAIDU_FILE_API_URL)) missing.push('HTTPS BAIDU_FILE_API_URL')
  const hasSingleEncryptionKey = Boolean(environment.CREDENTIAL_ENCRYPTION_KEY?.trim())
  const hasKeyring = Boolean(
    environment.CREDENTIAL_ACTIVE_KEY_VERSION?.trim() &&
    environment.CREDENTIAL_ENCRYPTION_KEYS?.trim(),
  )
  if (hasSingleEncryptionKey === hasKeyring) {
    missing.push('exclusive credential encryption configuration')
  }
  if (!isDedicatedFolderPath(environment.REAL_TEST_FOLDER_PATH)) {
    missing.push('dedicated REAL_TEST_FOLDER_PATH')
  }
  if (!isSafeFilename(environment.REAL_TEST_JPEG_FILENAME)) {
    missing.push('safe REAL_TEST_JPEG_FILENAME')
  }
  if (!isSafeFilename(environment.REAL_TEST_RENAMED_JPEG_FILENAME)) {
    missing.push('safe REAL_TEST_RENAMED_JPEG_FILENAME')
  }
  if (
    environment.REAL_TEST_JPEG_FILENAME?.trim() ===
    environment.REAL_TEST_RENAMED_JPEG_FILENAME?.trim()
  ) {
    missing.push('distinct REAL_TEST_RENAMED_JPEG_FILENAME')
  }
  return {
    enabled: environment.RUN_REAL_BAIDU === '1' && missing.length === 0,
    missing: [...new Set(missing)],
  }
}

export async function renameBaiduFixture(
  mutation: BaiduFixtureMutation,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  assertSafeMutation(mutation)
  const url = providerUrl(mutation, 'filemanager')
  url.searchParams.set('opera', 'rename')
  const body = new URLSearchParams({
    async: '0',
    ondup: 'fail',
    filelist: JSON.stringify([{
      path: `${mutation.folderPath.replace(/\/$/, '')}/${mutation.sourceFilename}`,
      newname: mutation.targetFilename,
    }]),
  })
  const response = await fetcher(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  if (!response.ok) throw new Error(`Baidu fixture rename failed (HTTP ${response.status})`)
  const payload = await providerPayload(response, 'rename')
  if (payload.errno !== 0) {
    throw new Error(`Baidu fixture rename failed (errno ${String(payload.errno)})`)
  }
}

export async function waitForBaiduFixtureFilename(
  mutation: BaiduFixtureMutation,
  filename: string,
  options: FixtureWaitOptions = {},
): Promise<void> {
  assertSafeMutation(mutation)
  if (!isSafeFilename(filename)) throw new Error('Baidu fixture filename was unsafe')
  const attempts = options.attempts ?? 30
  const intervalMs = options.intervalMs ?? 2_000
  const fetcher = options.fetcher ?? fetch
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error('Fixture wait attempts were invalid')
  if (!Number.isFinite(intervalMs) || intervalMs < 0) throw new Error('Fixture wait interval was invalid')

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const url = providerUrl(mutation, 'list')
    url.searchParams.set('dir', mutation.folderPath)
    url.searchParams.set('start', '0')
    url.searchParams.set('limit', '100')
    const response = await fetcher(url)
    if (!response.ok) throw new Error(`Baidu fixture listing failed (HTTP ${response.status})`)
    const payload = await providerPayload(response, 'listing')
    if (payload.errno !== 0) {
      throw new Error(`Baidu fixture listing failed (errno ${String(payload.errno)})`)
    }
    if (!Array.isArray(payload.list)) throw new Error('Baidu fixture listing was malformed')
    const names = payload.list.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const item = entry as Record<string, unknown>
      return item.isdir === 0 && typeof item.server_filename === 'string'
        ? [item.server_filename]
        : []
    })
    if (names.includes(filename)) return
    if (attempt + 1 < attempts && intervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
  }
  throw new Error(`Baidu fixture ${filename} was not observable before timeout`)
}

function assertSafeMutation(mutation: BaiduFixtureMutation): void {
  if (!isHttpsUrl(mutation.fileApiUrl)) throw new Error('Baidu file API URL must use HTTPS')
  if (!mutation.accessToken.trim()) throw new Error('Baidu fixture access token was missing')
  if (!isDedicatedFolderPath(mutation.folderPath)) throw new Error('Baidu fixture folder was unsafe')
  if (!isSafeFilename(mutation.sourceFilename) || !isSafeFilename(mutation.targetFilename)) {
    throw new Error('Baidu fixture rename filename was unsafe')
  }
  if (mutation.sourceFilename === mutation.targetFilename) {
    throw new Error('Baidu fixture rename must change the filename')
  }
}

function providerUrl(mutation: BaiduFixtureMutation, method: string): URL {
  const url = new URL(mutation.fileApiUrl)
  url.searchParams.set('method', method)
  url.searchParams.set('access_token', mutation.accessToken)
  return url
}

async function providerPayload(
  response: Response,
  operation: string,
): Promise<Record<string, unknown>> {
  try {
    const payload: unknown = await response.json()
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error()
    return payload as Record<string, unknown>
  } catch {
    throw new Error(`Baidu fixture ${operation} returned malformed JSON`)
  }
}
