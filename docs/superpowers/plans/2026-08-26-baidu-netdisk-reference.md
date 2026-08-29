# Baidu Netdisk Reference Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let one FRAME INDEX user connect one personal Baidu Netdisk account, create a roll from one remote folder, cache only 512px previews, preserve favorites/tags when sources disappear, and manually review/apply sync changes.

**Architecture:** Keep the React PWA and existing Supabase archive intact. Add a small Fastify `baidu-connector` service behind Caddy for OAuth, token storage, remote listing, sync planning, and preview conversion; put provider-neutral contracts and grouping logic in a shared workspace package used by both the PWA and connector. Complete the feature against a deterministic fake Baidu provider first, then activate the HTTP provider only after Baidu approves the app and an HTTPS callback URL exists.

**Tech Stack:** React 19, TypeScript 5.9, Vite 7, Vitest, Playwright, Dexie 4, Supabase Auth/PostgreSQL/Storage, Fastify, `pg`, Node `crypto`, `sharp/libvips`, LibRaw command adapter, Docker Compose, Caddy.

**Spec:** `docs/superpowers/specs/2026-08-26-baidu-netdisk-reference-design.md`

## Global Constraints

- One FRAME INDEX user binds exactly one personal Baidu Netdisk account.
- One selected Baidu folder creates exactly one roll; recursive listing is enabled.
- Never upload or permanently store scan originals in PostgreSQL or Supabase Storage.
- Cache only private JPEG previews with longest edge 512px and quality 82.
- Group same-stem JPEG/TIFF/RAW assets into one logical photo; duplicate same-extension stems remain separate conflicts.
- Manual sync is plan-then-confirm; existing photo order, favorite, tags, caption, notes, and collections cannot be overwritten.
- Missing sources keep cached previews and user metadata and receive an explicit unavailable state.
- OAuth secrets and tokens never enter the PWA, IndexedDB, logs, exports, or repository.
- Remote operations require a network connection; cached archive browsing and existing offline mutation behavior remain available.
- Real Baidu acceptance remains externally blocked until app approval, approved read/list/preview scopes, client credentials, and an HTTPS callback URL are available.

## File Structure

Create a workspace package `packages/baidu-contracts` for provider-neutral DTOs and pure grouping/diff functions. Create `services/baidu-connector` for server-only OAuth, repositories, provider adapters, sync services, preview workers, and HTTP routes. Keep frontend API transport in `src/data/baidu-client.ts`; keep visual pieces in focused components rather than growing `App.tsx` or `ImportRollDialog.tsx` further.

---

### Task 1: Workspace and Baidu contracts

**Files:**
- Modify: `pnpm-workspace.yaml`
- Modify: `package.json`
- Create: `packages/baidu-contracts/package.json`
- Create: `packages/baidu-contracts/tsconfig.json`
- Create: `packages/baidu-contracts/src/index.ts`
- Create: `packages/baidu-contracts/src/group-assets.ts`
- Test: `packages/baidu-contracts/src/group-assets.test.ts`

**Interfaces:**
- Produces: `CloudConnection`, `RemoteFolder`, `RemoteFile`, `RollSource`, `PhotoAsset`, `SyncDiff`, `SyncRun`, `groupRemoteFiles(files)`.
- Consumes: no earlier feature interfaces.

- [ ] **Step 1: Add the workspace package and failing grouping tests**

Update `pnpm-workspace.yaml` with:

```yaml
packages:
  - .
  - packages/*
  - services/*
```

Create `packages/baidu-contracts/package.json` as:

```json
{
  "name": "@frame-index/baidu-contracts",
  "private": true,
  "type": "module",
  "exports": "./src/index.ts",
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc --noEmit"
  },
  "devDependencies": {
    "typescript": "~5.9.2",
    "vitest": "^3.2.4"
  }
}
```

Create `packages/baidu-contracts/tsconfig.json` so the package checks independently without changing the app project references:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": ["vitest/globals"]
  },
  "include": ["src"]
}
```

Add `"@frame-index/baidu-contracts": "workspace:*"` to the root dependencies after the package is created.

Define fixtures and expectations in `group-assets.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { groupRemoteFiles } from './group-assets'

describe('groupRemoteFiles', () => {
  it('groups same-stem JPEG, TIFF and RAW assets into one logical photo', () => {
    const groups = groupRemoteFiles([
      remoteFile('jpeg-1', '/roll/JPEG/001.jpg', 'image/jpeg'),
      remoteFile('tiff-1', '/roll/TIFF/001.tif', 'image/tiff'),
      remoteFile('raw-1', '/roll/RAW/001.ARW', 'image/x-sony-arw')
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0]?.assets.map((asset) => asset.role)).toEqual(['preview', 'master', 'raw'])
  })

  it('does not merge duplicate same-extension stems', () => {
    const groups = groupRemoteFiles([
      remoteFile('left', '/roll/a/001.jpg', 'image/jpeg'),
      remoteFile('right', '/roll/b/001.jpg', 'image/jpeg')
    ])
    expect(groups).toHaveLength(2)
    expect(groups.every((group) => group.conflict === 'duplicate-extension')).toBe(true)
  })
})
```

- [ ] **Step 2: Run the focused tests and verify RED**

Run:

```powershell
pnpm.cmd --filter @frame-index/baidu-contracts test
```

Expected: FAIL because `groupRemoteFiles` and contract types do not exist.

- [ ] **Step 3: Implement the package contracts and deterministic grouping**

Use these public shapes in `packages/baidu-contracts/src/index.ts`:

```ts
export type Provider = 'baidu'
export type ConnectionStatus = 'connected' | 'needs_reauth' | 'disconnected'
export type SourceStatus = 'active' | 'missing' | 'unreadable'
export type AssetRole = 'preview' | 'master' | 'raw'
export type PreviewStatus = 'pending' | 'ready' | 'failed'

