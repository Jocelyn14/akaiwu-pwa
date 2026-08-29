# Task 8 fix round 2 report

## Result

Resolved both re-review findings from `task-8-review.md`.

- Sync review focus restoration now records a logical destination (`archive-import` or `manual-sync` plus roll ID), resolves the currently mounted control from refs, and focuses it in a layout effect after the dialog-closing state commit.
- Initial-create cancellation returns to the current `导入第一卷` action; successful first apply falls back to the current `新建胶卷` action; manual cancellation and apply return to the current roll's manual-sync action.
- Mutation flush calls remain serialized. A request generation records mutations queued during an in-flight pass and performs a trailing online drain inside the same shared promise. A rejected pass stops immediately, and a pass with no newer request does not retry.

## RED to GREEN evidence

Before the implementation change, the added acceptance coverage failed as expected:

- successful first apply left focus on `<body>` instead of the replacement archive/import action;
- the in-flight mutation test observed two flush calls instead of the required trailing third call;
- the existing initial-cancel focus case remained timing-sensitive when run with the full suite.

After the fix, the focused acceptance run passed 4/4, covering initial apply success, abandon failure and retry cancellation, manual cancel/apply, and a deferred in-flight flush with a second mutation.

## Verification

- Focused App acceptance: 4 passed, 16 skipped.
- Full root Vitest: 88 passed.
- Root ESLint: passed.
- Root TypeScript + Vite/PWA build: passed.
- Baidu contracts: 3 tests passed; typecheck passed.
- Baidu connector: 145 tests passed; typecheck and build passed.
- Playwright E2E: 6 passed across desktop Chrome, desktop Edge, and mobile Chrome.
- `git diff --check`: passed.
