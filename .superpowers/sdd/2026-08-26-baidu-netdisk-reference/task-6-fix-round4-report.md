# Task 6 Fix Round 4 Report: preserve preview object key identity

Date: 2026-08-26

Base: `90f67b5`

Commit message: `fix: preserve preview object key identity`

## Outcome

Closed final re-review findings I1 and M1 without changing service-role secrecy,
create-only publication, claim-exact completion, abort propagation, cleanup bounds,
or stable preview error semantics. No live Baidu, PostgreSQL, Supabase Storage, or RAW
service was called.

## Implementation

- REST upload and HEAD URLs now match the installed Storage SDK's
  `path.split('/').map(encodeURIComponent).join('/')` convention. Literal `%`
  characters remain part of the database object key and become `%25` on the wire;
  already-separated `/` delimiters remain the only preserved separators.
- Added a cross-boundary regression using the production `previewPath()`, REST adapter,
  and installed Supabase SDK. Its literal fixture covers `%`, a Baidu colon fallback
  revision, encoded slash input, dot segments, and Unicode, and verifies that upload,
  HEAD, signing JSON, and removal JSON all address the same persisted key.
- Staging cleanup responsibility is recorded immediately before the create-only upload
  starts. A committed upload whose response is lost or aborted is therefore removed
  best-effort under the existing independent cleanup deadline; canonical and previous
  winner safety remains unchanged.

## RED evidence

Focused Storage and worker tests initially produced exactly two expected failures:
31 passed / 2 failed. The Storage URL emitted decoded `%xx` sequences instead of the
SDK-compatible literal URL, and the response-loss worker case recorded no staging
removal.

## GREEN verification

| Gate | Result |
| --- | --- |
| Focused Storage/worker regressions | PASS, 2 files / 33 tests |
| Full connector suite | PASS, 14 files / 141 tests |
| Connector typecheck | PASS |
| Connector production build | PASS, `dist/server.js` built |
| Baidu contracts tests | PASS, 1 file / 3 tests |
| Baidu contracts typecheck | PASS |
| Root tests | PASS, 9 files / 42 tests |
| Root TypeScript build | PASS |
| Root lint | PASS |
| Root production build | PASS, including generated PWA service worker |
| `git diff --check` | PASS |

## External gates

Live PostgreSQL contention/migration, Supabase Storage gateway key round-trip, real
Baidu preview/source endpoints, and real `dcraw_emu` camera-RAW acceptance remain
unverified external release gates.