export interface RemoteFile {
  id: string
  name: string
  path: string
  mimeType: string
  sizeBytes: number
  modifiedAt: string
  revision: string
  webUrl: string | null
}

export interface AssetGroup {
  key: string
  displayName: string
  conflict: 'duplicate-extension' | null
  assets: Array<RemoteFile & { role: AssetRole }>
}

export interface SyncDiff {
  added: AssetGroup[]
  updated: AssetGroup[]
  restored: AssetGroup[]
  missingAssetIds: string[]
  conflicts: AssetGroup[]
}

export interface CloudConnection {
  id: string
  ownerId: string
  provider: Provider
  accountLabel: string
  status: ConnectionStatus
  grantedScopes: string[]
  lastSyncedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface RemoteFolder {
  id: string
  name: string
  path: string
  webUrl: string | null
}

export interface RollSource {
  rollId: string
  ownerId: string
  connectionId: string
  provider: Provider
  folderId: string
  folderPath: string
  folderWebUrl: string | null
  recursive: true
  syncStatus: 'idle' | 'planning' | 'applying' | 'error'
  lastSyncedAt: string | null
}

export interface PhotoAsset {
  id: string
  ownerId: string
  photoId: string
  connectionId: string
  providerFileId: string
  filename: string
  relativePath: string
  extension: string
  mimeType: string
  assetRole: AssetRole
  sizeBytes: number
  remoteModifiedAt: string
  remoteRevision: string
  webUrl: string | null
  sourceStatus: SourceStatus
  previewStatus: PreviewStatus
  previewError: string
  missingSince: string | null
}

export interface SyncRun {
  id: string
  ownerId: string
  rollId: string
  status: 'planned' | 'applying' | 'completed' | 'failed' | 'expired'
  diff: SyncDiff
  expiresAt: string
  createdAt: string
  completedAt: string | null
}
```

Implement `normalizeStem()` with Unicode NFC, lower-case comparison, last-extension removal, and natural ordering. Classify `.jpg/.jpeg/.png/.bmp/.gif` as `preview`, `.tif/.tiff` as `master`, and `.arw/.dng/.nef/.cr2/.cr3` as `raw`.

- [ ] **Step 4: Run package tests and type checks**

```powershell
pnpm.cmd --filter @frame-index/baidu-contracts test
pnpm.cmd --filter @frame-index/baidu-contracts typecheck
```

Expected: all contract tests pass with zero type errors.

- [ ] **Step 5: Commit the contracts**

```powershell
git add pnpm-workspace.yaml package.json pnpm-lock.yaml packages/baidu-contracts
git commit -m "feat: add Baidu reference contracts"
```

---

### Task 2: PostgreSQL source model and IndexedDB cache

**Files:**
- Create: `supabase/migrations/202608260002_baidu_references.sql`
- Create: `supabase/tests/baidu_references_test.sql`
- Modify: `src/domain/types.ts`
- Modify: `src/data/archive-database.ts`
- Test: `src/data/archive-database.test.ts`
- Modify: `src/domain/export.test.ts`
- Modify: `src/domain/search.test.ts`

**Interfaces:**
- Consumes: contracts from Task 1.
- Produces: `ArchiveSnapshot.cloudConnections`, `rollSources`, `photoAssets`, and `syncRuns`; Dexie version 2 stores for the same entities.

- [ ] **Step 1: Write failing local-cache and RLS tests**

Add an `ArchiveDatabase` test that saves a snapshot containing one `RollSource` and three `PhotoAsset` records, reloads it, and verifies another owner cannot see them. Add pgTAP assertions that `authenticated` cannot select `private.cloud_credentials` and cannot insert another user's `roll_sources`.

```ts
expect((await joDatabase.getSnapshot()).photoAssets.map((asset) => asset.providerFileId))
  .toEqual(['jpeg-1', 'tiff-1', 'raw-1'])
expect((await otherDatabase.getSnapshot()).photoAssets).toEqual([])
```

- [ ] **Step 2: Run focused tests and verify RED**

```powershell
pnpm.cmd test -- src/data/archive-database.test.ts
pnpm.cmd exec supabase test db
```

Expected: TypeScript fails because source arrays do not exist; database test fails because the migration is absent.

- [ ] **Step 3: Add the SQL migration with private credential isolation**

Create public tables `cloud_connections`, `roll_sources`, `photo_assets`, and `sync_runs`, plus `private.cloud_credentials`. Required constraints include:

```sql
create schema if not exists private;
revoke all on schema private from anon, authenticated;

create table public.cloud_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider = 'baidu'),
  account_label text not null default '',
  status text not null check (status in ('connected', 'needs_reauth', 'disconnected')),
  granted_scopes text[] not null default '{}',
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider)
);

