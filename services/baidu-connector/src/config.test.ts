import { describe, expect, it } from 'vitest'
import { loadConfig } from './config.js'

const baseEnvironment = {
  DATABASE_URL: 'postgresql://frame_index_connector:password@database/frame_index',
  SUPABASE_URL: 'https://supabase.example.com',
  SUPABASE_SERVICE_ROLE_KEY: `sb_secret_${'a'.repeat(20)}`,
  CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  FRAME_INDEX_PUBLIC_URL: 'https://frame-index.example.com',
  BAIDU_REDIRECT_URI: 'https://connector.example.com/api/baidu/oauth/callback',
  BAIDU_PROVIDER_MODE: 'fake',
}

describe('preview configuration', () => {
  it('uses the production byte, timeout, and RAW decoder defaults', () => {
    const config = loadConfig(baseEnvironment)

    expect(config.preview).toEqual({
      maxSourceBytes: 1_073_741_824,
      conversionTimeoutMs: 300_000,
      rawDecoderBin: 'dcraw_emu',
    })
  })

  it('allows server operators to lower limits without allowing them above the safety caps', () => {
    const config = loadConfig({
      ...baseEnvironment,
      MAX_SOURCE_BYTES: '1048576',
      PREVIEW_CONVERSION_TIMEOUT_MS: '45000',
      RAW_DECODER_BIN: '/opt/libraw/bin/dcraw_emu',
    })

    expect(config.preview).toEqual({
      maxSourceBytes: 1_048_576,
      conversionTimeoutMs: 45_000,
      rawDecoderBin: '/opt/libraw/bin/dcraw_emu',
    })
    expect(() => loadConfig({ ...baseEnvironment, MAX_SOURCE_BYTES: '1073741825' }))
      .toThrow('MAX_SOURCE_BYTES')
    expect(() => loadConfig({ ...baseEnvironment, PREVIEW_CONVERSION_TIMEOUT_MS: '300001' }))
      .toThrow('PREVIEW_CONVERSION_TIMEOUT_MS')
  })
})

describe('database configuration', () => {
  it.each(['postgres', 'supabase_admin', 'connector'])('rejects the unsupported %s database role', (role) => {
    expect(() => loadConfig({
      ...baseEnvironment,
      DATABASE_URL: `postgresql://${role}:password@database/frame_index`,
    })).toThrow('DATABASE_URL must use the frame_index_connector role')
  })
})

describe('Baidu OOB configuration', () => {
  it('allows the documented oob redirect with a local application URL', () => {
    const config = loadConfig({
      ...baseEnvironment,
      FRAME_INDEX_PUBLIC_URL: 'http://127.0.0.1:5173',
      BAIDU_REDIRECT_URI: 'oob',
      BAIDU_PROVIDER_MODE: 'http',
      BAIDU_AUTHORIZE_URL: 'https://openapi.baidu.com/oauth/2.0/authorize',
      BAIDU_TOKEN_URL: 'https://openapi.baidu.com/oauth/2.0/token',
      BAIDU_FILE_API_URL: 'https://pan.baidu.com/rest/2.0/xpan/file',
      BAIDU_MULTIMEDIA_API_URL: 'https://pan.baidu.com/rest/2.0/xpan/multimedia',
      BAIDU_CLIENT_ID: 'client-id',
      BAIDU_CLIENT_SECRET: 'client-secret',
    })

    expect(config.baiduRedirectUri).toBe('oob')
    expect(config.frameIndexPublicUrl).toBe('http://127.0.0.1:5173')
  })
})
