# Task 10 re-review round 2 fixes

Date: 2026-08-27
Base: `489bd3c`
Result: all locally testable findings are fixed; live infrastructure and real-provider acceptance remain blocked and are not claimed complete.

## Changes

- Backup now runs the production connector image's Node/Sharp verifier read-only against the actual Storage volume before tar creation. The deterministic manifest contains every regular file's relative path, byte size and SHA-256; empty volumes, symlinks/path escape, non-regular/empty/non-JPEG/undecodable files, known PNG/TIFF/RAW/GIF/WebP magic, files over 64 MiB and previews over 2048px are rejected. Restore preflights the tar, reruns the verifier after extraction and exact-compares the byte manifest before retaining the existing database count, ACL, reference and path checks.
- Workbox now matches only the configured Supabase origin and exact signed/authenticated `previews` route. Network requests retain their signatures, while Cache Storage keys strip query and authorization data, keep the owner/object path, expire within seven days, and are bounded to 500 entries. Explicit sign-out, Auth `SIGNED_OUT` and owner changes purge the cache.
- The real gate now asserts the visible account label, folder name/full path and fixture filenames. Unobservable account ID, folder ID and scope prerequisites/claims were removed. The gate remains a single headed project and default execution makes no real call.
- The earlier report's trailing whitespace was removed. README documents the cache rules, byte-level restore proof, connector image requirement and the honest limit that a semantically original JPEG already at or below 2048px cannot be distinguished from a derived preview from bytes alone.

## RED to GREEN

- RED: verifier/static/cache focused suites failed 12 checks before implementation. GREEN: connector verifier 9/9 and root cache/release-hardening 10/10.
- `pnpm.cmd install --frozen-lockfile`: PASS, already up to date with pnpm 11.19.0.
- `pnpm.cmd -r test`: PASS, contracts 3/3 and connector 177/177.
- `pnpm.cmd test`: PASS, root 127/127.
- `pnpm.cmd lint`, `pnpm.cmd typecheck`, `pnpm.cmd build:all`: PASS.
- `pnpm.cmd test:e2e`: PASS, local archive 6/6 and fake Baidu desktop/Edge/mobile 3/3; real Baidu 1 explicit skip before navigation.
- `git diff --check baa8d17 --` and `git diff --check 489bd3c --`: PASS; only line-ending conversion warnings were printed.

## Blocked and unverified

- `pnpm.cmd exec supabase test db` reached the local CLI but the absent stack returned `ECONNREFUSED 127.0.0.1:54322`. Live migration, pgTAP, ACL, repository and Storage checks remain blocked.
- `docker`, `bash`, `sh` and `caddy` are absent. No software was installed, so container builds, POSIX execution, destructive isolated restore rehearsal, Caddy validation, real Storage-volume inspection and LibRaw runtime remain unverified.
- `RUN_REAL_BAIDU` was not enabled and no external prerequisites were provided. 百度真实账号联调未验收; no real OAuth, Baidu API or real-provider call was made.
- The byte verifier rejects full-resolution/oversized and non-JPEG image bytes, but it cannot semantically distinguish a deliberately misplaced JPEG original whose dimensions already satisfy the 2048px preview contract.
