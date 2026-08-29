begin;

create extension if not exists pgtap with schema extensions;

select plan(23);

select ok(
  has_table_privilege('authenticated', 'public.rolls', 'select')
    and has_table_privilege('authenticated', 'public.rolls', 'insert')
    and has_table_privilege('authenticated', 'public.rolls', 'update')
    and has_table_privilege('authenticated', 'public.rolls', 'delete')
    and has_table_privilege('authenticated', 'public.photos', 'select')
    and has_table_privilege('authenticated', 'public.tags', 'select')
    and has_table_privilege('authenticated', 'public.photo_tags', 'select')
    and has_table_privilege('authenticated', 'public.collections', 'select')
    and has_table_privilege('authenticated', 'public.collection_photos', 'select'),
  'authenticated archive users can read and maintain their RLS-scoped archive rows'
);

select ok(
  has_table_privilege('authenticated', 'public.cloud_connections', 'select')
    and has_table_privilege('authenticated', 'public.roll_sources', 'select')
    and has_table_privilege('authenticated', 'public.photo_assets', 'select')
    and has_table_privilege('authenticated', 'public.sync_runs', 'select')
    and not has_table_privilege('authenticated', 'public.cloud_connections', 'insert')
    and not has_table_privilege('authenticated', 'public.roll_sources', 'update')
    and not has_table_privilege('authenticated', 'public.photo_assets', 'delete')
    and not has_table_privilege('authenticated', 'public.sync_runs', 'insert'),
  'authenticated archive users can inspect but not mutate connector-owned reference rows'
);

select ok(
  exists (
    select 1 from pg_roles
     where rolname = 'frame_index_connector'
       and rolcanlogin and not rolsuper and not rolcreatedb
       and not rolcreaterole and not rolbypassrls
  ) and has_database_privilege(
    'frame_index_connector', current_database(), 'connect'
  ),
  'connector database role cannot bypass row security or administer the cluster'
);

select ok(
  has_schema_privilege('frame_index_connector', 'private', 'usage')
    and has_table_privilege('frame_index_connector', 'private.cloud_credentials', 'select')
    and has_table_privilege('frame_index_connector', 'private.cloud_credentials', 'update'),
  'connector has explicit access to encrypted credentials'
);

select ok(
  has_column_privilege('frame_index_connector', 'public.photos', 'preview_path', 'update')
    and has_column_privilege('frame_index_connector', 'public.photos', 'updated_at', 'update')
    and not has_column_privilege('frame_index_connector', 'public.photos', 'favorite', 'update'),
  'connector can publish previews without updating user-authored photo fields'
);

select ok(
  not has_table_privilege('frame_index_connector', 'public.collections', 'select')
    and not has_table_privilege('frame_index_connector', 'auth.users', 'select')
    and not has_function_privilege(
      'frame_index_connector',
      'public.purge_expired_deleted_content()',
      'execute'
    ),
  'connector has no broad archive or auth access'
);

select has_column(
  'public',
  'roll_sources',
  'planning_token',
  'roll source records the current sync planning generation'
);

select ok(
  (select count(*) from pg_policies
    where roles @> array['frame_index_connector']::name[]
      and schemaname = 'public') = 7,
  'connector access is expressed by seven table-specific RLS policies'
);

select has_column(
  'public',
  'photo_assets',
  'preview_claim_id',
  'preview work has a durable database claim identifier'
);

select has_column(
  'public',
  'photo_assets',
  'preview_claim_expires_at',
  'preview work has a restart-safe lease expiry'
);

select hasnt_table_privilege(
  'authenticated',
  'private',
  'cloud_credentials',
  'select',
  'authenticated cannot select private cloud credentials'
);

select ok(
  not exists (
    select 1
    from pg_namespace namespace
    cross join lateral aclexplode(
      coalesce(namespace.nspacl, acldefault('n', namespace.nspowner))
    ) acl
    where namespace.nspname = 'private'
      and acl.grantee = 0
      and acl.privilege_type = 'USAGE'
  ),
  'PostgreSQL PUBLIC cannot use the private schema'
);

select ok(
  not exists (
    select 1
    from pg_class relation
    join pg_namespace namespace on namespace.oid = relation.relnamespace
    cross join lateral aclexplode(
      coalesce(relation.relacl, acldefault('r', relation.relowner))
    ) acl
    where namespace.nspname = 'private'
      and relation.relname = 'cloud_credentials'
      and acl.grantee = 0
      and acl.privilege_type = 'SELECT'
  ),
  'PostgreSQL PUBLIC cannot select private cloud credentials'
);

select hasnt_schema_privilege(
  'anon',
  'private',
  'usage',
  'anon cannot use the private schema'
);

select hasnt_table_privilege(
  'anon',
  'private',
  'cloud_credentials',
  'select',
  'anon cannot select private cloud credentials'
);

select has_function_privilege(
  'authenticated',
  'public.apply_photo_mutations(jsonb)',
  'execute',
  'authenticated can execute queued photo mutations'
);

select hasnt_function_privilege(
  'anon',
  'public.apply_photo_mutations(jsonb)',
  'execute',
  'anonymous callers cannot execute queued photo mutations'
);

