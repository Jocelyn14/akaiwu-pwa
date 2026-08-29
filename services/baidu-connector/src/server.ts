import { createClient } from '@supabase/supabase-js'
import { Pool } from 'pg'
import { createConnectorApp } from './app.js'
import { createVerifyUser } from './auth/verify-user.js'
import { FakeBaiduProvider } from './baidu/fake-provider.js'
import { HttpBaiduProvider } from './baidu/http-provider.js'
import { loadConfig } from './config.js'
import { AbandonedDraftPoller, PreviewPoller, startConnectorServer } from './server-lifecycle.js'
import { InMemoryOAuthStateStore } from './oauth/state-store.js'
import { PostgresPreviewRepository, PreviewWorker } from './preview/preview-worker.js'
import { RasterDecoder } from './preview/raster-decoder.js'
import { RawDecoder } from './preview/raw-decoder.js'
import { TempSource } from './preview/temp-source.js'
import {
  PostgresConnectionRepository,
  PostgresCredentialRepository,
  type QueryExecutor,
} from './repositories/connections.js'
import {
  PostgresSourceRepository,
  type TransactionalQueryExecutor,
} from './repositories/sources.js'
import { BaiduCredentialAccess } from './routes/credential-access.js'
import { SupabasePreviewStorage } from './storage/preview-storage.js'

const config = loadConfig()
const pool = new Pool({ connectionString: config.databaseUrl })
function executorFor(executor: { query(text: string, values: unknown[]): Promise<{ rows: unknown[] }> }): QueryExecutor {
  return {
    async query<Row>(text: string, values: readonly unknown[]) {
      const result = await executor.query(text, [...values])
      return { rows: result.rows as Row[] }
    },
  }
}

const database: TransactionalQueryExecutor = {
  async query<Row>(text: string, values: readonly unknown[]) {
    const result = await pool.query(text, [...values])
    return { rows: result.rows as Row[] }
  },
  async transaction<T>(work: (transaction: QueryExecutor) => Promise<T>): Promise<T> {
    const client = await pool.connect()
    try {
      await client.query('begin')
      const result = await work(executorFor(client))
      await client.query('commit')
      return result
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
  },
}
const connections = new PostgresConnectionRepository(database)
const credentials = new PostgresCredentialRepository(database, connections)
const sources = new PostgresSourceRepository(database)
const previews = new PostgresPreviewRepository(database)
const clock = { now: () => new Date() }
const provider =
  config.baiduProvider.mode === 'fake'
    ? new FakeBaiduProvider(new URL(config.baiduRedirectUri).origin, clock)
    : new HttpBaiduProvider(config.baiduProvider, fetch, clock)
const supabase = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
  auth: {
    autoRefreshToken: false,
    detectSessionInUrl: false,
    persistSession: false,
  },
})
const credentialKeys = config.credentialEncryptionKeys
const credentialAccess = new BaiduCredentialAccess({
  provider,
  connections,
  credentials,
  clock,
  credentialKeys,
  activeCredentialKeyVersion: config.activeCredentialKeyVersion,
})
const rasterDecoder = new RasterDecoder()
const tempSources = new TempSource({
  maxBytes: config.preview.maxSourceBytes,
  timeoutMs: config.preview.conversionTimeoutMs,
})
const previewWorker = new PreviewWorker({
  queue: previews,
  storage: new SupabasePreviewStorage({
    supabaseUrl: config.supabaseUrl,
    serviceRoleKey: config.supabaseServiceRoleKey,
    fetcher: fetch,
  }),
  provider,
  access: credentialAccess,
  tempSources,
  rasterDecoder,
  rawDecoder: new RawDecoder({
    rasterDecoder,
    binary: config.preview.rawDecoderBin,
  }),
  processingTimeoutMs: config.preview.conversionTimeoutMs,
})
const app = createConnectorApp({
  verifyUser: createVerifyUser(supabase),
  connections,
  credentials,
  sources,
  previewRetries: previews,
  clock,
  provider,
  oauthStates: new InMemoryOAuthStateStore(),
  publicUrl: config.frameIndexPublicUrl,
  redirectUri: config.baiduRedirectUri,
  credentialKeys,
  activeCredentialKeyVersion: config.activeCredentialKeyVersion,
  enableFakeConsent: config.baiduProvider.mode === 'fake',
  userRateLimit: config.security.userRateLimit,
  audit(event) {
    console.info(JSON.stringify({ event: 'frame_index_audit', ...event }))
  },
})

await startConnectorServer({
  app,
  poller: new PreviewPoller(previewWorker),
  maintenance: new AbandonedDraftPoller(sources, clock),
  scavenge: () => tempSources.scavengeStaleTaskDirectories(),
  closeDatabase: () => pool.end(),
  listenOptions: {
    host: process.env.HOST ?? '0.0.0.0',
    port: Number(process.env.PORT ?? 8787),
  },
})
