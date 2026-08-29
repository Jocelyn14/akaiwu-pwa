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
    if mutation->>'ownerId' is distinct from auth.uid()::text then
      raise exception 'mutation owner mismatch';
    end if;

    if mutation->>'type' = 'tag.upsert' then
      insert into public.tags (id, user_id, name, color)
      values ((mutation->>'entityId')::uuid, auth.uid(), mutation->>'name', mutation->>'color')
      on conflict (id) do update
      set name = excluded.name, color = excluded.color
      where tags.user_id = auth.uid();
      if not found then raise exception 'mutation target not found'; end if;
    else
      if not exists (
        select 1 from public.photos
        where id = (mutation->>'entityId')::uuid and user_id = auth.uid()
      ) then
        raise exception 'mutation target not found';
      end if;

      if mutation->>'type' = 'favorite.set' then
        update public.photos
        set favorite = (mutation->>'value')::boolean, updated_at = now()
        where id = (mutation->>'entityId')::uuid and user_id = auth.uid();
      elsif mutation->>'type' = 'photo.details.set' then
        update public.photos
        set caption = mutation->>'caption', notes = mutation->>'notes', updated_at = now()
        where id = (mutation->>'entityId')::uuid and user_id = auth.uid();
      elsif mutation->>'type' = 'tag.add' then
        insert into public.photo_tags (user_id, photo_id, tag_id)
        values (auth.uid(), (mutation->>'entityId')::uuid, (mutation->>'tagId')::uuid)
        on conflict do nothing;
      elsif mutation->>'type' = 'tag.remove' then
        delete from public.photo_tags
        where photo_id = (mutation->>'entityId')::uuid
          and tag_id = (mutation->>'tagId')::uuid
          and user_id = auth.uid();
      else
        raise exception 'unsupported mutation type';
      end if;
    end if;

    applied := applied + 1;
  end loop;
  return applied;
end;
$$;

revoke execute on function public.apply_photo_mutations(jsonb) from public, anon;
grant execute on function public.apply_photo_mutations(jsonb) to authenticated;
