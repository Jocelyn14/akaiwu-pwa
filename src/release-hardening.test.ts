import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

function source(path: string): string {
  return readFileSync(join(process.cwd(), path), 'utf8')
}

function environment(path: string): Record<string, string> {
  return Object.fromEntries(source(path)
    .split(/\r?\n/)
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const separator = line.indexOf('=')
      return [line.slice(0, separator), line.slice(separator + 1)]
    }))
}

describe('Baidu release hardening', () => {
  it('documents and proxies the same-origin local connector safely', () => {
    const environment = source('.env.example')
    const vite = source('vite.config.ts')
    const readme = source('README.md')

    expect(environment).toContain('SUPABASE_URL=')
    expect(environment).toContain('VITE_BAIDU_CONNECTOR_BASE_URL=/api')
    expect(environment).toContain('BAIDU_CONNECTOR_DEV_TARGET=http://127.0.0.1:8787')
    expect(vite).toContain("'/api'")
    expect(vite).toContain('BAIDU_CONNECTOR_DEV_TARGET')
    expect(vite).toContain('assertLoopbackProxyTarget')
    expect(readme).toContain('pnpm.cmd dev:connector')
    expect(readme).toContain('pnpm.cmd dev')
  })

  it('keeps fake E2E honest and proves the offline roll contents and controls', () => {
    const e2e = source('tests/e2e/baidu-reference.spec.ts')
    const readme = source('README.md')

    expect(e2e).toContain("getByRole('img'")
    expect(e2e).toContain("name: '取消收藏 001.jpg'")
    expect(e2e).toContain("name: /手动同步/")
    expect(e2e).toContain("name: '在百度网盘打开'")
    expect(readme).toContain('内存仓库')
    expect(readme).toContain('静态 SVG')
    expect(readme).toContain('未完成真实 PostgreSQL、Storage 或预览 worker 的纵向验收')
  })

  it('makes the real Baidu gate single-project and asserts only observable fixture identity', () => {
    const gate = source('tests/e2e/baidu-provider-gate.spec.ts')
    const gateSupport = source('src/test/real-baidu-acceptance.ts')
    const playwright = source('playwright.config.ts')

    for (const prerequisite of [
      'REAL_BAIDU_APP_APPROVED',
      'REAL_BAIDU_MANUAL_OAUTH',
      'REAL_TEST_BAIDU_ACCOUNT_LABEL',
      'REAL_TEST_FOLDER_PATH',
      'REAL_TEST_JPEG_FILENAME',
      'REAL_TEST_RENAMED_JPEG_FILENAME',
      'REAL_TEST_TIFF_RAW_FILENAME',
      'REAL_TEST_STORAGE_READY',
      'REAL_TEST_DISPOSABLE_FOLDER',
      'REAL_TEST_MUTATION_ACCESS_TOKEN',
    ]) expect(`${gate}\n${gateSupport}`).toContain(prerequisite)
    expect(gate).not.toContain('REAL_TEST_BAIDU_ACCOUNT_ID')
    expect(gate).not.toContain('REAL_TEST_FOLDER_ID')
    expect(gate).not.toContain('REAL_APPROVED_SCOPES')
    expect(gate).toContain('waitForURL')
    expect(gate).toContain('确认并应用同步')
    expect(playwright).toContain("name: 'real-baidu'")
    expect(playwright).toContain('testIgnore')
    expect(playwright).toContain('testMatch')
  })

  it('checks PUBLIC ACLs by grantee zero and anon separately', () => {
    const restore = source('infra/restore.sh')
    const pgTap = source('supabase/tests/baidu_references_test.sql')

    expect(restore).toContain('aclexplode')
    expect(restore).toContain('grantee = 0')
    expect(restore).toContain("has_schema_privilege('anon'")
    expect(restore).not.toContain("has_schema_privilege('public'")
    expect(pgTap).toContain('aclexplode')
    expect(pgTap).toContain('grantee = 0')
    expect(pgTap).toContain("hasnt_schema_privilege(\n  'anon'")
    expect(pgTap).not.toContain("hasnt_schema_privilege(\n  'public'")
  })

  it('compares exact database and Storage byte manifests and rejects unrecognized previews', () => {
    const backup = source('infra/backup.sh')
    const restore = source('infra/restore.sh')

    expect(backup).toContain('source-counts.manifest')
    expect(backup).toContain("'preview_objects='")
    expect(restore).toContain('source-counts.manifest')
    expect(restore).toContain('cmp -s')
    expect(backup).toContain('storage-files.manifest')
    expect(restore).toContain('restored-storage-files.manifest')
    expect(restore).toContain('verify-storage-volume.mjs')
    expect(restore).toContain('invalid_preview_object_count')
    expect(restore).toContain("metadata->>'mimetype'")
    expect(restore).not.toContain('original_object_count')
    expect(restore.indexOf('preflight checks passed')).toBeLessThan(restore.indexOf('pg_restore -U postgres'))
    expect(backup.indexOf('storage.tar.gz')).toBeLessThan(backup.indexOf('storage-files.manifest'))
  })

  it('limits private preview caching to token-free configured Supabase preview paths', () => {
    const vite = source('vite.config.ts')
    const main = source('src/main.tsx')

    expect(vite).toContain('VITE_SUPABASE_URL')
    expect(vite).toContain('/storage/v1/object/(?:sign|authenticated)/previews/')
    expect(vite).toContain('cacheKeyWillBeUsed')
    expect(vite).toContain("url.search = ''")
    expect(vite).toContain('7 * 24 * 60 * 60')
    expect(main).toContain('clearPrivatePreviewCache')
    expect(main).toContain("event === 'SIGNED_OUT'")
  })

  it('excludes secret env variants and pins the package manager', () => {
    expect(source('.dockerignore')).toContain('.env*')
    expect(JSON.parse(source('package.json'))).toMatchObject({ packageManager: 'pnpm@11.19.0' })
  })

  it('documents local and Baidu preview paths separately', () => {
    const readme = source('README.md')

    expect(readme).toContain('<用户 UUID>/<胶卷 UUID>/<照片 UUID>.jpg')
    expect(readme).toContain('<用户 UUID>/baidu/<provider file ID>/<remote revision>.jpg')
  })

  it('maps the executable production HTTPS example to its public origin and standard ports', () => {
    const compose = source('infra/docker-compose.app.yml')
    const local = environment('.env.example')
    const production = environment('.env.production.example')
    const publicUrl = new URL(production.FRAME_INDEX_PUBLIC_URL)
    const redirectUrl = new URL(production.BAIDU_REDIRECT_URI)
    const portDefault = (name: string, containerPort: string) => compose.match(
      new RegExp(`\\$\\{${name}:-([0-9]+)\\}:${containerPort}`),
    )?.[1]

    expect(publicUrl.protocol).toBe('https:')
    expect(publicUrl.hostname).toBe(production.FRAME_INDEX_HOST)
    expect(redirectUrl.origin).toBe(publicUrl.origin)
    expect(redirectUrl.pathname).toBe('/api/baidu/oauth/callback')
    expect(production.FRAME_INDEX_HTTP_PORT).toBe('80')
    expect(production.FRAME_INDEX_HTTPS_PORT).toBe('443')
    expect(portDefault('FRAME_INDEX_HTTP_PORT', '80')).toBe('80')
    expect(portDefault('FRAME_INDEX_HTTPS_PORT', '443')).toBe('443')
    expect(local.FRAME_INDEX_HOST).toBe('localhost')
    expect(local.FRAME_INDEX_HTTP_PORT).toBe('8080')
    expect(local.FRAME_INDEX_HTTPS_PORT).toBe('8443')
  })
})
