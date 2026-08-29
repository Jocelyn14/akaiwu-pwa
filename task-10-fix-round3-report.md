# Task 10 fix report — round 3

Base: `50f0f21`

## Closed findings

1. `restore.sh` now completes checksum verification, a fresh `pg_restore --list`/dump-list comparison, strict six-line source-count syntax validation, connector-image inspection, archive extraction into a disposable Docker volume, production-verifier execution, exact Storage manifest comparison, and database-preview-count/file-count comparison before either `pg_restore --clean` or target-volume deletion. A trap removes the disposable volume and host preflight files. Mocked Git Bash executions prove bad checksums, a missing image, a corrupt tar, and a mismatched manifest all exit without invoking either destructive operation.
2. The Storage verifier reads only bounded magic bytes before Sharp metadata, rejects non-JPEG magic, missing dimensions, edges over 2048px and multi-page input, then forces a full raw-pixel decode with a bounded pixel limit before streaming SHA-256. A truncated JPEG fixture whose metadata succeeds is rejected by the full decode. Empty volumes now emit the deterministic empty manifest.
3. `backup.sh` creates `storage.tar.gz` first, extracts that exact artifact into a disposable volume, and derives `storage-files.manifest` only from the extracted snapshot. Database preview count must equal the manifest line count, so `0` with an empty manifest is valid while a positive count with an empty manifest fails. The manifest remains covered by `SHA256SUMS`. README now requires a maintenance/quiescence window and states that count equality cannot prove that same-count concurrent replacements did not occur.

Cache privacy, real-provider gate prerequisites, ACL checks, and existing restore postconditions were not relaxed.

## RED → GREEN evidence

- RED: connector regressions failed on truncated-JPEG acceptance, empty-volume rejection, missing restore preflight/trap, and live-volume-derived backup manifest; root release hardening also failed on destructive ordering.
- GREEN: workspace tests pass — contracts `3/3`, connector `184/184` (including four executed mocked restore-failure scenarios), root `127/127`.
- PASS: `sh -n infra/backup.sh` and `sh -n infra/restore.sh` with Git Bash.
- PASS: `pnpm.cmd lint`, `pnpm.cmd typecheck`, root production build, and connector build.
- PASS: `pnpm.cmd test:e2e` — local archive `6/6`, fake Baidu `3/3`, explicit real-provider gate `1` skipped before navigation because live prerequisites were absent.
- PASS: `git diff --check`.

## Explicitly unverified

No Docker installation or external service was used. Actual Docker/Compose volume lifecycle, Alpine extraction, connector production image/Sharp behavior, live PostgreSQL/Supabase restore and ACL checks, Caddy, and real Baidu OAuth/API acceptance remain unverified and are not claimed as release-approved live infrastructure.
