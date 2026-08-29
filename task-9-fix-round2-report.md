# Task 9 Fix Round 2 Report

Date: 2026-08-27
Baseline: `53bc8dc`

## Fixes

- Added an owner-scoped, read-consistent Dexie queue batch that returns dependency-ordered compacted mutations together with every raw mutation ID captured from the same read transaction. The existing `getQueuedMutations()` compacted-view contract is unchanged.
- Successful flushes send only compacted winners and acknowledge all captured raw IDs. Mutations appended after capture retain distinct IDs for the existing generation-based trailing drain; failed RPCs acknowledge nothing.
- Queue deletion now verifies ownership before removing captured IDs.
- The final mutation RPC migration explicitly revokes `EXECUTE` on `public.apply_photo_mutations(jsonb)` from `PUBLIC` and `anon`, then grants it only to `authenticated`. Repository search found no server/service-role caller.
- Added static migration checks and pgTAP privilege assertions for authenticated and anonymous roles.

## RED to GREEN

- RED: six initial failures reproduced the missing batch API, stale favorite resurrection after a successful compacted flush, incomplete failure/concurrency coverage, and missing RPC privilege revocation.
- RED: a focused owner-isolation regression proved that one archive instance could delete another owner's queued row by ID.
- GREEN: focused queue/migration suite passed 3 files and 30 tests; full root suite passed 15 files and 108 tests.

## Verification

- Root Vitest: 15 files, 108/108 passed.
- Root ESLint: passed.
- Root TypeScript + Vite/PWA build: passed.
- Baidu connector: 14 files, 145/145 tests passed; typecheck and build passed.
- Baidu contracts: 1 file, 3/3 tests passed; typecheck passed.
- Playwright E2E: desktop Chrome, desktop Edge, and mobile Chrome, 6/6 passed.
- `git diff --check`: passed before commit.

## Boundary

- No live Supabase database/CLI was available, so pgTAP was added but not executed locally; the migration-chain privilege contract is covered by the root static assertion.
