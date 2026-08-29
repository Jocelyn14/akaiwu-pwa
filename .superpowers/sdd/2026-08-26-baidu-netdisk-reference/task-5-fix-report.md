# Task 5 review fix report

Base reviewed: `f066205`

## Finding dispositions

- **C1 — fixed.** `completeRun` now promotes the owned roll from `draft` to
  `ready` in the same PostgreSQL statement/metadata transaction that completes
  the run and updates source/connection timestamps. A failed or cancelled apply
  cannot expose a ready roll.
- **I1 — fixed.** The stable `RemoteFolder.id` remains the persisted uniqueness
  key, while snapshots use the selected/persisted `RemoteFolder.path` for Baidu's
  `dir` argument. Recursive traversal also follows child folder paths. Fake
  fixtures now exercise the same path contract as the HTTP adapter.
- **I2 — fixed.** Folder browsing and sync now share one
  `BaiduCredentialAccess` instance. It preserves the existing per-connection
  lock, 60-second refresh window, refresh-token rotation, encrypted persistence,
  compare-and-swap winner handling, and `needs_reauth` transition. A concurrent
  folder request and sync request refresh only once.
- **I3 — fixed.** Unexpected apply failures roll back the metadata transaction,
  then mark the owned planned run `failed` and its source `error` through a
  separate repository write. The immutable `diff_json` is untouched, and the
  global route error boundary returns only the stable 500 response rather than
  the database/provider error.
- **I4 — fixed.** A conflicting `(connection_id, provider_file_id)` may be
  reassigned only from a photo whose prior owning roll is soft-deleted, or may
  remain on a photo in the current roll. Active-roll references cannot be
  transferred. Reassignment resets preview generation when ownership changes.
  Restoring the prior soft-deleted roll later restores its logical photos and
  cached preview state as local-only records; its unique provider references
  have moved to the new active roll and its old source link is not recreated.
- **M1 — fixed.** Source, plan, and apply routes reject malformed UUIDs with a
  stable 400. Source creation also rejects blank required roll fields, invalid
  calendar dates, reversed shot ranges, blank folder identity, and non-absolute
  folder paths before touching PostgreSQL.
- **M2 — fixed.** Source insertion uses `ON CONFLICT (connection_id, folder_id)
  DO NOTHING RETURNING`; a concurrent winner is translated to
  `SourceConflictError`, preserving the documented 409
  `SOURCE_ALREADY_LINKED` contract while the losing transaction rolls back its
  draft roll.

## RED to GREEN evidence

RED before implementation:

- Focused connector run: 7 failures / 72 passes. Failures reproduced apply
  rollback leaving `planned`, ID-vs-path snapshots, expired-token rejection, and
  UUID/required/date validation divergence.
- Focused PostgreSQL repository run: 3 failures / 0 passes. Failures reproduced
  missing draft-to-ready promotion, absent deleted-roll asset transfer guard,
  and concurrent folder-link races surfacing as a generic error.

GREEN after implementation:

- Focused lifecycle suite: 5 files / 42 tests passed.
- Full connector suite: 8 files / 86 tests passed.
- Root regression suite (serialized workers): 9 files / 42 tests passed.
- Baidu contracts: 1 file / 3 tests passed; contracts typecheck passed.
- Connector typecheck and production build passed.
- Root production build and full ESLint passed.
- `git diff --check` passed.

No real Baidu request was made. Existing user isolation, plan expiry/locking,
single metadata transaction, photo ordering/flags/tags/collections, fake-provider
behavior, and public error contracts remain covered.
