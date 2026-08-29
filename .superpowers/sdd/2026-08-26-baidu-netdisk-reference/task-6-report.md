# Task 6 Report: Durable remote preview cache

Date: 2026-08-26
Base: `c727863`
Commit message: `feat: cache remote film previews`

## Outcome

Implemented and production-wired the one-at-a-time preview pipeline for provider thumbnails, ordinary raster images, TIFF, and RAW. The connector now polls pending `photo_assets`, stores only a private 512px JPEG preview, verifies the uploaded object before changing the photo row, and exposes an authenticated owner-scoped retry route.

No real Baidu request was made. No credentials, provider tokens, signed URLs, original image bytes, internal exception messages, or full temporary paths are logged or returned.

## RED evidence

### Preview pipeline and retry route

Command:

```powershell
pnpm.cmd --filter @frame-index/baidu-connector test -- preview-worker.test.ts temp-source.test.ts previews.test.ts
```

The first sandboxed attempt could not load the Vitest config because Windows denied esbuild directory traversal. Re-running the same command outside the sandbox reached the tests and produced the expected feature RED:

- `preview-worker.test.ts`: module `./preview-worker.js` absent.
- `temp-source.test.ts`: module `./temp-source.js` absent.
- `previews.test.ts`: all three requests hit Fastify's missing-route 404 instead of the requested 202/400/stable 404 behavior.
- Existing connector suites remained green: 86 pre-existing tests passed.

### Server-side safety-limit configuration

Command:

```powershell
pnpm.cmd --filter @frame-index/baidu-connector exec vitest run src/config.test.ts
```

Expected RED: both tests failed because `config.preview` was absent. This established defaults and the server-only downscale caps before configuration implementation.

## GREEN implementation

### Decoding and temporary-source boundary

- `RasterDecoder` uses Sharp auto-orientation, a 512x512 `inside` resize, `withoutEnlargement: true`, JPEG quality 82, and a bounded Sharp timeout.
- `TempSource` creates a unique task directory below the connector-owned temp root, streams source bytes while counting them, rejects above the default 1 GiB cap, cancels on timeout/abort, and recursively removes only that owned task directory in `finally`.
- `MAX_SOURCE_BYTES` defaults to `1073741824`; `PREVIEW_CONVERSION_TIMEOUT_MS` defaults to `300000`. Server environment values may lower, but not raise, either safety cap.
- `RawDecoder` invokes `RAW_DECODER_BIN` (default `dcraw_emu`) with `execFile`, an explicit `['-T', '-O', outputPath, sourcePath]` array, `shell: false`, a five-minute default timeout, and a generated output path beside the owned source. Its generated TIFF is removed in `finally`.
- Added deterministic `sample.jpg` and `sample.tif` fixtures.

### Persistent queue and replacement ordering

- `PostgresPreviewRepository.nextPending()` reads one active `pending` row from PostgreSQL and orders roles `preview`, `master`, then `raw`; queue state therefore survives connector restarts.
- `PreviewWorker.runNext()` coalesces concurrent calls so one connector process converts at most one item at a time.
- For each item, the worker tries the provider-authorized thumbnail first, then the source stream; RAW sources use the RAW adapter and other sources use Sharp.
- Storage keys are private and segment-escaped: `<user_id>/baidu/<provider_file_id>/<remote_revision>.jpg`. Tests cover path-traversal-shaped provider IDs/revisions.
- Replacement order is upload, exact object existence verification, atomic database path/status update, then old-object deletion. A failed verification removes only the uncommitted new object. Upload, verification, credential, download, conversion, or database-swap failures leave the previous `photos.preview_path` unchanged and store only a stable error code.
- A successful preview marks the photo's grouped assets ready so lower-priority TIFF/RAW assets do not later overwrite the preferred JPEG/provider preview.

### Retry and production wiring

- `POST /api/photos/:photoId/preview/retry` requires connector authentication, validates UUID input, and changes only failed assets belonging to the authenticated owner and an owned, non-deleted photo back to `pending`.
- Zero matching rows returns the same `PREVIEW_NOT_FOUND` response for missing and other-user photos.
- The server wires PostgreSQL queue access, credential refresh access, private Supabase Storage, TempSource, Sharp, RAW decoding, and a serialized poll loop. Shutdown stops polling before closing PostgreSQL.

## Verification evidence

Fresh final checks after the implementation and safety hardening:

| Gate | Result |
| --- | --- |
| `pnpm.cmd --filter @frame-index/baidu-connector test` | PASS, 12 files / 110 tests |
| `pnpm.cmd --filter @frame-index/baidu-connector typecheck` | PASS |
| `pnpm.cmd --filter @frame-index/baidu-connector build` | PASS, `dist/server.js` built |
| `pnpm.cmd --filter @frame-index/baidu-contracts test` | PASS, 3 tests |
| `pnpm.cmd --filter @frame-index/baidu-contracts typecheck` | PASS |
| `pnpm.cmd test` | PASS, 9 files / 42 root regression tests |
| `pnpm.cmd build` | PASS, TypeScript + Vite/PWA production build |
| `pnpm.cmd lint` | PASS |
| `git diff --check` | PASS; only configured LF/CRLF warnings, no whitespace error |

Test coverage includes provider-thumbnail priority, JPEG quality/bounds, TIFF conversion, RAW adapter selection and safe arguments, EXIF orientation, no enlargement, byte rejection, stream timeout, caller abort, cleanup on success/error/abort, upload verification order, old-preview preservation, stable redaction, one-at-a-time polling, role priority, private-path escaping, and owner-scoped retry SQL/HTTP behavior.

## Environment gaps and external gates

- Real Baidu preview/source methods remain externally blocked by Baidu app approval, approved scopes, credentials, and an HTTPS callback. This task did not call real Baidu.
- The actual `dcraw_emu` binary and representative camera RAW files were not available in this workspace. The adapter was verified with an injected executor and a real Sharp TIFF-to-JPEG continuation; production still needs container/runtime installation and a real RAW smoke test.
- No live PostgreSQL/Supabase Storage stack was used in this task. Repository SQL, Storage API boundaries, replacement ordering, and owner isolation are covered by deterministic unit/integration-style tests and compile against the installed clients; live object/transaction acceptance remains an environment gate.
