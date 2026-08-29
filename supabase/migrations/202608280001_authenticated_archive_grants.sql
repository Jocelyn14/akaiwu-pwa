grant select, insert, update, delete
on table public.rolls, public.photos, public.tags, public.photo_tags, public.collections, public.collection_photos
to authenticated;

grant select
on table public.cloud_connections, public.roll_sources, public.photo_assets, public.sync_runs
to authenticated;
