alter table public.photo_assets
  add column preview_claim_id uuid,
  add column preview_claim_expires_at timestamptz,
  add constraint photo_assets_preview_claim_pair_check check (
    (preview_claim_id is null and preview_claim_expires_at is null)
    or
    (preview_claim_id is not null and preview_claim_expires_at is not null)
  );

create index photo_assets_active_preview_claim_idx
  on public.photo_assets (preview_claim_expires_at)
  where preview_claim_expires_at is not null;