create table private.cloud_credentials (
  connection_id uuid primary key references public.cloud_connections(id) on delete cascade,
  encrypted_access_token text not null,
  encrypted_refresh_token text not null,
  token_expires_at timestamptz not null,
  key_version integer not null,
  updated_at timestamptz not null default now()
);
```

Add the remaining columns exactly as specified in the design. Add `preview_status` and `preview_error` to `photo_assets` so failed work can be retried. Enable RLS on all public tables with owner-select policies only; connector writes use its server database role. Do not grant any private-schema privilege to `anon` or `authenticated`.

The source tables must use these keys and status checks:

```sql
create table public.roll_sources (
  roll_id uuid primary key references public.rolls(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  connection_id uuid not null references public.cloud_connections(id) on delete cascade,
  provider text not null check (provider = 'baidu'),
  folder_id text not null,
  folder_path text not null,
  folder_web_url text,
  recursive boolean not null default true check (recursive),
  sync_status text not null default 'idle' check (sync_status in ('idle','planning','applying','error')),
  last_synced_at timestamptz,
  unique (connection_id, folder_id)
);

create table public.photo_assets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  photo_id uuid not null references public.photos(id) on delete cascade,
  connection_id uuid not null references public.cloud_connections(id) on delete cascade,
  provider_file_id text not null,
  filename text not null,
  relative_path text not null,
  extension text not null,
  mime_type text not null,
  asset_role text not null check (asset_role in ('preview','master','raw')),
  size_bytes bigint not null check (size_bytes >= 0),
  remote_modified_at timestamptz not null,
  remote_revision text not null,
  web_url text,
  source_status text not null check (source_status in ('active','missing','unreadable')),
  preview_status text not null default 'pending' check (preview_status in ('pending','ready','failed')),
  preview_error text not null default '',
  missing_since timestamptz,
  unique (connection_id, provider_file_id)
);

create table public.sync_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  roll_id uuid not null references public.rolls(id) on delete cascade,
  status text not null check (status in ('planned','applying','completed','failed','expired')),
  diff_json jsonb not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
```

- [ ] **Step 4: Upgrade domain snapshot and Dexie atomically**

Keep `Roll` and `Photo` unchanged. Extend `ArchiveSnapshot`:

```ts
export interface ArchiveSnapshot {
  rolls: Roll[]
  photos: Photo[]
  tags: Tag[]
  collections: Collection[]
  cloudConnections: CloudConnection[]
  rollSources: RollSource[]
  photoAssets: PhotoAsset[]
  syncRuns: SyncRun[]
}
```

Add Dexie version 2 stores and include them in `getSnapshot()` and `replaceSnapshot()` owner filtering. Update all literal snapshots in tests to include empty source arrays. Ensure JSON export includes source metadata but no credential type exists in frontend code.

- [ ] **Step 5: Run focused and full data tests**

```powershell
pnpm.cmd test -- src/data/archive-database.test.ts src/domain/export.test.ts src/domain/search.test.ts
pnpm.cmd exec supabase test db
```

Expected: all tests pass; private credential access is denied for authenticated users.

- [ ] **Step 6: Commit the storage model**

```powershell
git add supabase src/domain/types.ts src/data/archive-database.ts src/data/archive-database.test.ts src/domain/export.test.ts src/domain/search.test.ts
git commit -m "feat: persist remote photo references"
```

---

### Task 3: Connector service, authentication, and credential encryption

**Files:**
- Create: `services/baidu-connector/package.json`
- Create: `services/baidu-connector/tsconfig.json`
- Create: `services/baidu-connector/src/config.ts`
- Create: `services/baidu-connector/src/app.ts`
- Create: `services/baidu-connector/src/server.ts`
- Create: `services/baidu-connector/src/auth/verify-user.ts`
- Create: `services/baidu-connector/src/security/credentials.ts`
- Create: `services/baidu-connector/src/repositories/connections.ts`
- Test: `services/baidu-connector/src/app.test.ts`
- Test: `services/baidu-connector/src/security/credentials.test.ts`

**Interfaces:**
- Consumes: `CloudConnection` from Task 1 and Task 2 SQL schema.
- Produces: `createConnectorApp(dependencies)`, `sealCredential()`, `openCredential()`, `ConnectionRepository`, authenticated `/api/health` and `/api/baidu/connection` routes.

- [ ] **Step 1: Scaffold the service and write failing security tests**

Create `services/baidu-connector/package.json` with exact runtime boundaries:

```json
{
  "name": "@frame-index/baidu-connector",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "tsx watch src/server.ts",
    "test": "vitest run",
    "typecheck": "tsc --noEmit",
    "build": "tsup src/server.ts --format esm --dts false --clean",
    "start": "node dist/server.js"
  },
  "dependencies": {
    "@frame-index/baidu-contracts": "workspace:*",
    "@supabase/supabase-js": "^2.57.4",
    "fastify": "^5.6.0",
    "pg": "^8.16.0",
    "sharp": "^0.34.0"
  },
  "devDependencies": {
    "@types/node": "^24.3.1",
    "@types/pg": "^8.15.0",
    "tsup": "^8.5.0",
    "tsx": "^4.20.0",
    "typescript": "~5.9.2",
    "vitest": "^3.2.4"
  }
}
```

Create `services/baidu-connector/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "types": ["node", "vitest/globals"]
  },
  "include": ["src"]
}
```

Use Fastify dependency injection:

```ts
export interface ConnectorDependencies {
  verifyUser(token: string): Promise<{ userId: string }>
  connections: ConnectionRepository
  credentials: CredentialRepository
  clock: { now(): Date }
}

