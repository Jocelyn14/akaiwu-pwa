# Task 7 Fix Report

Date: 2026-08-26
Baseline: `31858b7`

## Fixed

- Replaced the ambiguous `CloudConnection | null | undefined` presentation contract with explicit `loading`, `error`, `disconnected`, `connected`, and `needs_reauth` view states. Loading never exposes connect or reauthorization actions. A failed refresh keeps the last known connection visible and offers a non-destructive retry.
- Deduplicated every displayed folder page by folder ID after the complete first-page or append merge. First occurrence wins, preserving deterministic provider order across in-page duplicates and overlapping pages.
- Added keyboard focus containment to the folder dialog, Escape close, and focus restoration to the invoking “选择胶卷文件夹” button. Disconnect confirmation now focuses “确认断开”, cycles between its two native buttons, closes with Escape, and restores focus to the available connection action.
- Added complete runtime validation for `SyncRun`, all five `SyncDiff` arrays, every `AssetGroup`, and every nested remote asset field from the shared contract. Malformed success bodies consistently throw `BaiduClientError('INVALID_RESPONSE')` without unsafe `SyncRun` casting.
- Threaded `AbortSignal` through `BaiduClient.connection`, `BaiduClient.folders`, and the folder loader. Requests abort on folder navigation, offline transition, picker close/unmount, and app connection-effect cleanup. Abort remains silent while sequence-based stale-response suppression remains active.

## RED / GREEN evidence

- RED: focused tests reproduced enabled connect controls during unknown state, duplicate rows, missing focus containment/restoration, accepted malformed sync bodies, and absent cancellation.
- GREEN: focused Task 7 run passed 5 files and 41 tests.
- Full root suite passed 13 files and 72 tests.
- Connector suite passed 14 files and 143 tests.
- Shared contracts passed 1 file and 3 tests.

## Verification

- Root `tsc -b && vite build`: passed.
- Connector `tsc --noEmit` and `tsup src/server.ts --format esm --clean`: passed.
- Contracts `tsc --noEmit`: passed; the package has no separate build script.
- `eslint .`: passed.
- `git diff --check`: passed.

The first combined parallel full-suite run caused unrelated 5-second test timeouts under resource contention. Serial reruns of the complete root and connector suites passed with the counts above.
