# Task 6 Fix Report: Race-safe preview processing

Date: 2026-08-26
Base: `4e20b3d`
Commit message: `fix: make preview processing race safe`

## Outcome

Resolved Task 6 review findings C1, I1, and I2 without changing the public retry route, private canonical preview paths, stable error codes, one-at-a-time per-process behavior, or the 1 GiB / five-minute conversion safety caps. No real Baidu, PostgreSQL, Supabase Storage, or RAW decoder service was called.

## Dispositions

### C1 — durable claim, exact completion, and safe loser cleanup

- Added a PostgreSQL-backed UUID claim and expiry lease. Claim acquisition is one atomic statement guarded by a transaction-scoped advisory lock, an active-global-lease check, and `FOR UPDATE ... SKIP LOCKED`; the six-minute lease covers the five-minute conversion cap and recovers automatically after process loss.
- Completion now locks and rechecks the exact claimed asset before swapping the photo path: asset, owner, photo, connection, remote revision, active source state, claim ID, unexpired lease, and non-deleted photo must all still match.
- Sync revision/ownership changes and missing-source application clear stale claims. Retry and shutdown release also clear only their matching claim.
- Each worker uploads and verifies a claim-owned staging object before writing the canonical revision path. Failure or a stale loser removes only its unique staging object; it never deletes the canonical object that a committed photo may reference.
- Added two-worker stale-claim and revision-change tests plus repository lease/completion predicate coverage.

### I1 — thumbnail candidate fallback

- Thumbnail acquisition, bounded streaming, timeout, oversize, and decode failures now fall through to the source candidate.
- `BAIDU_REAUTH_REQUIRED` and caller shutdown aborts are not hidden by fallback.
- Added acquisition, corrupt, oversized, and timed-out thumbnail fallback tests.

### I2 — lifecycle abort and stale temp cleanup

- Added a server-owned preview poller abort controller and propagated its signal through the worker, `TempSource`, Sharp, and the RAW `execFile` adapter.
- Polling starts only after `listen()` succeeds. Close, `SIGTERM`, `SIGINT`, and listen failure stop polling, abort/await active work, remove signal handlers, and close the database once.
- Startup scavenging removes only stale direct child directories named `preview-*` beneath the connector-owned temp root; fresh task directories and unrelated entries are preserved.
- Added lifecycle tests for shutdown during a blocked download, failed listen cleanup, signal cleanup, decoder abort lease release, and bounded stale-directory scavenging.

## RED evidence

1. `pnpm.cmd --filter @frame-index/baidu-connector test -- preview-worker.test.ts`
   - Expected RED: 110 passed / 7 failed across 117 tests.
   - Failures covered corrupt/oversized/timed-out thumbnail fallback, two-worker canonical deletion, stale revision cleanup, missing atomic claim SQL, and incomplete completion predicates.
2. `pnpm.cmd --filter @frame-index/baidu-connector test -- server-lifecycle.test.ts temp-source.test.ts preview-worker.test.ts`
   - Expected RED: lifecycle module absent; 110 passed / 9 failed across 119 collected tests.
   - Added failures covered stale task scavenging and server-to-worker abort propagation.
3. `pnpm.cmd --filter @frame-index/baidu-connector test -- sources.test.ts`
   - Expected RED included missing sync claim reset; 116 passed / 3 failed across 119 collected tests, with the still-absent lifecycle suite.
4. Final completion-lock test RED: 122 passed / 1 failed across 123 tests because `markReady()` had not yet locked the exact asset row.

## GREEN and verification

| Gate | Result |
| --- | --- |
| Focused race/fallback/lifecycle tests | PASS, 13 files / 123 tests |
| Full connector tests | PASS, 13 files / 123 tests |
| Connector typecheck | PASS |
| Connector build | PASS |
| Baidu contracts tests | PASS, 3 tests |
| Baidu contracts typecheck | PASS |
| Root tests | PASS, 9 files / 42 tests |
| Root production build | PASS, including PWA service worker generation |
| Root lint | PASS |
| `git diff --check` | PASS; only configured LF/CRLF notices |

The PostgreSQL pgtap file now asserts the two lease columns, but no local/live Supabase database runner was available, so the SQL migration was not executed against a real database in this task. Real Baidu, live PostgreSQL/Supabase Storage, and real `dcraw_emu` acceptance remain external gates and are not claimed.