export function createConnectorApp(deps: ConnectorDependencies): FastifyInstance
```

Tests must prove: missing bearer token returns 401; another user's connection is never returned; AES-GCM round-trip succeeds; tampered ciphertext fails; JSON responses never contain `access_token`, `refresh_token`, `client_secret`, or encrypted token fields.

- [ ] **Step 2: Run service tests and verify RED**

```powershell
pnpm.cmd --filter @frame-index/baidu-connector test -- app.test.ts credentials.test.ts
```

Expected: FAIL because the service package and functions do not exist.

- [ ] **Step 3: Implement strict config and AES-256-GCM envelopes**

`config.ts` must reject missing or malformed `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and a base64-decoded 32-byte `CREDENTIAL_ENCRYPTION_KEY`. Use an envelope string with version, IV, auth tag, and ciphertext:

```ts
export function sealCredential(value: string, key: Buffer, keyVersion: number): string
export function openCredential(envelope: string, keys: Map<number, Buffer>): string
```

Use random 12-byte IVs and `aes-256-gcm`. Never log function arguments.

- [ ] **Step 4: Implement user verification and repositories**

`verify-user.ts` extracts the bearer token and calls Supabase Auth `getUser(token)`. Repositories use parameterized `pg` queries; every public query includes `user_id = $1`, and credentials are accessed only by `connection_id` after ownership is proven.

- [ ] **Step 5: Run tests, typecheck, and build**

```powershell
pnpm.cmd --filter @frame-index/baidu-connector test
pnpm.cmd --filter @frame-index/baidu-connector typecheck
pnpm.cmd --filter @frame-index/baidu-connector build
```

Expected: all service security tests pass and an ESM production bundle is produced.

- [ ] **Step 6: Commit the connector foundation**

```powershell
git add services/baidu-connector pnpm-workspace.yaml pnpm-lock.yaml
git commit -m "feat: add secure Baidu connector service"
```

---

### Task 4: OAuth lifecycle and folder browsing with a deterministic provider

**Files:**
- Create: `services/baidu-connector/src/baidu/provider.ts`
- Create: `services/baidu-connector/src/baidu/fake-provider.ts`
- Create: `services/baidu-connector/src/baidu/http-provider.ts`
- Create: `services/baidu-connector/src/oauth/state-store.ts`
- Create: `services/baidu-connector/src/routes/oauth.ts`
- Create: `services/baidu-connector/src/routes/folders.ts`
- Test: `services/baidu-connector/src/routes/oauth.test.ts`
- Test: `services/baidu-connector/src/routes/folders.test.ts`
- Create: `services/baidu-connector/test/fixtures/baidu-folders.json`

**Interfaces:**
- Consumes: authenticated app and credential repositories from Task 3.
- Produces: `BaiduProvider`, OAuth routes, paginated folder route, fake mode selected by `BAIDU_PROVIDER_MODE=fake`.

- [ ] **Step 1: Write failing OAuth and pagination tests**

Define the provider boundary:

```ts
export interface BaiduProvider {
  authorizationUrl(input: { state: string; redirectUri: string }): string
  exchangeCode(code: string, redirectUri: string): Promise<TokenSet>
  refreshToken(refreshToken: string): Promise<TokenSet>
  account(accessToken: string): Promise<{ id: string; label: string }>
  folders(accessToken: string, parentId: string, cursor: string | null): Promise<FolderPage>
  files(accessToken: string, folderId: string, cursor: string | null): Promise<FilePage>
  preview(accessToken: string, fileId: string): Promise<ReadableStream<Uint8Array> | null>
  source(accessToken: string, fileId: string): Promise<ReadableStream<Uint8Array>>
}

export interface TokenSet {
  accessToken: string
  refreshToken: string
  expiresAt: Date
  scopes: string[]
}

export interface FolderPage {
  items: RemoteFolder[]
  nextCursor: string | null
}

export interface FilePage {
  items: RemoteFile[]
  folders: RemoteFolder[]
  nextCursor: string | null
}
```

Test single-use 10-minute OAuth state, wrong-user state rejection, code exchange, encrypted credential persistence, refresh-on-expiry, and two-page folder listing.

- [ ] **Step 2: Run focused tests and verify RED**

```powershell
pnpm.cmd --filter @frame-index/baidu-connector test -- oauth.test.ts folders.test.ts
```

Expected: FAIL because provider and routes are absent.

- [ ] **Step 3: Implement fake provider and OAuth routes**

`POST /api/baidu/oauth/start` returns `{ authorizeUrl }`. `GET /api/baidu/oauth/callback` consumes state, saves encrypted credentials, and redirects to `${FRAME_INDEX_PUBLIC_URL}/?baidu=connected`. Fake mode redirects through an internal consent route and uses fixture folders; it must exercise the same state and credential code as HTTP mode.

- [ ] **Step 4: Implement HTTP provider behind explicit endpoint configuration**

