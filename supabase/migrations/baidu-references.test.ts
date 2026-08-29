import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const migration = readFileSync(
  join(process.cwd(), 'supabase', 'migrations', '202608260002_baidu_references.sql'),
  'utf8'
)
const mutationMigrations = readdirSync(join(process.cwd(), 'supabase', 'migrations'))
  .filter((name) => name.endsWith('.sql'))
  .map((name) => readFileSync(join(process.cwd(), 'supabase', 'migrations', name), 'utf8'))
  .join('\n')

const releaseHardening = readFileSync(
  join(process.cwd(), 'supabase', 'migrations', '202608270002_release_hardening.sql'),
  'utf8'
)

const authenticatedArchiveGrants = readFileSync(
  join(process.cwd(), 'supabase', 'migrations', '202608280001_authenticated_archive_grants.sql'),
  'utf8'
)

describe('Baidu reference migration', () => {
  it('binds every source reference to the same owner', () => {
    expect(migration).toContain('constraint roll_sources_roll_owner_fkey')
    expect(migration).toContain('constraint roll_sources_connection_owner_fkey')
    expect(migration).toContain('constraint photo_assets_photo_owner_fkey')
    expect(migration).toContain('constraint photo_assets_connection_owner_fkey')
    expect(migration).toContain('constraint sync_runs_roll_owner_fkey')
    expect(migration).toContain(
      'foreign key (roll_id, user_id) references public.rolls(id, user_id) on delete cascade'
    )
    expect(migration).toContain(
      'foreign key (connection_id, user_id) references public.cloud_connections(id, user_id) on delete cascade'
    )
    expect(migration).toContain(
      'foreign key (photo_id, user_id) references public.photos(id, user_id) on delete cascade'
    )
  })

  it('applies queued tag definitions idempotently before photo tag assignments', () => {
    expect(mutationMigrations).toContain("mutation->>'type' = 'tag.upsert'")
    expect(mutationMigrations).toContain('insert into public.tags')
    expect(mutationMigrations).toContain('on conflict (id) do update')
  })

  it('applies caption and notes mutations only to the authenticated owner photo', () => {
    expect(mutationMigrations).toContain("mutation->>'type' = 'photo.details.set'")
    expect(mutationMigrations).toContain("caption = mutation->>'caption'")
    expect(mutationMigrations).toContain("notes = mutation->>'notes'")
    expect(mutationMigrations).toContain('and user_id = auth.uid()')
  })

  it('allows only authenticated callers to execute the mutation RPC', () => {
    expect(mutationMigrations).toContain(
      'revoke execute on function public.apply_photo_mutations(jsonb) from public, anon;'
    )
    expect(mutationMigrations).toContain(
      'grant execute on function public.apply_photo_mutations(jsonb) to authenticated;'
    )
    expect(mutationMigrations).not.toContain(
      'grant execute on function public.apply_photo_mutations(jsonb) to service_role;'
    )
  })

  it('revokes private credential access from the PostgreSQL PUBLIC role', () => {
    expect(releaseHardening).toContain('revoke all on schema private from public;')
    expect(releaseHardening).toContain(
      'revoke all on table private.cloud_credentials from public;'
    )
  })

  it('provisions a non-bypass connector role with only explicit archive grants', () => {
    expect(mutationMigrations).toContain('create role frame_index_connector')
    expect(mutationMigrations).toContain('nosuperuser nocreatedb nocreaterole noinherit nobypassrls')
    expect(mutationMigrations).toContain(
      'grant select, insert, update, delete on table private.cloud_credentials to frame_index_connector;'
    )
    expect(mutationMigrations).toContain(
      'grant select, insert, update on table public.sync_runs to frame_index_connector;'
    )
    expect(mutationMigrations).toContain(
      'grant update (preview_path, updated_at) on table public.photos to frame_index_connector;'
    )
    expect(mutationMigrations).not.toContain('grant frame_index_connector to service_role')
  })

  it('grants authenticated users only the table operations used by the archive client', () => {
    expect(authenticatedArchiveGrants).toMatch(
      /grant select, insert, update, delete\s+on table public\.rolls, public\.photos, public\.tags, public\.photo_tags, public\.collections, public\.collection_photos\s+to authenticated;/
    )
    expect(authenticatedArchiveGrants).toMatch(
      /grant select\s+on table public\.cloud_connections, public\.roll_sources, public\.photo_assets, public\.sync_runs\s+to authenticated;/
    )
    expect(authenticatedArchiveGrants).not.toMatch(
      /grant\s+(?:insert|update|delete).*public\.(?:cloud_connections|roll_sources|photo_assets|sync_runs)/i
    )
    expect(authenticatedArchiveGrants).not.toContain('to anon')
  })
})
