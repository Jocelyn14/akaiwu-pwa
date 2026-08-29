# Task 6 Fix Round 3 Report: abortable preview storage transfers

Date: 2026-08-26

Base: `6c270ce`

Commit message: `fix: abort preview storage transfers`

## Outcome

Closed final re-review findings I1 and M2 without changing canonical preview
paths, create-only publication, claim-exact completion, role priority, stable
preview error codes, or the 1 GiB / five-minute processing cap. No live Baidu,
PostgreSQL, Supabase Storage, or RAW service was called.

## Implementation

- Replaced the non-abortable Supabase Storage SDK calls with a minimal
  server-only REST adapter. Production injects `fetch`, `SUPABASE_URL`, and the
  service-role key; every upload, HEAD existence check, and exact-prefix removal
  passes its caller's `AbortSignal` into the underlying request.
- The adapter uses authenticated `/storage/v1/object` requests, create-only
  `x-upsert: false` uploads, deterministic object-path encoding, bounded response
  handling by cancelling unused bodies, and one redacted
  `SOURCE_UNAVAILABLE` error for network and non-success response details.
- Staging and canonical upload/existence requests continue to share the same
  end-to-end five-minute signal. Best-effort staging and previous-preview
  removals now receive independent five-second cleanup signals so `runNext()`,
  `PreviewPoller.stop()`, and the Fastify close hook cannot wait forever on
  production Storage cleanup.
- Cleanup remains winner-safe: a worker removes only its unique staging object
  and, after successful claim-exact completion, the owner-prefixed previous
  preview. It never removes the immutable canonical winner.
- `canPublish()` now joins the logical photo and requires
  `photo.deleted_at is null`, matching `markReady()` so a trashed photo cannot
  publish a canonical object.

## RED evidence

1. Storage transport regressions: 132 passed / 4 failed. Upload, exists, and
   remove tests blocked until Vitest timed out because the legacy adapter did
   not put the supplied signal on a real request; the redaction/path test also
   failed against the old SDK-shaped constructor.
2. Worker cleanup and deleted-photo fence regressions: 137 passed / 2 failed.
   Staging cleanup remained unbounded and the `canPublish()` SQL did not join
   `photos` or require `deleted_at is null`.
3. First connector typecheck after the REST implementation failed because Node's
   generic `Buffer<ArrayBufferLike>` was not assignable to DOM `BodyInit`; the
   request now sends a copied `Uint8Array<ArrayBuffer>`.

## GREEN verification

| Gate | Result |
| --- | --- |
| Focused Storage/worker/lifecycle regressions | PASS, 14 files / 140 tests |
| Full connector suite | PASS, 14 files / 140 tests |
| Connector typecheck | PASS |
| Connector production build | PASS, `dist/server.js` built |
| Baidu contracts tests | PASS, 1 file / 3 tests |
| Baidu contracts typecheck | PASS |
| Root tests | PASS, 9 files / 42 tests |
| Root lint | PASS |
| Root production build | PASS, including generated PWA service worker |
| `git diff --check` | PASS |

## External gates

No live PostgreSQL contention/migration, Supabase Storage, real Baidu preview or
source endpoint, or real `dcraw_emu` camera-RAW acceptance was available. These
release gates remain explicitly unverified.