Require `BAIDU_AUTHORIZE_URL`, `BAIDU_TOKEN_URL`, `BAIDU_FILE_API_URL`, `BAIDU_MULTIMEDIA_API_URL`, `BAIDU_CLIENT_ID`, `BAIDU_CLIENT_SECRET`, and `BAIDU_REDIRECT_URI` in HTTP mode. Map provider responses into `RemoteFolder` and `RemoteFile` immediately; no Baidu response shape may escape the adapter. Treat non-zero provider error codes as typed connector errors and never treat an error response as an empty page.

- [ ] **Step 5: Implement paginated folder route and refresh-on-expiry**

`GET /api/baidu/folders?parent_id=<id>&cursor=<cursor>` returns:

```ts
interface FolderPage {
  items: RemoteFolder[]
  nextCursor: string | null
}
```

Before calling the provider, refresh a token that expires within 60 seconds. A failed refresh updates connection status to `needs_reauth` and returns `BAIDU_REAUTH_REQUIRED`.

- [ ] **Step 6: Run service tests and commit**

```powershell
pnpm.cmd --filter @frame-index/baidu-connector test
pnpm.cmd --filter @frame-index/baidu-connector typecheck
git add services/baidu-connector
git commit -m "feat: connect and browse Baidu folders"
```

---

### Task 5: Manual sync planning and transactional apply

**Files:**
- Create: `services/baidu-connector/src/sync/plan-sync.ts`
- Create: `services/baidu-connector/src/sync/apply-sync.ts`
- Create: `services/baidu-connector/src/repositories/sources.ts`
- Create: `services/baidu-connector/src/routes/sync.ts`
- Test: `services/baidu-connector/src/sync/plan-sync.test.ts`
- Test: `services/baidu-connector/src/sync/apply-sync.test.ts`
- Create: `services/baidu-connector/test/fixtures/mixed-roll.json`

**Interfaces:**
- Consumes: `groupRemoteFiles`, `BaiduProvider.files`, source tables.
- Produces: `planSync(input): SyncDiff`, `applySync(runId, userId)`, roll-source and photo-asset repositories, source/sync routes.

- [ ] **Step 1: Write failing diff tests from literal remote snapshots**

Cover first import, added frame, metadata update, same-ID rename/move, missing asset, restored asset, duplicate-extension conflict, and preservation of existing photo position and flags. Use literal expected arrays rather than calling grouping helpers to build expectations.

```ts
expect(planSync({ existing, remote })).toMatchObject({
  added: [{ displayName: '003' }],
  missingAssetIds: ['raw-002'],
  restored: [{ displayName: '001' }]
})
```

The planner signature is:

```ts
export interface ExistingSyncState {
  photos: Photo[]
  assets: PhotoAsset[]
}

export function planSync(input: {
  existing: ExistingSyncState
  remote: RemoteFile[]
  now: string
}): SyncDiff
```

- [ ] **Step 2: Run sync tests and verify RED**

```powershell
pnpm.cmd --filter @frame-index/baidu-connector test -- plan-sync.test.ts apply-sync.test.ts
```

Expected: FAIL because planner and repositories are absent.

- [ ] **Step 3: Implement recursive listing and pure plan generation**

Walk folder pages iteratively with a visited-folder set. Fail the whole plan on any incomplete page. Group files, compare provider IDs and revisions, and store the full diff in `sync_runs` with a 24-hour expiry. Planning performs no mutation to rolls, photos, assets, or Storage.

- [ ] **Step 4: Implement remote roll source creation**

`POST /api/rolls/:rollId/source` accepts validated roll metadata and one `RemoteFolder`, creates a draft roll plus `roll_sources`, then returns a first `SyncRun`. Reject reuse of a folder already linked to another active roll for the same user.

- [ ] **Step 5: Implement transactional apply**

`POST /api/rolls/:rollId/sync/apply` accepts `{ syncRunId }`, locks the run, rechecks user/roll/expiry, and applies changes in one `pg` transaction. Existing photos retain `position`, favorite, caption, notes, tags, and collection rows. New photo positions start after the existing maximum. Missing assets update status only; when all assets are missing, the logical photo remains active.

- [ ] **Step 6: Run connector tests and commit**

```powershell
pnpm.cmd --filter @frame-index/baidu-connector test
pnpm.cmd --filter @frame-index/baidu-connector typecheck
git add services/baidu-connector
git commit -m "feat: plan and apply Baidu folder sync"
```

---

### Task 6: Durable 512px preview pipeline for JPEG, TIFF, and RAW

**Files:**
- Create: `services/baidu-connector/src/preview/preview-worker.ts`
- Create: `services/baidu-connector/src/preview/raster-decoder.ts`
- Create: `services/baidu-connector/src/preview/raw-decoder.ts`
- Create: `services/baidu-connector/src/preview/temp-source.ts`
- Create: `services/baidu-connector/src/storage/preview-storage.ts`
- Create: `services/baidu-connector/src/routes/previews.ts`
- Test: `services/baidu-connector/src/preview/preview-worker.test.ts`
- Test: `services/baidu-connector/src/preview/temp-source.test.ts`
- Create: `services/baidu-connector/test/fixtures/sample.jpg`
- Create: `services/baidu-connector/test/fixtures/sample.tif`

**Interfaces:**
- Consumes: pending `photo_assets`, provider preview/source streams, Supabase Storage.
- Produces: `PreviewWorker.runNext()`, `RasterDecoder`, `RawDecoder`, retry route, private preview path.

