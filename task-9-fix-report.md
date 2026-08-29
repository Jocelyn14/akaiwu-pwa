# Task 9 Fix Report

Date: 2026-08-27
Baseline: `c4dbaa2`

## Review findings resolved

- Hydration now constructs owned roll, photo, tag, collection, connection, and valid roll-source sets before mapping. Spoofed relation rows are discarded unless every referenced parent belongs to the owner, photo assets must follow the photo roll's valid source connection, and sync runs require that valid source chain.
- Only traversal-free preview paths under the exact `<ownerId>/` private prefix are signed. Query and signing failures continue to reject the load. Sync-run expiry is checked again with an injected completion-time clock after reads and signing.
- Portable JSON is now built from explicit field whitelists for every archive and nested sync-diff DTO. `Photo.previewUrl`, signed preview variants, and all unknown extension keys are omitted while provider IDs, paths, URLs, states, revisions, and other defined metadata remain.
- CSV primary-asset ordering now has exact connection-ID and asset-ID final keys. Whitespace-only web URLs fall back to the relative path; collection ordering and CSV quoting remain covered.
- New tags are saved and assigned in one local Dexie transaction. A compatible `tag.upsert` queue discriminant is compacted ahead of dependent photo-tag mutations, remains available through stale hydration, and is sent idempotently by an owner-scoped RPC migration. Online failures retain both the local tag and queued mutations.
- Existing favorite/tag overlays, in-flight mutation trailing drain, remote controls, source search, and offline cached-thumbnail behavior remain covered by the full suite.

## RED to GREEN evidence

- Initial focused RED: 9 expected failures exposed graph-spoofed rows/private-path signing, stale completion-time expiry, non-total CSV selection, missing durable tag definition/overlay/App handling, and missing RPC support.
- Additional ordering RED proved that a later compacted tag definition could sort behind its dependent assignment; compaction now emits tag definitions first without reordering existing non-definition mutations.
- Focused and full GREEN: root Vitest passed 15 files and 103 tests.

## Verification

- Root Vitest: 15 files, 103/103 passed.
- Root TypeScript + Vite/PWA build: passed.
- Root ESLint: passed.
- Baidu connector Vitest: 14 files, 145/145 passed; typecheck and build passed.
- Baidu contracts Vitest: 1 file, 3/3 passed; typecheck passed.
- Playwright E2E: desktop Chrome, desktop Edge, and mobile Chrome, 6/6 passed.
- Final `git diff --check`: run immediately before commit.

## Boundaries

- No private credential table is queried by the browser, no credential or provider write is exposed to the client, and no external Baidu call was added.
- The only public queue shape change is the necessary additive `tag.upsert` discriminant; existing mutation shapes and RPC name remain compatible.
