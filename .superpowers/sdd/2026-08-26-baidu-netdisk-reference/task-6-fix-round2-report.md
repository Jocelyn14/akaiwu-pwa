# Task 6 Fix Round 2 Report: end-to-end fenced preview leases

Date: 2026-08-26

Base: `838e4e8`

Commit message: `fix: fence preview leases end to end`

## Outcome

Closed re-review findings C1, I1, I2, I3, and M2. Preview processing now has one
300-second end-to-end deadline beneath a 360-second database lease, one atomic
logical-photo claim, claim-exact sibling completion, create-only canonical
publication, startup stopping guards, and a 480-second minimum scavenging age.
No external provider, PostgreSQL, Supabase Storage, or RAW service was called.

## Implementation

- `PreviewWorker` creates one deadline after acquiring a claim. The same abort
  signal reaches credential refresh, provider thumbnail/source acquisition,
  bounded stream cancellation, Sharp, `execFile`, and Storage boundary calls.
  Local Sharp/RAW five-minute budgets were removed, and production `TempSource`
  does not start a second timer when the shared signal is supplied.
- The claim statement still chooses the highest-priority pending asset, then
  atomically applies the same UUID/lease to every currently pending, active,
  unclaimed/expired sibling for that logical photo. Success marks ready only
  rows still carrying that exact live claim. Failure marks only the selected
  revision failed and releases unchanged claimed siblings so the next priority
  candidate can run; abort releases the whole exact claim.
- Canonical publication rechecks the exact live claim after staging verification.
  Both staging and canonical uploads are create-only (`upsert: false`), so an
  expired or losing claim cannot overwrite or delete a winner. A pre-existing
  immutable revision object is reused only after exact existence verification;
  loser cleanup remains limited to its unique staging path.
- Server startup records `stopping` synchronously on SIGTERM/SIGINT and checks it
  after scavenging and after `listen()` before starting the poller. Cleanup is
  promise-idempotent and tests cover signals in both startup awaits.
- Scavenging is clamped to at least 480 seconds (the 360-second lease plus a
  120-second margin), stays inside direct `preview-*` children of the owned root,
  and skips directories active in the current process even under a synthetic old
  timestamp.
- The former 10 ms thumbnail timeout test was replaced with an injected deadline
  scheduler. Tests invoke expiration synchronously and assert the shared signal,
  lease release, and absence of source/upload work without wall-clock sleeps.

## RED evidence

1. Initial focused run: 120 passed / 8 failed across 128 connector tests. The
   expected failures covered shared deadline propagation, canonical claim fence,
   photo-wide claim SQL, startup signals during scavenge/listen, scavenging safety
   constants, and active-directory protection.
2. RAW shared-deadline regression: 127 passed / 1 failed; the executor still had
   an independent `timeout: 300000` option.
3. Provider refresh propagation regression: 128 passed / 1 failed; aborting the
   shared signal did not abort the underlying refresh request signal.
4. Credential abort regression: 129 passed / 1 failed; an aborted refresh
   resolved `null` and incorrectly followed the reauthorization failure branch.
5. Scavenging-floor regression: 131 passed / 1 failed; a caller-supplied 1 ms
   threshold could still delete a recently leased directory.

## GREEN verification

| Gate | Result |
| --- | --- |
| Focused connector regressions | PASS, 13 files / 129 tests |
| Full connector suite | PASS, 13 files / 132 tests |
| Connector typecheck | PASS |
| Connector production build | PASS, `dist/server.js` built |
| Baidu contracts tests | PASS, 1 file / 3 tests |
| Baidu contracts typecheck | PASS |
| Root tests | PASS, 9 files / 42 tests |
| Root lint | PASS |
| Root production build | PASS, including generated PWA service worker |
| `git diff --check 838e4e8` | PASS |

## External gates

No live PostgreSQL concurrency/migration, Supabase Storage, real Baidu preview or
source endpoint, or real `dcraw_emu` camera-RAW acceptance was available. SQL,
provider, Storage, lifecycle, and decoder boundaries are covered deterministically,
but those live release gates remain explicitly unverified.
