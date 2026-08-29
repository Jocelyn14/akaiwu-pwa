# Task 10 deployment and verification report

Date: 2026-08-27 (Asia/Shanghai)

## Outcome

The reproducible fake-provider reference workflow, deployment configuration, release-security hardening, and backup/restore coverage are implemented. Local code, static migration, build, and browser gates pass. Live container/database/storage/RAW verification and real Baidu acceptance are not claimed because this host lacks the required runtime and external prerequisites.

## Implemented

- Added a Node 22 Debian multi-stage connector image with `libraw-bin`, `USER node`, internal port 8787, and no persisted original-file directory.
- Added the connector to the external Supabase network with no public connector port and a bounded `noexec,nosuid,nodev` tmpfs.
- Routed same-origin `/api/*` to the connector before the Caddy SPA fallback.
- Added the complete environment inventory and fail-closed HTTP configuration. Fake provider mode is rejected in production and fake consent is registered only when explicitly enabled.
- Installed Supabase CLI 2.115.0 as a project dev dependency and added stable root start/test/type/build/database/E2E scripts.
- Extended PostgreSQL/Storage backup and destructive rehearsal restore scripts with public/private source coverage, external encryption-key recovery instructions, table counts, private access denial, preview object/owner checks, and no-original checks.
- Added a real connector plus deterministic fake-provider Playwright stack covering authentication, OAuth connection, folder selection, mixed JPEG/RAW import, review/apply, favorite/tag, remote add/rename/missing, manual sync, offline reload, disconnect/reconnect, and horizontal-overflow assertions on desktop Chrome, desktop Edge, and mobile Chrome.
- Added a real-provider gate that performs no real request unless `RUN_REAL_BAIDU=1`, every named prerequisite is present, and the callback is HTTPS.
- Added release hardening for PostgreSQL `PUBLIC` revocation, authenticated credential envelope metadata/canonical encodings, Auth outage versus invalid-token responses, fake-consent production gating, strict folder query validation, URL normalization, and OAuth state purging. Existing graceful shutdown and typed fake-file unsupported behavior remain covered.
- Fixed the UI/connector date contract found by E2E: blank optional import dates are normalized to `null` at the connector boundary.

## RED to GREEN evidence

- Security/config/folder/OAuth/Auth focused additions initially produced 16 expected failures; connector suite then passed.
- `supabase/migrations/baidu-references.test.ts` initially failed because release hardening migration did not exist; it passes with the new migration.
- `sync.test.ts` initially failed `expected 400 to be 201` for blank optional UI dates; the focused file now passes 12/12.
- First browser attempt stopped at the OAuth callback boundary, then exposed the real blank-date 400. After the callback harness and product boundary fix, the complete fake Baidu workflow passes all target browsers.
- Initial final lint/type gates exposed a Playwright fixture naming lint false-positive, one unused type, and misplaced fake-consent dependency; all were fixed without weakening checks.

## Passed gates

- `pnpm.cmd install --frozen-lockfile --store-dir C:\Users\BAODI-JIAOYAN\AppData\Local\pnpm\store\v11`: passed; lockfile and supply-chain policy accepted.
- `pnpm.cmd -r test`: passed; contracts 3/3 and connector 165/165 across 16 total files.
- `pnpm.cmd test`: passed; root application and static migration tests 109/109 across 15 files.
- `pnpm.cmd lint`: passed.
- `pnpm.cmd -r typecheck`: passed for both workspace packages.
- `pnpm.cmd typecheck`: passed root project references plus contracts and connector.
- `pnpm.cmd -r build`: passed connector ESM production bundle.
- `pnpm.cmd build`: passed root TypeScript and Vite/PWA production bundle.
- `pnpm.cmd test:e2e`: passed original local archive tests 6/6; passed fake Baidu reference workflow 3/3; real Baidu gate reported 3 explicit skips.
- `git diff --check`: passed.
- Static infrastructure assertions passed for Node 22 Debian, `libraw-bin`, non-root execution, bounded temp storage, external Supabase network, no published connector port, `/api` ordering, public/private backup coverage, external-key notice, restored counts/access/preview checks, and no-original checks.
- `pnpm.cmd exec supabase --version`: passed and reported project-local CLI 2.115.0.

## Blocked or unverified gates

- `pnpm.cmd exec supabase test db`: blocked. The local CLI ran but PostgreSQL at `127.0.0.1:54322` refused the connection and advised starting Docker. Docker is not installed/available on this host.
- Live PostgreSQL migration/pgTAP, repository ownership, two-session preview claim/fencing, and restore access checks remain unverified against a real database. Static migration/unit coverage passes, but this is not a substitute for the live database gate.
- `docker compose config`, application/connector image builds, container non-root inspection, tmpfs enforcement, and the Node 22 Debian `libraw-bin` runtime are blocked because Docker is unavailable.
- Caddy native config validation is blocked because the Caddy binary is unavailable; route-order static checks pass.
- Backup/restore shell parsing and live rehearsal are blocked because `sh`/`bash` and Docker are unavailable. The scripts were reviewed and their required static invariants pass; restore remains destructive and must run only in an isolated target.
- Supabase Storage gateway, signed-preview access, real JPEG/TIFF/RAW conversion, cleanup/no-original runtime checks, and cross-instance preview claims are unverified because the live stack and container decoder are unavailable.
- 百度真实账号联调未验收. `RUN_REAL_BAIDU`, Baidu approval, registered HTTPS callback, dedicated account/folder, and required credentials are absent. No real Baidu endpoint was called.

## Deliberately unclosed architecture

- Credential refresh locking remains process-local, so production is documented and configured as a single connector replica. Shared locking is required before horizontal scale.
- No attempt was made to emulate Docker, PostgreSQL, Storage, Caddy, LibRaw, or a real Baidu account with weaker substitutes. These gates must be rerun on a release host with the actual prerequisites.
