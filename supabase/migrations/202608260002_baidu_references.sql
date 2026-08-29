create schema if not exists private;
revoke all on schema private from anon, authenticated;

create table public.cloud_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider = 'baidu'),
  account_label text not null default '',
  status text not null check (status in ('connected', 'needs_reauth', 'disconnected')),
  granted_scopes text[] not null default '{}',
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider),
  unique (id, user_id)
);

create table private.cloud_credentials (
  connection_id uuid primary key references public.cloud_connections(id) on delete cascade,
  encrypted_access_token text not null,
  encrypted_refresh_token text not null,
  token_expires_at timestamptz not null,
  key_version integer not null,
  updated_at timestamptz not null default now()
);

revoke all on private.cloud_credentials from anon, authenticated;

alter table public.rolls
add constraint rolls_id_user_id_key unique (id, user_id);

alter table public.photos
add constraint photos_id_user_id_key unique (id, user_id);

create table public.roll_sources (
  roll_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  connection_id uuid not null,
  provider text not null check (provider = 'baidu'),
  folder_id text not null,
  folder_path text not null,
  folder_web_url text,
  recursive boolean not null default true check (recursive),
  sync_status text not null default 'idle' check (sync_status in ('idle','planning','applying','error')),
  last_synced_at timestamptz,
  constraint roll_sources_roll_owner_fkey
    foreign key (roll_id, user_id) references public.rolls(id, user_id) on delete cascade,
  constraint roll_sources_connection_owner_fkey
    foreign key (connection_id, user_id) references public.cloud_connections(id, user_id) on delete cascade,
  unique (connection_id, folder_id)
);

create table public.photo_assets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  photo_id uuid not null,
  connection_id uuid not null,
  provider_file_id text not null,
  filename text not null,
  relative_path text not null,
  extension text not null,
  mime_type text not null,
  asset_role text not null check (asset_role in ('preview','master','raw')),
  size_bytes bigint not null check (size_bytes >= 0),
  remote_modified_at timestamptz not null,
  remote_revision text not null,
  web_url text,
  source_status text not null check (source_status in ('active','missing','unreadable')),
  preview_status text not null default 'pending' check (preview_status in ('pending','ready','failed')),
  preview_error text not null default '',
  missing_since timestamptz,
  constraint photo_assets_photo_owner_fkey
    foreign key (photo_id, user_id) references public.photos(id, user_id) on delete cascade,
  constraint photo_assets_connection_owner_fkey
    foreign key (connection_id, user_id) references public.cloud_connections(id, user_id) on delete cascade,
  unique (connection_id, provider_file_id)
);

create table public.sync_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  roll_id uuid not null,
  status text not null check (status in ('planned','applying','completed','failed','expired')),
  diff_json jsonb not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint sync_runs_roll_owner_fkey
    foreign key (roll_id, user_id) references public.rolls(id, user_id) on delete cascade
);

create index roll_sources_owner_connection_idx on public.roll_sources (user_id, connection_id);
create index photo_assets_owner_photo_idx on public.photo_assets (user_id, photo_id);
create index photo_assets_owner_preview_idx on public.photo_assets (user_id, preview_status);
create index sync_runs_owner_roll_created_idx on public.sync_runs (user_id, roll_id, created_at desc);

alter table public.cloud_connections enable row level security;
alter table public.roll_sources enable row level security;
alter table public.photo_assets enable row level security;
alter table public.sync_runs enable row level security;

create policy cloud_connections_owner_select on public.cloud_connections
for select using (user_id = auth.uid());

create policy roll_sources_owner_select on public.roll_sources
for select using (user_id = auth.uid());

create policy photo_assets_owner_select on public.photo_assets
for select using (user_id = auth.uid());

create policy sync_runs_owner_select on public.sync_runs
for select using (user_id = auth.uid());
