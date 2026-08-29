create extension if not exists pgcrypto;

create type public.roll_import_status as enum ('draft', 'ready');

create table public.rolls (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  code text not null,
  title text not null,
  film_stock text not null,
  format text not null check (format in ('35mm', '120', 'large-format', 'other')),
  iso integer check (iso is null or iso > 0),
  shot_from date,
  shot_to date,
  location text not null default '',
  camera text not null default '',
  lens text not null default '',
  development_date date,
  development_process text not null default '',
  scan_date date,
  scan_method text not null default '',
  lab text not null default '',
  source_location text not null default '',
  notes text not null default '',
  import_status public.roll_import_status not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (user_id, code),
  check (shot_to is null or shot_from is null or shot_to >= shot_from)
);

create table public.photos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  roll_id uuid not null references public.rolls(id) on delete cascade,
  frame_number text not null,
  original_filename text not null,
  preview_path text not null,
  favorite boolean not null default false,
  caption text not null default '',
  notes text not null default '',
  position integer not null check (position > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (roll_id, position),
  unique (roll_id, original_filename)
);

create table public.tags (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  color text not null default '#e33c2f',
  created_at timestamptz not null default now(),
  unique (user_id, name)
);

create table public.photo_tags (
  user_id uuid not null references auth.users(id) on delete cascade,
  photo_id uuid not null references public.photos(id) on delete cascade,
  tag_id uuid not null references public.tags(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (photo_id, tag_id)
);

create table public.collections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.collection_photos (
  user_id uuid not null references auth.users(id) on delete cascade,
  collection_id uuid not null references public.collections(id) on delete cascade,
  photo_id uuid not null references public.photos(id) on delete cascade,
  position integer not null check (position > 0),
  created_at timestamptz not null default now(),
  primary key (collection_id, photo_id),
  unique (collection_id, position)
);

create index rolls_owner_ready_date_idx on public.rolls (user_id, import_status, shot_from desc, id);
create index rolls_owner_deleted_idx on public.rolls (user_id, deleted_at) where deleted_at is not null;
create index photos_owner_roll_position_idx on public.photos (user_id, roll_id, position);
create index photos_owner_favorite_idx on public.photos (user_id, favorite) where favorite;
create index photos_owner_deleted_idx on public.photos (user_id, deleted_at) where deleted_at is not null;
create index photo_tags_owner_tag_idx on public.photo_tags (user_id, tag_id, photo_id);
create index collection_photos_owner_order_idx on public.collection_photos (user_id, collection_id, position);

alter table public.rolls enable row level security;
alter table public.photos enable row level security;
alter table public.tags enable row level security;
alter table public.photo_tags enable row level security;
alter table public.collections enable row level security;
alter table public.collection_photos enable row level security;

create policy rolls_owner_all on public.rolls for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy photos_owner_all on public.photos for all using (user_id = auth.uid()) with check (
  user_id = auth.uid() and exists (select 1 from public.rolls r where r.id = roll_id and r.user_id = auth.uid())
);
create policy tags_owner_all on public.tags for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy photo_tags_owner_all on public.photo_tags for all using (user_id = auth.uid()) with check (
  user_id = auth.uid()
  and exists (select 1 from public.photos p where p.id = photo_id and p.user_id = auth.uid())
  and exists (select 1 from public.tags t where t.id = tag_id and t.user_id = auth.uid())
);
create policy collections_owner_all on public.collections for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy collection_photos_owner_all on public.collection_photos for all using (user_id = auth.uid()) with check (
  user_id = auth.uid()
  and exists (select 1 from public.collections c where c.id = collection_id and c.user_id = auth.uid())
  and exists (select 1 from public.photos p where p.id = photo_id and p.user_id = auth.uid())
);

create or replace function public.cascade_roll_deleted_at()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if new.deleted_at is distinct from old.deleted_at then
    update public.photos
    set deleted_at = new.deleted_at, updated_at = now()
    where roll_id = new.id and user_id = new.user_id;
  end if;
  return new;
end;
$$;

create trigger rolls_deleted_at_cascade
after update of deleted_at on public.rolls
for each row execute function public.cascade_roll_deleted_at();

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('previews', 'previews', false, 8388608, array['image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy preview_owner_select on storage.objects for select using (
  bucket_id = 'previews' and (storage.foldername(name))[1] = auth.uid()::text
);
create policy preview_owner_insert on storage.objects for insert with check (
  bucket_id = 'previews' and (storage.foldername(name))[1] = auth.uid()::text
);
create policy preview_owner_update on storage.objects for update using (
  bucket_id = 'previews' and (storage.foldername(name))[1] = auth.uid()::text
) with check (
  bucket_id = 'previews' and (storage.foldername(name))[1] = auth.uid()::text
);
create policy preview_owner_delete on storage.objects for delete using (
  bucket_id = 'previews' and (storage.foldername(name))[1] = auth.uid()::text
);

create or replace function public.search_photos(
  p_query text default '',
  p_filters jsonb default '{}'::jsonb,
  p_cursor_date date default null,
  p_cursor_id uuid default null,
  p_limit integer default 50
)
returns table (
  photo_id uuid,
  roll_id uuid,
  frame_number text,
  original_filename text,
  preview_path text,
  favorite boolean,
  caption text,
  "position" integer,
  roll_code text,
  roll_title text,
  film_stock text,
  shot_from date,
  tag_names text[],
  next_cursor jsonb
)
language sql
stable
security invoker
set search_path = public
as $$
  with candidates as (
    select
      p.id as photo_id,
      p.roll_id,
      p.frame_number,
      p.original_filename,
      p.preview_path,
      p.favorite,
      p.caption,
      p.position,
      r.code as roll_code,
      r.title as roll_title,
      r.film_stock,
      r.shot_from,
      coalesce(array_agg(distinct t.name) filter (where t.id is not null), '{}'::text[]) as tag_names,
      lower(concat_ws(' ', p.frame_number, p.original_filename, p.caption, p.notes, r.code, r.title,
        r.film_stock, r.location, r.camera, r.lens, r.development_process, r.scan_method, r.lab, r.notes,
        string_agg(t.name, ' '))) as searchable
    from public.photos p
    join public.rolls r on r.id = p.roll_id and r.user_id = auth.uid()
    left join public.photo_tags pt on pt.photo_id = p.id and pt.user_id = auth.uid()
    left join public.tags t on t.id = pt.tag_id and t.user_id = auth.uid()
    where p.user_id = auth.uid()
      and p.deleted_at is null
      and r.deleted_at is null
      and r.import_status = 'ready'
      and (not (p_filters ? 'favorite') or p.favorite = (p_filters->>'favorite')::boolean)
      and (not (p_filters ? 'filmStocks') or r.film_stock = any (array(select jsonb_array_elements_text(p_filters->'filmStocks'))))
      and (not (p_filters ? 'formats') or r.format = any (array(select jsonb_array_elements_text(p_filters->'formats'))))
      and (not (p_filters ? 'shotFrom') or r.shot_from >= (p_filters->>'shotFrom')::date)
      and (not (p_filters ? 'shotTo') or r.shot_from <= (p_filters->>'shotTo')::date)
      and (not (p_filters ? 'location') or r.location ilike '%' || (p_filters->>'location') || '%')
      and (not (p_filters ? 'camera') or r.camera ilike '%' || (p_filters->>'camera') || '%')
      and (not (p_filters ? 'lens') or r.lens ilike '%' || (p_filters->>'lens') || '%')
      and (not (p_filters ? 'developmentProcesses') or r.development_process = any (array(select jsonb_array_elements_text(p_filters->'developmentProcesses'))))
      and (not (p_filters ? 'scanMethods') or r.scan_method = any (array(select jsonb_array_elements_text(p_filters->'scanMethods'))))
      and (not (p_filters ? 'collectionId') or exists (
        select 1 from public.collection_photos cp
        where cp.collection_id = (p_filters->>'collectionId')::uuid and cp.photo_id = p.id and cp.user_id = auth.uid()
      ))
      and (not (p_filters ? 'tagIds') or not exists (
        select 1 from jsonb_array_elements_text(p_filters->'tagIds') requested(tag_id)
        where not exists (
          select 1 from public.photo_tags required_tag
          where required_tag.photo_id = p.id and required_tag.tag_id = requested.tag_id::uuid and required_tag.user_id = auth.uid()
        )
      ))
      and (p_cursor_date is null or (coalesce(r.shot_from, date '0001-01-01'), p.id) < (p_cursor_date, p_cursor_id))
    group by p.id, r.id
  ), matched as (
    select * from candidates c
    where not exists (
      select 1 from regexp_split_to_table(lower(trim(coalesce(p_query, ''))), '\s+') token
      where token <> '' and c.searchable not like '%' || token || '%'
    )
    order by coalesce(c.shot_from, date '0001-01-01') desc, c.photo_id desc
    limit greatest(1, least(p_limit, 100))
  )
  select
    m.photo_id, m.roll_id, m.frame_number, m.original_filename, m.preview_path, m.favorite,
    m.caption, m.position, m.roll_code, m.roll_title, m.film_stock, m.shot_from, m.tag_names,
    jsonb_build_object('date', m.shot_from, 'id', m.photo_id) as next_cursor
  from matched m;
$$;

create or replace function public.apply_photo_mutations(p_mutations jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  mutation jsonb;
  applied integer := 0;
begin
  for mutation in select value from jsonb_array_elements(p_mutations)
  loop
    if mutation->>'ownerId' <> auth.uid()::text then
      raise exception 'mutation owner mismatch';
    end if;
    if not exists (
      select 1 from public.photos
      where id = (mutation->>'entityId')::uuid and user_id = auth.uid()
    ) then
      raise exception 'mutation target not found';
    end if;
    if mutation->>'type' = 'favorite.set' then
      update public.photos set favorite = (mutation->>'value')::boolean, updated_at = now()
      where id = (mutation->>'entityId')::uuid and user_id = auth.uid();
    elsif mutation->>'type' = 'tag.add' then
      insert into public.photo_tags (user_id, photo_id, tag_id)
      values (auth.uid(), (mutation->>'entityId')::uuid, (mutation->>'tagId')::uuid)
      on conflict do nothing;
    elsif mutation->>'type' = 'tag.remove' then
      delete from public.photo_tags
      where photo_id = (mutation->>'entityId')::uuid and tag_id = (mutation->>'tagId')::uuid and user_id = auth.uid();
    else
      raise exception 'unsupported mutation type';
    end if;
    applied := applied + 1;
  end loop;
  return applied;
end;
$$;

create or replace function public.save_collection_order(
  p_collection_id uuid,
  p_photo_ids uuid[]
)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  inserted integer;
begin
  if not exists (
    select 1 from public.collections where id = p_collection_id and user_id = auth.uid()
  ) then
    raise exception 'collection not found';
  end if;
  if exists (
    select 1 from unnest(p_photo_ids) photo_id
    where not exists (
      select 1 from public.photos p where p.id = photo_id and p.user_id = auth.uid() and p.deleted_at is null
    )
  ) then
    raise exception 'photo not found';
  end if;

  delete from public.collection_photos
  where collection_id = p_collection_id and user_id = auth.uid();

  insert into public.collection_photos (user_id, collection_id, photo_id, position)
  select auth.uid(), p_collection_id, item.photo_id, item.ordinality::integer
  from unnest(p_photo_ids) with ordinality as item(photo_id, ordinality);
  get diagnostics inserted = row_count;

  update public.collections set updated_at = now()
  where id = p_collection_id and user_id = auth.uid();
  return inserted;
end;
$$;

create or replace function public.purge_expired_deleted_content()
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  purged integer;
begin
  delete from public.rolls
  where user_id = auth.uid() and deleted_at < now() - interval '30 days';
  get diagnostics purged = row_count;
  return purged;
end;
$$;

create or replace function public.cleanup_abandoned_drafts()
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  purged integer;
begin
  delete from public.rolls
  where user_id = auth.uid() and import_status = 'draft' and updated_at < now() - interval '7 days';
  get diagnostics purged = row_count;
  return purged;
end;
$$;

grant execute on function public.search_photos(text, jsonb, date, uuid, integer) to authenticated;
grant execute on function public.apply_photo_mutations(jsonb) to authenticated;
grant execute on function public.save_collection_order(uuid, uuid[]) to authenticated;
grant execute on function public.purge_expired_deleted_content() to authenticated;
grant execute on function public.cleanup_abandoned_drafts() to authenticated;