insert into auth.users (
  instance_id,
  id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  created_at,
  updated_at,
  raw_app_meta_data,
  raw_user_meta_data
) values
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000001',
    'authenticated',
    'authenticated',
    'jo@example.test',
    '',
    now(),
    now(),
    now(),
    '{}',
    '{}'
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '00000000-0000-0000-0000-000000000002',
    'authenticated',
    'authenticated',
    'other@example.test',
    '',
    now(),
    now(),
    now(),
    '{}',
    '{}'
  );

insert into public.rolls (
  id,
  user_id,
  code,
  title,
  film_stock,
  format,
  import_status
) values
  (
    '10000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    'FI-JO',
    'Jo roll',
    'Kodak Portra 400',
    '35mm',
    'ready'
  ),
  (
    '10000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000002',
    'FI-OTHER',
    'Other owner roll',
    'Kodak Portra 400',
    '35mm',
    'ready'
  );

insert into public.photos (
  id,
  user_id,
  roll_id,
  frame_number,
  original_filename,
  preview_path,
  position
) values
  (
    '30000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    '10000000-0000-0000-0000-000000000001',
    '01',
    'jo-01.jpg',
    'jo/jo-01.jpg',
    1
  ),
  (
    '30000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000002',
    '10000000-0000-0000-0000-000000000002',
    '01',
    'other-01.jpg',
    'other/other-01.jpg',
    1
  );

insert into public.cloud_connections (
  id,
  user_id,
  provider,
  account_label,
  status
) values
  (
    '20000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    'baidu',
    'Jo account',
    'connected'
  ),
  (
    '20000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000002',
    'baidu',
    'Other owner account',
    'connected'
  );

select throws_ok(
  $statement$
    insert into public.roll_sources (
      roll_id, user_id, connection_id, provider, folder_id, folder_path
    ) values (
      '10000000-0000-0000-0000-000000000002',
      '00000000-0000-0000-0000-000000000001',
      '20000000-0000-0000-0000-000000000001',
      'baidu', 'foreign-roll', '/Foreign roll'
    )
  $statement$,
  '23503',
  'insert or update on table "roll_sources" violates foreign key constraint "roll_sources_roll_owner_fkey"',
  'server writes cannot attach another user roll to a source'
);

select throws_ok(
  $statement$
    insert into public.roll_sources (
      roll_id, user_id, connection_id, provider, folder_id, folder_path
    ) values (
      '10000000-0000-0000-0000-000000000001',
      '00000000-0000-0000-0000-000000000001',
      '20000000-0000-0000-0000-000000000002',
      'baidu', 'foreign-connection', '/Foreign connection'
    )
  $statement$,
  '23503',
  'insert or update on table "roll_sources" violates foreign key constraint "roll_sources_connection_owner_fkey"',
  'server writes cannot attach another user connection to a roll source'
);

select throws_ok(
  $statement$
    insert into public.photo_assets (
      user_id, photo_id, connection_id, provider_file_id, filename, relative_path,
      extension, mime_type, asset_role, size_bytes, remote_modified_at,
      remote_revision, source_status
    ) values (
      '00000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000002',
      '20000000-0000-0000-0000-000000000001',
      'foreign-photo', 'foreign.jpg', 'foreign.jpg', '.jpg', 'image/jpeg',
      'preview', 1, now(), 'revision-1', 'active'
    )
  $statement$,
  '23503',
  'insert or update on table "photo_assets" violates foreign key constraint "photo_assets_photo_owner_fkey"',
  'server writes cannot attach another user photo to an asset'
);

select throws_ok(
  $statement$
    insert into public.photo_assets (
      user_id, photo_id, connection_id, provider_file_id, filename, relative_path,
      extension, mime_type, asset_role, size_bytes, remote_modified_at,
      remote_revision, source_status
    ) values (
      '00000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000001',
      '20000000-0000-0000-0000-000000000002',
      'foreign-connection', 'foreign.jpg', 'foreign.jpg', '.jpg', 'image/jpeg',
      'preview', 1, now(), 'revision-1', 'active'
    )
  $statement$,
  '23503',
  'insert or update on table "photo_assets" violates foreign key constraint "photo_assets_connection_owner_fkey"',
  'server writes cannot attach another user connection to an asset'
);

select throws_ok(
  $statement$
    insert into public.sync_runs (
      user_id, roll_id, status, diff_json, expires_at
    ) values (
      '00000000-0000-0000-0000-000000000001',
      '10000000-0000-0000-0000-000000000002',
      'planned', '{}', now() + interval '24 hours'
    )
  $statement$,
  '23503',
  'insert or update on table "sync_runs" violates foreign key constraint "sync_runs_roll_owner_fkey"',
  'server writes cannot attach another user roll to a sync run'
);

set local role authenticated;
select set_config(
  'request.jwt.claim.sub',
  '00000000-0000-0000-0000-000000000001',
  true
);

select throws_ok(
  $statement$
    insert into public.roll_sources (
      roll_id,
      user_id,
      connection_id,
      provider,
      folder_id,
      folder_path
    ) values (
      '10000000-0000-0000-0000-000000000002',
      '00000000-0000-0000-0000-000000000002',
      '20000000-0000-0000-0000-000000000002',
      'baidu',
      'other-folder',
      '/Other owner folder'
    )
  $statement$,
  '42501',
  'new row violates row-level security policy for table "roll_sources"',
  'authenticated cannot insert another user roll source'
);

reset role;

select * from finish();

rollback;