- [ ] **Step 1: Write failing priority, limit, and cleanup tests**

Test provider-thumbnail priority, JPEG/TIFF conversion, RAW decoder invocation, 512px bound, quality output, 1GiB rejection, five-minute timeout, Storage failure preserving old preview, and temp-file deletion on success/error/abort.

```ts
expect(await imageMetadata(uploadedBytes)).toMatchObject({ width: 512, format: 'jpeg' })
expect(tempDirectoryEntries()).toEqual([])
expect(databaseAsset.previewStatus).toBe('failed')
expect(databasePhoto.previewPath).toBe(previousPreviewPath)
```

- [ ] **Step 2: Run focused preview tests and verify RED**

```powershell
pnpm.cmd --filter @frame-index/baidu-connector test -- preview-worker.test.ts temp-source.test.ts
```

Expected: FAIL because preview worker and decoders are absent.

- [ ] **Step 3: Implement bounded temp streaming and raster conversion**

Stream to a connector-owned temp directory while counting bytes; abort above `MAX_SOURCE_BYTES` (default `1073741824`). Always unlink in `finally`. Use `sharp` with auto-orientation, `resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })`, and `jpeg({ quality: 82 })`.

- [ ] **Step 4: Implement the RAW adapter without shell interpolation**

Invoke `RAW_DECODER_BIN` with `execFile`, an explicit argument array, a five-minute timeout, and a generated output path under the owned temp directory. The default container command is `dcraw_emu`; tests inject a fake executor. Never concatenate a filename into a shell command.

- [ ] **Step 5: Implement persistent queue polling and safe Storage replacement**

Process one `pending` asset at a time. Upload to `<user_id>/baidu/<provider_file_id>/<remote_revision>.jpg`, verify the object exists, update `photos.preview_path` and asset status, then remove the previous object. On failure set `preview_status='failed'` and stable `preview_error` without clearing the old path.

- [ ] **Step 6: Add retry route and run tests**

`POST /api/photos/:photoId/preview/retry` changes failed assets owned by the user back to `pending`; it cannot retry another user's photo.

```powershell
pnpm.cmd --filter @frame-index/baidu-connector test
pnpm.cmd --filter @frame-index/baidu-connector build
git add services/baidu-connector
git commit -m "feat: cache remote film previews"
```

---

### Task 7: PWA connector client, connection card, and folder picker

**Files:**
- Create: `src/data/baidu-client.ts`
- Test: `src/data/baidu-client.test.ts`
- Create: `src/components/BaiduConnectionCard.tsx`
- Test: `src/components/BaiduConnectionCard.test.tsx`
- Create: `src/components/BaiduFolderPicker.tsx`
- Test: `src/components/BaiduFolderPicker.test.tsx`
- Modify: `src/components/SettingsView.tsx`
- Modify: `src/main.tsx`
- Modify: `src/styles/app.css`
- Modify: `src/vite-env.d.ts`

**Interfaces:**
- Consumes: connector routes from Tasks 4-6 and contract DTOs.
- Produces: `BaiduClient`, settings connection UI, accessible paginated folder picker.

- [ ] **Step 1: Write failing transport and UI tests**

Test bearer header attachment, stable error-code mapping, connected/disconnected/re-auth states, connection redirect, breadcrumb navigation, paginated “加载更多”, offline disabling, and folder selection callback.

```ts
expect(fetcher).toHaveBeenCalledWith('/api/baidu/connection', expect.objectContaining({
  headers: expect.objectContaining({ Authorization: 'Bearer session-token' })
}))
expect(screen.getByRole('button', { name: '选择胶卷文件夹' })).toBeEnabled()
```

- [ ] **Step 2: Run focused PWA tests and verify RED**

```powershell
pnpm.cmd test -- src/data/baidu-client.test.ts src/components/BaiduConnectionCard.test.tsx src/components/BaiduFolderPicker.test.tsx
```

Expected: FAIL because client and components are absent.

- [ ] **Step 3: Implement a typed Baidu client**

Create a client with an injected access-token getter:

```ts
export class BaiduClient {
  constructor(private readonly getToken: () => Promise<string | null>, private readonly baseUrl = '/api') {}
  connection(): Promise<CloudConnection | null>
  startOAuth(): Promise<{ authorizeUrl: string }>
  disconnect(): Promise<void>
  folders(parentId: string, cursor: string | null): Promise<FolderPage>
  createRollSource(roll: Roll, folder: RemoteFolder): Promise<SyncRun>
  planSync(rollId: string): Promise<SyncRun>
  applySync(rollId: string, syncRunId: string): Promise<void>
  retryPreview(photoId: string): Promise<void>
}
```

Throw `BaiduClientError` with connector error code and user-safe Chinese message. Do not retry OAuth, apply, or disconnect automatically.

- [ ] **Step 4: Implement connection and folder components**

Keep the editorial white/black/red visual grammar. Use native buttons and list semantics, visible loading/error states, keyboard-operable breadcrumbs, and a full-screen mobile picker. `SettingsView` receives connection state/callbacks rather than constructing the client itself.

- [ ] **Step 5: Wire the client in authenticated mode only**

In `ConnectedArchive`, create `BaiduClient` using `authClient.auth.getSession()`. In local mode omit it and show “连接百度网盘需要启用私人云端档案” rather than a broken button.

- [ ] **Step 6: Run PWA tests and commit**

