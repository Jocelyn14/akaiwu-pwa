import { CONVERSION_TIMEOUT_MS, MAX_SOURCE_BYTES } from './preview/temp-source.js'

export interface ConnectorConfig {
  databaseUrl: string
  supabaseUrl: string
  supabaseServiceRoleKey: string
  credentialEncryptionKeys: Map<number, Buffer>
  activeCredentialKeyVersion: number
  frameIndexPublicUrl: string
  baiduRedirectUri: string
  baiduProvider:
    | { mode: 'fake' }
    | {
        mode: 'http'
        authorizeUrl: string
        tokenUrl: string
        fileApiUrl: string
        multimediaApiUrl: string
        clientId: string
        clientSecret: string
        requestTimeoutMs: number
        maxRetries: number
        maxRetryDelayMs: number
      }
  preview: {
    maxSourceBytes: number
    conversionTimeoutMs: number
    rawDecoderBin: string
  }
  security: {
    userRateLimit: {
      maxRequests: number
      windowMs: number
      maxUsers: number
    }
  }
}

type Environment = Record<string, string | undefined>

function required(environment: Environment, name: string): string {
  const value = environment[name]?.trim()
  if (!value) throw new Error(`${name} is required`)
  return value
}

function parseUrl(value: string, name: string): URL {
  try {
    return new URL(value)
  } catch {
    throw new Error(`${name} must be a valid URL`)
  }
}

function parseDatabaseUrl(value: string): string {
  const url = parseUrl(value, 'DATABASE_URL')
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must be a PostgreSQL URL')
  }
  if (decodeURIComponent(url.username) !== 'frame_index_connector') {
    throw new Error('DATABASE_URL must use the frame_index_connector role')
  }
  return value
}

function parseSupabaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('SUPABASE_URL must be an HTTP(S) URL')
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) {
    throw new Error('SUPABASE_URL must be an HTTP(S) URL')
  }
  return value
}

function parseHttpUrl(value: string, name: string): string {
  const url = parseUrl(value, name)
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) {
    throw new Error(`${name} must be an HTTP(S) URL`)
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error(`${name} must not contain credentials, query, or fragment`)
  }
  return url.toString()
}

function parseApplicationUrl(value: string, name: string): string {
  const url = new URL(parseHttpUrl(value, name))
  url.pathname = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')
  return url.toString().replace(/\/$/, '')
}

function requireHttps(value: string, name: string): void {
  if (new URL(value).protocol !== 'https:') throw new Error(`${name} must use HTTPS`)
}

function parseHttpsUrl(value: string, name: string): string {
  const url = parseHttpUrl(value, name)
  requireHttps(url, name)
  return url
}

function parseBaiduProvider(environment: Environment): ConnectorConfig['baiduProvider'] {
  const mode = required(environment, 'BAIDU_PROVIDER_MODE')
  if (mode === 'fake') {
    if (environment.NODE_ENV?.trim() === 'production') {
      throw new Error('BAIDU_PROVIDER_MODE=fake is forbidden in production')
    }
    return { mode }
  }
  if (mode !== 'http') throw new Error('BAIDU_PROVIDER_MODE must be fake or http')
  return {
    mode,
    authorizeUrl: parseHttpsUrl(required(environment, 'BAIDU_AUTHORIZE_URL'), 'BAIDU_AUTHORIZE_URL'),
    tokenUrl: parseHttpsUrl(required(environment, 'BAIDU_TOKEN_URL'), 'BAIDU_TOKEN_URL'),
    fileApiUrl: parseHttpsUrl(required(environment, 'BAIDU_FILE_API_URL'), 'BAIDU_FILE_API_URL'),
    multimediaApiUrl: parseHttpsUrl(
      required(environment, 'BAIDU_MULTIMEDIA_API_URL'),
      'BAIDU_MULTIMEDIA_API_URL',
    ),
    clientId: required(environment, 'BAIDU_CLIENT_ID'),
    clientSecret: required(environment, 'BAIDU_CLIENT_SECRET'),
    requestTimeoutMs: parseRequestTimeout(environment.BAIDU_REQUEST_TIMEOUT_MS),
    maxRetries: parseRetryCount(environment.BAIDU_MAX_RETRIES),
    maxRetryDelayMs: parseSafetyLimit(
      environment.BAIDU_MAX_RETRY_DELAY_MS,
      'BAIDU_MAX_RETRY_DELAY_MS',
      2_000,
      10_000,
    ),
  }
}

