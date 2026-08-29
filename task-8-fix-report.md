# Task 8 Fix Report: Secure remote sync review lifecycle

Date: 2026-08-27
Baseline: `82d99b9`

## Fixed

- Added authenticated `DELETE /api/rolls/:rollId/source` and `BaiduClient.abandonRollSource()`. The repository delete is owner-scoped and only removes an empty draft without applying/completed sync state; ready rolls, photos, personal marks, and preview cache remain untouched. A missing or no-longer-abandonable source returns the same idempotent `204` route result.
- Initial-review cancellation now waits for the connector, retains the modal with a recoverable retry message on failure, and removes the guarded local draft only after server success. Offline, reauthorization, loading, and unavailable states disable this remote cancellation.
- Serialized mutation flushing with post-failure snapshot overlay prevents a manual sync apply from reverting queued favorite/tag intent. Snapshot replacement reads and reapplies the compacted queue in the same IndexedDB transaction without deleting that queue.
- `SyncReviewDialog` now enters focus, traps Tab/Shift+Tab, handles Escape when cancellation is safe, prevents focus from escaping to the background, and restores focus to the import or manual-sync trigger.
- Remote apply is disabled when unavailable. Plan expiry is driven by `expiresAt`, stale apply is rejected before the request, and an expired server response refreshes the stored review plan for a new explicit confirmation.

## RED evidence

- Focused root tests failed on the missing client abandon method, stale snapshot rollback, absent guarded local abandon, missing modal focus/expiry/availability behavior, missing async cancel lifecycle, missing focus restoration, racing flush failure, and unhandled server plan expiry.
- Connector route/repository tests failed before the DELETE route and guarded repository method existed.

## GREEN and verification

```text
Focused Task 8 root: 55 passed
Root suite: 15 files, 87 passed
Shared contracts: 3 passed; tsc --noEmit passed
Connector: 14 files, 145 passed; tsc --noEmit passed; build passed
Root: tsc -b + Vite/PWA build passed; ESLint passed
Browser E2E: Chrome, Edge, mobile Chrome; 6 passed
git diff --check: passed
```

## Visual QA

- Inspected the real sync review component in installed Chrome at `1440×1000` and `390×844`.
- Desktop dialog measured `760px` wide and remained centered; mobile filled `390×844`; both had initial focus on the close control and no horizontal overflow (`scrollWidth === clientWidth`).
- Counts, format rail, asset detail, missing warning, footer actions, backdrop hierarchy, and mobile full-height layout remained legible. Temporary QA entry files were removed.

## Boundary

- The existing seven-day cleanup remains a defense-in-depth fallback; correctness no longer depends on invoking it.
- No Task 9 schema/API expansion, provider write, credential, secret, external service call, or real Baidu acceptance was added. Live Baidu acceptance remains externally blocked by approved credentials/scopes and HTTPS callback configuration.
