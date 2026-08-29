# Task 10 review fixes

Date: 2026-08-27
Base: `baa8d17`
Result: locally fixable findings resolved; live infrastructure and real-provider acceptance remain blocked and are not claimed complete.

## Dispositions

1. **Local fake startup — fixed locally.** `.env.example` now inventories direct `SUPABASE_URL`, the same-origin PWA base, and a separate loopback-only Vite proxy target. The connector development command reads the root `.env`; Vite exposes `/api` only in development, rejects non-loopback/credentialed/path/query/fragment targets, and adds no CORS or production proxy. README contains the exact Supabase status, key-generation, and two-terminal commands. Full live startup remains blocked because Docker/Supabase is unavailable on this host.
2. **Offline fake E2E — fixed and honestly bounded.** The fake signed preview URL was corrected, Workbox now caches only Storage image-object requests, and all three browser projects open the roll with network blocked, verify a non-empty cached preview plus favorite/tag persistence, and verify source/sync controls are disabled. README explicitly labels PostgreSQL repositories, signed Storage content, and the worker as in-memory/static-ready substitutes; this is not a live Supabase vertical slice.
3. **Real-provider acceptance gate — replaced.** A dedicated `real-baidu` Playwright project prevents three-project duplication. The gate requires `RUN_REAL_BAIDU=1`, explicit approved-app/scopes/manual-OAuth/storage flags, HTTPS app and callback URLs, dedicated account/folder identifiers, fixture filenames, scopes, application login, Baidu secrets, and encryption key. When enabled it is headed, waits up to ten minutes for the actual OAuth return, selects the folder, creates/reviews/applies a roll, proves loaded JPEG and TIFF/RAW previews, opens a Baidu source, runs manual sync, disconnects/re-authorizes, and checks favorite/tag preservation. Default execution produced one explicit skip and no real Baidu request.
4. **Credential format migration — fixed.** New writes use canonical `v2.<keyVersion>.<iv>.<tag>.<ciphertext>` envelopes with `v2.<keyVersion>` as AES-GCM AAD. The reader accepts strict legacy four-part no-AAD envelopes, accepts canonical v2, and rejects new-envelope downgrade, format/key-version tamper, ciphertext tamper, malformed Base64URL, and unavailable keys.
5. **PostgreSQL PUBLIC assertions — fixed statically.** Restore and pgTAP inspect ACLs through `aclexplode(...).grantee = 0` for the PUBLIC pseudo-role; `anon` has separate schema/table checks. No pseudo-role is passed to `has_*_privilege`.
6. **Backup/restore proof — fixed statically.** Backup writes and hashes a pre-backup manifest for four source tables, private credentials, and preview objects. Restore writes post-restore counts and requires byte-exact equality. Storage checks require every preview object to be referenced by a photo, match one of the local/Baidu cache path forms, use the owner prefix, and have positive JPEG metadata, catching JPEG/PNG and other originals rather than only a TIFF/RAW extension list. The encryption key is not written to any artifact; only a recovery notice names it.
7. **Build context/reproducibility/docs — fixed.** `.dockerignore` excludes `.env*` (including `.env.example`, which neither Dockerfile copies), root `packageManager` pins `pnpm@11.19.0`, and README distinguishes local and Baidu preview paths.

## RED → GREEN evidence

- RED: new release-hardening suite failed 7/7; GREEN: 7/7 plus loopback proxy validation 8/8.
- RED: credential suite failed new-format marker and legacy compatibility; GREEN: 34/34.
- RED: enhanced fake E2E failed in all three browsers because preview responses were 404 and uncached; after fixing the signed URL and scoped runtime cache, serialized desktop passed 1/1 and the full fake matrix passed 3/3.
- `pnpm.cmd install --frozen-lockfile` — PASS with pinned pnpm 11.19.0.
- `pnpm.cmd -r test` — PASS: contracts 3/3; connector 168/168.
- `pnpm.cmd test` — PASS: root/unit/static 124/124.
- `pnpm.cmd typecheck` — PASS.
- `pnpm.cmd lint` — PASS.
- `pnpm.cmd build:all` — PASS: PWA production/PWA service worker and connector bundle.
- `pnpm.cmd test:e2e` — PASS: existing archive 6/6; fake Baidu desktop Chrome/Edge/mobile Chrome 3/3; real Baidu 1 explicit skip.
- `git diff --check` — PASS (only Git line-ending conversion warnings).

## Explicit blockers and unverified gates

- `pnpm.cmd exec supabase test db` reached project-local Supabase CLI 2.115.0 and failed with `ECONNREFUSED 127.0.0.1:54322`; live migration, RLS, ACL and pgTAP execution is blocked.
- `docker`, `caddy`, `bash`, and `sh` are not installed. Docker/Compose builds and runtime, Caddy validation, POSIX shell parsing/rehearsal, destructive isolated restore rehearsal, real Storage object inspection, and real LibRaw conversion remain unverified and were not approved for installation.
- `RUN_REAL_BAIDU` was not enabled and app/scope/HTTPS/dedicated-fixture prerequisites were not supplied. 百度真实账号联调未验收; no real OAuth, Baidu API, or real provider acceptance was performed.
- The full documented fake startup against PostgreSQL/Storage/worker was not executed because the local Supabase stack is absent. Passing fake E2E uses the explicitly documented in-memory substitutes and does not establish a complete live test-Supabase vertical slice.