```powershell
pnpm.cmd test -- src/data/baidu-client.test.ts src/components/BaiduConnectionCard.test.tsx src/components/BaiduFolderPicker.test.tsx src/App.test.tsx
pnpm.cmd lint
git add src
git commit -m "feat: browse Baidu folders in FRAME INDEX"
```

---

### Task 8: Remote roll creation, sync review, source status, and asset actions

**Files:**
- Modify: `src/components/ImportRollDialog.tsx`
- Create: `src/components/SyncReviewDialog.tsx`
- Test: `src/components/SyncReviewDialog.test.tsx`
- Modify: `src/components/ContactSheetView.tsx`
- Modify: `src/components/PhotoGrid.tsx`
- Modify: `src/App.tsx`
- Modify: `src/App.test.tsx`
- Modify: `src/styles/app.css`

**Interfaces:**
- Consumes: `BaiduClient`, source snapshot arrays, `SyncRun`.
- Produces: discriminated local/Baidu import input, plan-review-apply flow, source badges, open/retry actions.

- [ ] **Step 1: Write failing end-user behavior tests**

Add an App test that chooses “百度网盘文件夹”, selects `/胶片/上海雨夜`, submits metadata, sees exact diff counts, confirms, and receives one logical photo with JPEG/TIFF/ARW assets. Add tests that missing assets retain favorites/tags, and preview failure shows “重试预览”.

```ts
expect(screen.getByText('新增 1 · 更新 0 · 失联 0 · 冲突 0')).toBeInTheDocument()
expect(screen.getAllByText('001.jpg')).toHaveLength(1)
expect(screen.getByText('3 个源资产')).toBeInTheDocument()
```

- [ ] **Step 2: Run focused UI tests and verify RED**

```powershell
pnpm.cmd test -- src/App.test.tsx src/components/SyncReviewDialog.test.tsx
```

Expected: FAIL because Baidu import and sync review UI do not exist.

- [ ] **Step 3: Make import input a discriminated union**

```ts
export type RollImportInput = RollMetadata & (
  | { sourceType: 'local'; files: File[] }
  | { sourceType: 'baidu'; folder: RemoteFolder }
)
```

Preserve the current local JPEG path unchanged. In Baidu mode replace the file drop with selected folder summary and format counts; no browser file bytes are requested.

- [ ] **Step 4: Implement sync review and apply in App**

For Baidu import, create the roll ID and metadata, call `createRollSource`, keep the returned `SyncRun` in component state, and show `SyncReviewDialog`. Apply only after explicit confirmation, then reload cloud snapshot into Dexie. Canceling the dialog leaves no ready roll; connector cleanup handles the draft after seven days.

- [ ] **Step 5: Add contact-sheet source actions**

Show provider badge, folder path, last synced time, “在百度网盘打开”, and “手动同步”. `PhotoGrid` receives assets grouped by photo ID, displays asset count/status, opens only non-null web URLs with `rel="noreferrer"`, and shows red missing/unreadable status without altering favorite/tag controls.

- [ ] **Step 6: Run UI and regression tests and commit**

```powershell
pnpm.cmd test -- src/App.test.tsx src/components/SyncReviewDialog.test.tsx
pnpm.cmd test
pnpm.cmd lint
git add src
git commit -m "feat: create and sync remote film rolls"
```

---

### Task 9: Cloud snapshot, export, search, and offline invariants

**Files:**
- Modify: `src/data/cloud-sync.ts`
- Modify: `src/data/cloud-sync.test.ts`
- Modify: `src/domain/export.ts`
- Modify: `src/domain/export.test.ts`
- Modify: `src/domain/search.ts`
- Modify: `src/domain/search.test.ts`
- Modify: `src/components/SettingsView.tsx`
- Modify: `src/offline/queue.test.ts`

**Interfaces:**
- Consumes: new public Supabase tables and existing source-aware snapshot.
- Produces: source-aware remote hydration, safe metadata export, asset filename/path search, unchanged offline favorite/tag queue.

- [ ] **Step 1: Write failing snapshot/export/search tests**

Use complete Supabase row fixtures. Verify signed preview URLs still resolve, source rows hydrate only for the owner, JSON contains provider file IDs and paths but no token-like keys, CSV adds `来源` and `网盘位置`, and searches match alternate asset filenames.

```ts
expect(exported).toContain('raw/001.ARW')
expect(exported).not.toMatch(/access.?token|refresh.?token|client.?secret/i)
expect(searchPhotos(snapshot, { query: '001.ARW' })).toEqual([photo])
```

- [ ] **Step 2: Run focused tests and verify RED**

```powershell
pnpm.cmd test -- src/data/cloud-sync.test.ts src/domain/export.test.ts src/domain/search.test.ts src/offline/queue.test.ts
```

Expected: FAIL because cloud hydration and domain consumers ignore source rows.

- [ ] **Step 3: Hydrate source metadata with owner filtering**

Extend `SupabaseRemoteArchive.loadSnapshot()` to query `cloud_connections`, `roll_sources`, `photo_assets`, and non-expired `sync_runs`. Preserve current signed URL generation from `photos.preview_path`. Never query the private schema from the browser client.

- [ ] **Step 4: Update portable exports and search**

JSON exports the source arrays already present in the snapshot. CSV uses the primary active asset's web URL/path and provider label. Search adds every asset filename and relative path for the photo while preserving existing token and structured filters.

