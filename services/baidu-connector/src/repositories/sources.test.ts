import type { SyncDiff } from '@frame-index/baidu-contracts'
import { describe, expect, it } from 'vitest'
import type { QueryExecutor } from './connections.js'
import {
  PostgresSourceRepository,
  SourceConflictError,
  StaleSyncPlanError,
  type TransactionalQueryExecutor,
} from './sources.js'

const emptyDiff: SyncDiff = {
  added: [], updated: [], restored: [], missingAssetIds: [], conflicts: [],
}

const syncRunRow = {
  id: '40000000-0000-4000-8000-000000000001',
  user_id: '00000000-0000-4000-8000-000000000001',
  roll_id: '10000000-0000-4000-8000-000000000001',
  status: 'planned' as const,
  diff_json: emptyDiff,
  expires_at: '2026-08-27T02:00:00.000Z',
  created_at: '2026-08-26T02:00:00.000Z',
  completed_at: null,
}

class RecordingDatabase implements TransactionalQueryExecutor {
  statements: string[] = []

  constructor(private readonly respond: (text: string) => unknown[] = () => []) {}

  async query<Row>(text: string): Promise<{ rows: Row[] }> {
    this.statements.push(text)
    return { rows: this.respond(text) as Row[] }
  }

  async transaction<T>(work: (transaction: QueryExecutor) => Promise<T>): Promise<T> {
    return work(this)
  }
}

describe('PostgresSourceRepository', () => {
  it('marks a source planning and rejects saving after a newer planner supersedes its token', async () => {
    const database = new RecordingDatabase((text) => {
      if (text.includes('returning planning_token')) {
        return [{ planning_token: '50000000-0000-4000-8000-000000000001' }]
      }
      return []
    })
    const repository = new PostgresSourceRepository(database)

    await expect(repository.beginPlanning(syncRunRow.user_id, syncRunRow.roll_id))
      .resolves.toBe('50000000-0000-4000-8000-000000000001')
    await expect(repository.savePlan({
      userId: syncRunRow.user_id,
      rollId: syncRunRow.roll_id,
      planningToken: '50000000-0000-4000-8000-000000000001',
      diff: emptyDiff,
      createdAt: syncRunRow.created_at,
      expiresAt: syncRunRow.expires_at,
    })).rejects.toBeInstanceOf(StaleSyncPlanError)

    expect(database.statements[0]).toContain("set sync_status = 'planning'")
    expect(database.statements.at(-1)).toContain('planning_token = $3')
  })
  it('abandons only an owned empty draft without applied sync state', async () => {
    const database = new RecordingDatabase((text) =>
      text.includes('delete from public.rolls') ? [{ id: syncRunRow.roll_id }] : [],
    )
    const repository = new PostgresSourceRepository(database)

    await expect(repository.abandonDraft(syncRunRow.user_id, syncRunRow.roll_id)).resolves.toBe(true)

    const statement = database.statements.at(-1) ?? ''
    expect(statement).toContain("roll.import_status = 'draft'")
    expect(statement).toContain('roll.user_id = $1')
    expect(statement).toContain('roll.id = $2')
    expect(statement).toContain('not exists')
    expect(statement).toContain('public.photos')
    expect(statement).toContain("status in ('applying', 'completed')")
  })

  it('cleans a bounded batch of stale empty unapplied drafts', async () => {
    const database = new RecordingDatabase((text) =>
      text.includes('delete from public.rolls') ? [{ id: 'draft-1' }, { id: 'draft-2' }] : [],
    )
    const repository = new PostgresSourceRepository(database)

    await expect(repository.cleanupAbandonedDrafts('2026-08-20T02:00:00.000Z', 25))
      .resolves.toBe(2)

    const statement = database.statements.at(-1) ?? ''
    expect(statement).toContain("roll.import_status = 'draft'")
    expect(statement).toContain('roll.updated_at < $1')
    expect(statement).toContain('limit $2')
    expect(statement).toContain('for update of roll, source skip locked')
    expect(statement).toContain('public.photos')
    expect(statement).toContain("run.status in ('applying', 'completed')")
  })

  it('promotes a draft roll to ready in the same statement that completes its first run', async () => {
    const database = new RecordingDatabase((text) =>
      text.includes('update public.sync_runs') ? [{ ...syncRunRow, status: 'completed' }] : [],
    )
    const repository = new PostgresSourceRepository(database)

    await repository.transaction((transaction) =>
      transaction.completeRun(syncRunRow.id, syncRunRow.user_id, '2026-08-26T02:05:00.000Z'),
    )

    const statement = database.statements.at(-1) ?? ''
    expect(statement).toContain('update public.rolls')
    expect(statement).toContain("set import_status = 'ready'")
  })

  it('transfers a provider asset only when its prior owning roll is soft-deleted', async () => {
    const database = new RecordingDatabase(() => [{ id: 'asset-1' }])
    const repository = new PostgresSourceRepository(database)

    await repository.transaction((transaction) => transaction.upsertAsset({
      userId: syncRunRow.user_id,
      rollId: syncRunRow.roll_id,
      photoId: '30000000-0000-4000-8000-000000000001',
      file: {
        id: 'provider-1', name: '001.jpg', path: '/Film/001.jpg',
        mimeType: 'image/jpeg', sizeBytes: 1, modifiedAt: '2026-08-26T01:00:00.000Z',
        revision: 'v1', webUrl: null, role: 'preview',
      },
      updatedAt: '2026-08-26T02:00:00.000Z',
    }))

    const statement = database.statements.at(-1) ?? ''
    expect(statement).toContain('photo_id = excluded.photo_id')
    expect(statement).toContain('prior_roll.deleted_at is not null')
    expect(statement).toContain('owned_photo.roll_id = $2')
    expect(statement).toContain('preview_claim_id = case')
    expect(statement).toContain('preview_claim_expires_at = case')
  })

  it('marks the retained plan and source failed outside the apply transaction', async () => {
    const database = new RecordingDatabase()
    const repository = new PostgresSourceRepository(database)

    await repository.failRun(
      syncRunRow.id,
      syncRunRow.user_id,
      syncRunRow.roll_id,
    )

    const statement = database.statements.at(-1) ?? ''
    expect(statement).toContain("set status = 'failed'")
    expect(statement).toContain("set sync_status = 'error'")
    expect(statement).not.toContain('diff_json =')
  })

  it('translates a concurrent folder-link winner into a source conflict', async () => {
    const database = new RecordingDatabase()
    const repository = new PostgresSourceRepository(database)

    await expect(repository.createRemoteRoll({
      userId: syncRunRow.user_id,
      rollId: syncRunRow.roll_id,
      connectionId: '20000000-0000-4000-8000-000000000001',
      roll: {
        code: 'FI-001', title: 'Summer', filmStock: 'Portra 400', format: '35mm', iso: 400,
        shotFrom: null, shotTo: null, location: '', camera: '', lens: '', developmentDate: null,
        developmentProcess: '', scanDate: null, scanMethod: '', lab: '', sourceLocation: '',
        notes: '', importStatus: 'draft',
      },
      folder: { id: '42', name: 'Film', path: '/Film', webUrl: null },
      diff: emptyDiff,
      createdAt: syncRunRow.created_at,
      expiresAt: syncRunRow.expires_at,
    })).rejects.toBeInstanceOf(SourceConflictError)
  })
})
