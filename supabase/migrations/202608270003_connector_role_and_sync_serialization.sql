do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'frame_index_connector') then
    create role frame_index_connector login password null nosuperuser nocreatedb nocreaterole noinherit nobypassrls;
  end if;
end
$$;

do $$
begin
  execute format(
    'grant connect on database %I to frame_index_connector',
    current_database()
  );
end
$$;

grant usage on schema public, private to frame_index_connector;
grant select, insert, update on table public.cloud_connections to frame_index_connector;
grant select, insert, update, delete on table public.rolls to frame_index_connector;
grant select, insert on table public.photos to frame_index_connector;
grant update (preview_path, updated_at) on table public.photos to frame_index_connector;
grant select on table public.photo_tags to frame_index_connector;
grant select, insert, update, delete on table public.roll_sources to frame_index_connector;
grant select, insert, update on table public.photo_assets to frame_index_connector;
grant select, insert, update on table public.sync_runs to frame_index_connector;
grant select, insert, update, delete on table private.cloud_credentials to frame_index_connector;

revoke execute on function public.cascade_roll_deleted_at() from public;
revoke execute on function public.search_photos(text, jsonb, date, uuid, integer) from public;
revoke execute on function public.apply_photo_mutations(jsonb) from public;
revoke execute on function public.save_collection_order(uuid, uuid[]) from public;
revoke execute on function public.purge_expired_deleted_content() from public;
revoke execute on function public.cleanup_abandoned_drafts() from public;

create policy connector_cloud_connections_access on public.cloud_connections
for all to frame_index_connector using (true) with check (true);

create policy connector_rolls_access on public.rolls
for all to frame_index_connector using (true) with check (true);

create policy connector_photos_access on public.photos
for all to frame_index_connector using (true) with check (true);

create policy connector_photo_tags_select on public.photo_tags
for select to frame_index_connector using (true);

create policy connector_roll_sources_access on public.roll_sources
for all to frame_index_connector using (true) with check (true);

create policy connector_photo_assets_access on public.photo_assets
for all to frame_index_connector using (true) with check (true);

create policy connector_sync_runs_access on public.sync_runs
for all to frame_index_connector using (true) with check (true);

alter table public.roll_sources
add column planning_token uuid;