- [ ] **Step 5: Prove offline mutations are unchanged**

Run existing favorite/tag compaction tests and an App offline test with cached Baidu thumbnails. Remote connect, browse, sync, retry, and open buttons must be disabled when `navigator.onLine` is false; local favorite/tag operations continue to queue.

- [ ] **Step 6: Run domain tests and commit**

```powershell
pnpm.cmd test -- src/data/cloud-sync.test.ts src/domain/export.test.ts src/domain/search.test.ts src/offline/queue.test.ts
pnpm.cmd test
git add src
git commit -m "feat: sync and export Baidu source metadata"
```

---

### Task 10: Deployment, end-to-end proof, and external acceptance gate

**Files:**
- Create: `services/baidu-connector/Dockerfile`
- Modify: `infra/docker-compose.app.yml`
- Modify: `infra/Caddyfile`
- Create: `.env.example`
- Modify: `README.md`
- Modify: `package.json`
- Modify: `playwright.config.ts`
- Create: `tests/e2e/baidu-reference.spec.ts`
- Create: `tests/e2e/baidu-provider-gate.spec.ts`
- Modify: `infra/backup.sh`
- Modify: `infra/restore.sh`

**Interfaces:**
- Consumes: complete fake-provider vertical slice and connector production config.
- Produces: reproducible local/production deployment, browser proof, backup coverage, explicit real-provider gate.

- [ ] **Step 1: Write failing E2E tests for the complete fake-provider journey**

Test desktop Chrome/Edge and mobile Chrome: sign in to test Supabase, connect fake Baidu, choose a mixed-format folder, review/apply, favorite/tag, simulate remote add/rename/missing, manually sync, reload offline, disconnect, and reconnect without data loss. Assert no horizontal overflow at the folder picker and sync dialog viewports.

- [ ] **Step 2: Add connector container and same-origin routing**

Build connector on Node 22 Debian, install `libraw-bin`, run as a non-root user, and mount a size-bounded temp volume. The Dockerfile installation step is:

```dockerfile
RUN apt-get update \
  && apt-get install -y --no-install-recommends libraw-bin \
  && rm -rf /var/lib/apt/lists/*
```

Add connector to `docker-compose.app.yml` on the Supabase network. Route `/api/*` to connector before the SPA fallback:

```caddyfile
handle /api/* {
  reverse_proxy baidu-connector:8787
}

handle {
  try_files {path} /index.html
  file_server
}
```

Do not expose the connector port publicly.

- [ ] **Step 3: Add complete environment documentation and startup scripts**

`.env.example` lists every non-secret key and names every required secret without values. HTTP provider startup must fail closed when credentials, approved endpoint URLs, encryption key, database URL, service-role key, public URL, or callback URL is missing. Fake mode must start without Baidu credentials and must be rejected when `NODE_ENV=production`.

Install the local Supabase CLI before adding the scripts so database tests do not depend on a machine-global command:

```powershell
pnpm.cmd add -D supabase
```

Add root scripts so every gate has one stable command:

```json
{
  "dev:connector": "pnpm --filter @frame-index/baidu-connector dev",
  "test:all": "pnpm -r test",
  "typecheck": "tsc -b && pnpm --filter @frame-index/baidu-contracts typecheck && pnpm --filter @frame-index/baidu-connector typecheck",
  "build:all": "pnpm build && pnpm --filter @frame-index/baidu-connector build",
  "test:db": "supabase test db"
}
```

- [ ] **Step 4: Extend backup and restore coverage**

Back up new public tables and the private credential table through the existing PostgreSQL dump. Preserve the encryption key outside the backup artifact and document that a restore without the matching key requires reconnecting Baidu. Add restore checks for source counts, private-schema access denial, preview paths, and absence of originals in Storage.

- [ ] **Step 5: Run the full local release gate**

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd -r test
pnpm.cmd lint
pnpm.cmd -r typecheck
pnpm.cmd -r build
pnpm.cmd exec supabase test db
pnpm.cmd test:e2e
git diff --check
```

Expected: zero failed unit/integration/database/E2E tests; production bundles succeed; current 33 tests remain green.

- [ ] **Step 6: Run the real-provider gate only when external prerequisites exist**

Configure the Baidu-approved endpoints/scopes, client credentials, 32-byte encryption key, and registered HTTPS callback. Run `tests/e2e/baidu-provider-gate.spec.ts` with `RUN_REAL_BAIDU=1`; it must authorize the personal account, list a dedicated test folder, cache one JPEG and one TIFF/RAW preview, open the source in Baidu, and disconnect/reconnect without losing marks. If any prerequisite is absent, the test reports an explicit skipped external gate and the release notes say “百度真实账号联调未验收” rather than claiming completion.

- [ ] **Step 7: Commit deployment and verification**

```powershell
git add services/baidu-connector/Dockerfile infra .env.example README.md package.json pnpm-lock.yaml playwright.config.ts tests/e2e
git commit -m "feat: deploy and verify Baidu reference workflow"
```

---

## Execution Boundary

Tasks 1-10 Step 5 produce a complete, testable local product using the fake provider and no original uploads. Task 10 Step 6 is the only step permitted to claim real Baidu integration, and it remains blocked until Baidu approves the app and a registered HTTPS callback is available.
