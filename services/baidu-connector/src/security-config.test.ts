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

describe('connector abuse-control configuration', () => {
  it('uses bounded user rate-limit and Baidu retry defaults', () => {
    expect(loadConfig(baseEnvironment).security).toEqual({
      userRateLimit: { maxRequests: 120, windowMs: 60_000, maxUsers: 10_000 },
    })

    const config = loadConfig({
      ...baseEnvironment,
      BAIDU_PROVIDER_MODE: 'http',
      BAIDU_AUTHORIZE_URL: 'https://openapi.baidu.com/oauth/2.0/authorize',
      BAIDU_TOKEN_URL: 'https://openapi.baidu.com/oauth/2.0/token',
      BAIDU_FILE_API_URL: 'https://pan.baidu.com/rest/2.0/xpan/file',
      BAIDU_MULTIMEDIA_API_URL: 'https://pan.baidu.com/rest/2.0/xpan/multimedia',
      BAIDU_CLIENT_ID: 'client-id',
      BAIDU_CLIENT_SECRET: 'client-secret',
    })
    expect(config.baiduProvider).toMatchObject({ maxRetries: 2, maxRetryDelayMs: 2_000 })
  })

  it('accepts lower operator limits and rejects unbounded values', () => {
    expect(loadConfig({
      ...baseEnvironment,
      CONNECTOR_USER_RATE_LIMIT_PER_MINUTE: '30',
      CONNECTOR_RATE_LIMIT_MAX_USERS: '200',
    }).security.userRateLimit).toEqual({
      maxRequests: 30, windowMs: 60_000, maxUsers: 200,
    })
    expect(() => loadConfig({
      ...baseEnvironment,
      CONNECTOR_USER_RATE_LIMIT_PER_MINUTE: '10001',
    })).toThrow('CONNECTOR_USER_RATE_LIMIT_PER_MINUTE')
  })
})
