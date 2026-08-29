# Task 10 fix report — round 4

Base: `4bc7d03`

## Closed findings

1. `backup.sh` and `restore.sh` now call `docker volume create` without a caller-supplied name, validate the returned anonymous-volume ID as exactly 64 lowercase hexadecimal characters, reject a returned ID matching the configured Storage target, and assign cleanup ownership only after validation. Creation failure, malformed output, and target collision therefore leave the cleanup variable empty; cleanup can remove only the exact Docker-generated volume accepted by this invocation. The stale predictable-volume fixture is never reused or removed.
2. Both scripts now reserve `EXIT` for an idempotent cleanup handler that snapshots and clears owned paths before removal and preserves the incoming exit status. Separate `HUP`, `INT`, and `TERM` handlers exit with 129, 130, and 143. Mocked Git Bash/sh executions inject `TERM` and `INT` during restore preflight and prove nonzero conventional status, no `continued`, no `pg_restore --clean`, no target deletion, and exactly one removal of the created anonymous volume.

All earlier checksum, dump-list, manifest, image, tar, count, ACL, Storage-verifier, cache-privacy, and real-provider prerequisite gates remain unchanged.

## RED → GREEN evidence

- RED: the focused connector suite failed eight assertions covering shared signal traps, predictable names, stale-target deletion, returned-target collision, create failure, and `TERM`/`INT` continuation.
- GREEN: focused Storage-verifier/restore suite `22/22`; full sequential workspace suites: contracts `3/3`, root `127/127`, connector `190/190`.
- PASS: Git Bash `sh -n infra/backup.sh` and `sh -n infra/restore.sh`.
- PASS: `pnpm.cmd lint`, `pnpm.cmd typecheck`, root production build, and connector build.
- PASS: local archive E2E `6/6`; fake Baidu rerun `3/3`; explicit real-provider gate `1` skipped before navigation because live prerequisites were absent.
- PASS: `git diff --check`.

The first parallel `test:all` run hit an unrelated existing 5-second verifier timeout under workspace contention; the full sequential rerun passed. The first fake-Baidu E2E run had one desktop-edge cache-request timing failure; the complete fake-Baidu gate rerun passed on all three projects.

## Explicitly unverified

No Docker installation or external service was used. Actual Docker anonymous-volume allocation and cleanup, Alpine extraction, production connector image/Sharp behavior, live PostgreSQL/Supabase restore and ACL checks, Caddy, and real Baidu OAuth/API acceptance remain unverified and are not claimed as release-approved live infrastructure.