function parseRetryCount(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 2
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 5) {
    throw new Error('BAIDU_MAX_RETRIES must be an integer from 0 to 5')
  }
  return parsed
}

function parseRequestTimeout(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return 10_000
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 100 || parsed > 120_000) {
    throw new Error('BAIDU_REQUEST_TIMEOUT_MS must be an integer from 100 to 120000')
  }
  return parsed
}

function parseSafetyLimit(
  value: string | undefined,
  name: string,
  defaultValue: number,
  maximum: number,
): number {
  if (value === undefined || value.trim() === '') return defaultValue
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${name} must be an integer from 1 to ${maximum}`)
  }
  return parsed
}

function parsePreviewConfig(environment: Environment): ConnectorConfig['preview'] {
  return {
    maxSourceBytes: parseSafetyLimit(
      environment.MAX_SOURCE_BYTES,
      'MAX_SOURCE_BYTES',
      MAX_SOURCE_BYTES,
      MAX_SOURCE_BYTES,
    ),
    conversionTimeoutMs: parseSafetyLimit(
      environment.PREVIEW_CONVERSION_TIMEOUT_MS,
      'PREVIEW_CONVERSION_TIMEOUT_MS',
      CONVERSION_TIMEOUT_MS,
      CONVERSION_TIMEOUT_MS,
    ),
    rawDecoderBin: environment.RAW_DECODER_BIN?.trim() || 'dcraw_emu',
  }
}

function parseSecurityConfig(environment: Environment): ConnectorConfig['security'] {
  return {
    userRateLimit: {
      maxRequests: parseSafetyLimit(
        environment.CONNECTOR_USER_RATE_LIMIT_PER_MINUTE,
        'CONNECTOR_USER_RATE_LIMIT_PER_MINUTE',
        120,
        10_000,
      ),
      windowMs: 60_000,
      maxUsers: parseSafetyLimit(
        environment.CONNECTOR_RATE_LIMIT_MAX_USERS,
        'CONNECTOR_RATE_LIMIT_MAX_USERS',
        10_000,
        100_000,
      ),
    },
  }
}

function isLegacyServiceRoleJwt(value: string): boolean {
  const parts = value.split('.')
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
    return false
  }

  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
      alg?: unknown
      typ?: unknown
    }
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      role?: unknown
    }
    const signature = Buffer.from(parts[2], 'base64url')
    return (
      header.alg === 'HS256' &&
      (header.typ === undefined || header.typ === 'JWT') &&
      payload.role === 'service_role' &&
      signature.length === 32
    )
  } catch {
    return false
  }
}

function parseServiceRoleKey(value: string): string {
  if (/^sb_secret_[A-Za-z0-9_-]{20,}$/.test(value) || isLegacyServiceRoleJwt(value)) {
    return value
  }
  throw new Error(
    'SUPABASE_SERVICE_ROLE_KEY must be a Supabase secret key or service_role JWT',
  )
}

function parseEncryptionKey(value: string, name = 'CREDENTIAL_ENCRYPTION_KEY'): Buffer {
  const isBase64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  const key = isBase64 ? Buffer.from(value, 'base64') : Buffer.alloc(0)
  if (key.length !== 32) {
    throw new Error(`${name} must decode to 32 bytes`)
  }
  return key
}

function parseCredentialKeys(environment: Environment): {
  credentialEncryptionKeys: Map<number, Buffer>
  activeCredentialKeyVersion: number
} {
  const keyringValue = environment.CREDENTIAL_ENCRYPTION_KEYS?.trim()
  const activeVersionValue = environment.CREDENTIAL_ACTIVE_KEY_VERSION?.trim()
  if (!keyringValue && !activeVersionValue) {
    return {
      credentialEncryptionKeys: new Map([[
        1,
        parseEncryptionKey(required(environment, 'CREDENTIAL_ENCRYPTION_KEY')),
      ]]),
      activeCredentialKeyVersion: 1,
    }
  }
  if (environment.CREDENTIAL_ENCRYPTION_KEY?.trim()) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEY cannot be combined with CREDENTIAL_ENCRYPTION_KEYS')
  }
  if (!keyringValue || !activeVersionValue || !/^[1-9]\d*$/.test(activeVersionValue)) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEYS requires a positive CREDENTIAL_ACTIVE_KEY_VERSION')
  }
  const activeCredentialKeyVersion = Number(activeVersionValue)
  if (!Number.isSafeInteger(activeCredentialKeyVersion)) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEYS has an invalid active version')
  }
  const credentialEncryptionKeys = new Map<number, Buffer>()
  for (const entry of keyringValue.split(',')) {
    const separator = entry.indexOf(':')
    const versionText = entry.slice(0, separator)
    const encodedKey = entry.slice(separator + 1)
    if (separator < 1 || !/^[1-9]\d*$/.test(versionText)) {
      throw new Error('CREDENTIAL_ENCRYPTION_KEYS must use version:base64 entries')
    }
    const version = Number(versionText)
    if (!Number.isSafeInteger(version) || credentialEncryptionKeys.has(version)) {
      throw new Error('CREDENTIAL_ENCRYPTION_KEYS contains a duplicate or invalid version')
    }
    credentialEncryptionKeys.set(
      version,
      parseEncryptionKey(encodedKey, 'CREDENTIAL_ENCRYPTION_KEYS'),
    )
  }
  if (!credentialEncryptionKeys.has(activeCredentialKeyVersion)) {
    throw new Error('CREDENTIAL_ENCRYPTION_KEYS must contain the active version')
  }
  return { credentialEncryptionKeys, activeCredentialKeyVersion }
}

export function loadConfig(environment: Environment = process.env): ConnectorConfig {
  const baiduProvider = parseBaiduProvider(environment)
  const frameIndexPublicUrl = parseApplicationUrl(
    required(environment, 'FRAME_INDEX_PUBLIC_URL'),
    'FRAME_INDEX_PUBLIC_URL',
  )
  const redirectUriValue = required(environment, 'BAIDU_REDIRECT_URI')
  const baiduRedirectUri = redirectUriValue === 'oob'
    ? redirectUriValue
    : parseApplicationUrl(redirectUriValue, 'BAIDU_REDIRECT_URI')
  if (baiduProvider.mode === 'http') {
    if (baiduRedirectUri !== 'oob') {
      requireHttps(frameIndexPublicUrl, 'FRAME_INDEX_PUBLIC_URL')
      requireHttps(baiduRedirectUri, 'BAIDU_REDIRECT_URI')
    }
  }
  const credentialKeys = parseCredentialKeys(environment)
  return {
    databaseUrl: parseDatabaseUrl(required(environment, 'DATABASE_URL')),
    supabaseUrl: parseSupabaseUrl(required(environment, 'SUPABASE_URL')),
    supabaseServiceRoleKey: parseServiceRoleKey(
      required(environment, 'SUPABASE_SERVICE_ROLE_KEY'),
    ),
    ...credentialKeys,
    frameIndexPublicUrl,
    baiduRedirectUri,
    baiduProvider,
    preview: parsePreviewConfig(environment),
    security: parseSecurityConfig(environment),
  }
}
