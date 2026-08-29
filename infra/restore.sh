#!/usr/bin/env sh
set -eu
umask 077

if [ "$#" -ne 2 ]; then
  echo "usage: restore.sh BACKUP_DIRECTORY SUPABASE_DIRECTORY" >&2
  exit 2
fi

backup_directory=$1
supabase_directory=$2
case "$backup_directory" in /*) ;; *) echo "BACKUP_DIRECTORY must be absolute" >&2; exit 2 ;; esac
case "$supabase_directory" in /*) ;; *) echo "SUPABASE_DIRECTORY must be absolute" >&2; exit 2 ;; esac
if [ ! -f "$supabase_directory/docker/docker-compose.yml" ]; then
  echo "Supabase compose file was not found" >&2
  exit 2
fi
if [ "${SUPABASE_STORAGE_VOLUME+x}" = x ]; then
  storage_volume=$SUPABASE_STORAGE_VOLUME
else
  storage_volume=supabase_storage
fi
invalid_storage_volume() {
  echo "SUPABASE_STORAGE_VOLUME must be a Docker named volume (1-128 characters: A-Z, a-z, 0-9, _, ., -; first character alphanumeric)" >&2
  exit 2
}
if [ -z "$storage_volume" ] || [ "${#storage_volume}" -gt 128 ]; then
  invalid_storage_volume
fi
case "$storage_volume" in
  [A-Za-z0-9]*) ;;
  *) invalid_storage_volume ;;
esac
case "$storage_volume" in
  *[!A-Za-z0-9_.-]*) invalid_storage_volume ;;
esac
connector_image=${FRAME_INDEX_CONNECTOR_IMAGE:-frame-index-baidu-connector:local}
preflight_volume=
preflight_database_contents=
preflight_storage_manifest=

cleanup_preflight() {
  cleanup_status=$?
  trap - EXIT
  trap '' HUP INT TERM
  owned_preflight_volume=$preflight_volume
  preflight_volume=
  owned_database_contents=$preflight_database_contents
  preflight_database_contents=
  owned_storage_manifest=$preflight_storage_manifest
  preflight_storage_manifest=
  if [ -n "$owned_preflight_volume" ]; then
    docker volume rm -f "$owned_preflight_volume" >/dev/null 2>&1 || true
  fi
  if [ -n "$owned_database_contents" ]; then
    rm -f "$owned_database_contents"
  fi
  if [ -n "$owned_storage_manifest" ]; then
    rm -f "$owned_storage_manifest"
  fi
  exit "$cleanup_status"
}
trap cleanup_preflight EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if ! awk '
  BEGIN {
    expected[1] = "database.dump"
    expected[2] = "database.contents"
    expected[3] = "source-counts.manifest"
    expected[4] = "storage-files.manifest"
    expected[5] = "storage.tar.gz"
    expected[6] = "RESTORE-NOTICE.txt"
  }
  NF != 2 || length($1) != 64 || $1 !~ /^[0-9a-fA-F]+$/ || $2 != expected[NR] { exit 1 }
  END { if (NR != 6) exit 1 }
' "$backup_directory/SHA256SUMS"; then
  echo "checksum manifest must name only files in the supplied backup directory" >&2
  exit 1
fi
(
  cd "$backup_directory"
  sha256sum -c SHA256SUMS
)

inspected_storage_volume=$(docker volume inspect --format '{{.Name}}' "$storage_volume")
if [ "$inspected_storage_volume" != "$storage_volume" ]; then
  echo "Docker inspected a different Storage volume" >&2
  exit 1
fi

preflight_database_contents=$(mktemp "$backup_directory/.preflight-database-contents.XXXXXX")
docker compose -f "$supabase_directory/docker/docker-compose.yml" exec -T db \
  pg_restore --list - < "$backup_directory/database.dump" > "$preflight_database_contents"
if ! cmp -s "$backup_directory/database.contents" "$preflight_database_contents"; then
  echo "database dump contents do not match the backup manifest" >&2
  exit 1
fi

if ! awk -F= '
  BEGIN {
    expected[1] = "cloud_connections"
    expected[2] = "photo_assets"
    expected[3] = "preview_objects"
    expected[4] = "private.cloud_credentials"
    expected[5] = "roll_sources"
    expected[6] = "sync_runs"
  }
  NF != 2 || $1 != expected[NR] || $2 !~ /^(0|[1-9][0-9]*)$/ { exit 1 }
  END { if (NR != 6) exit 1 }
' "$backup_directory/source-counts.manifest"; then
  echo "source count manifest is invalid" >&2
  exit 1
fi

docker image inspect "$connector_image" >/dev/null
created_preflight_volume=$(docker volume create)
case "$created_preflight_volume" in
  ''|*[!0-9a-f]*) echo "Docker returned an invalid anonymous volume ID" >&2; exit 1 ;;
esac
if [ "${#created_preflight_volume}" -ne 64 ]; then
  echo "Docker returned an invalid anonymous volume ID" >&2
  exit 1
fi
if [ "$created_preflight_volume" = "$storage_volume" ]; then
  echo "Docker returned the configured Storage target as the preflight volume" >&2
  exit 1
fi
preflight_volume=$created_preflight_volume
docker run --rm \
  -v "$preflight_volume:/preflight" \
  -v "$backup_directory:/backup:ro" \
  alpine:3.22 sh -eu -c 'test -f /backup/storage-files.manifest && tar -xzf /backup/storage.tar.gz -C /preflight'
preflight_storage_manifest=$(mktemp "$backup_directory/.preflight-storage-files.XXXXXX")
docker run --rm --user 0:0 \
  -v "$preflight_volume:/volume:ro" \
  "$connector_image" \
  node /app/services/baidu-connector/scripts/verify-storage-volume.mjs /volume \
  > "$preflight_storage_manifest"
if ! cmp -s "$backup_directory/storage-files.manifest" "$preflight_storage_manifest"; then
  echo "Storage tar bytes do not match the backup manifest" >&2
  exit 1
fi
expected_preview_count=$(awk -F= '$1 == "preview_objects" { print $2 }' "$backup_directory/source-counts.manifest")
preflight_preview_count=$(awk 'END { print NR }' "$preflight_storage_manifest")
if [ "$expected_preview_count" != "$preflight_preview_count" ]; then
  echo "database preview count does not match the Storage tar manifest" >&2
  exit 1
fi

echo "preflight checks passed"

docker compose -f "$supabase_directory/docker/docker-compose.yml" exec -T db \
  pg_restore -U postgres -d postgres --clean --if-exists < "$backup_directory/database.dump"

docker run --rm \
  -v "$storage_volume:/target" \
  -v "$backup_directory:/backup:ro" \
  alpine:3.22 sh -eu -c 'test "$PWD" = / && find /target -mindepth 1 -delete && tar -xzf /backup/storage.tar.gz -C /target'

docker run --rm --user 0:0 \
  -v "$storage_volume:/volume:ro" \
  "$connector_image" \
  node /app/services/baidu-connector/scripts/verify-storage-volume.mjs /volume \
  > "$backup_directory/restored-storage-files.manifest"
if ! cmp -s "$backup_directory/storage-files.manifest" "$backup_directory/restored-storage-files.manifest"; then
  echo "restored Storage bytes do not match the backup manifest" >&2
  exit 1
fi

database_query() {
  docker compose -f "$supabase_directory/docker/docker-compose.yml" exec -T db \
    psql -U postgres -d postgres -v ON_ERROR_STOP=1 -Atqc "$1"
}

access_result=$(database_query "select exists (select 1 from pg_namespace namespace cross join lateral aclexplode(coalesce(namespace.nspacl, acldefault('n', namespace.nspowner))) acl where namespace.nspname = 'private' and acl.grantee = 0 and acl.privilege_type = 'USAGE'), exists (select 1 from pg_class relation join pg_namespace namespace on namespace.oid = relation.relnamespace cross join lateral aclexplode(coalesce(relation.relacl, acldefault('r', relation.relowner))) acl where namespace.nspname = 'private' and relation.relname = 'cloud_credentials' and acl.grantee = 0 and acl.privilege_type = 'SELECT'), has_schema_privilege('anon','private','usage'), has_table_privilege('anon','private.cloud_credentials','select');")
if [ "$access_result" != "f|f|f|f" ]; then
  echo "private schema or credential table is accessible to PUBLIC or anon" >&2
  exit 1
fi

missing_preview_count=$(database_query "select count(*) from public.photos p left join storage.objects o on o.bucket_id = 'previews' and o.name = p.preview_path where p.preview_path <> '' and o.id is null;")
if [ "$missing_preview_count" != "0" ]; then
  echo "restored preview paths are missing Storage objects" >&2
  exit 1
fi

invalid_preview_path_count=$(database_query "select count(*) from public.photos where preview_path <> '' and split_part(preview_path, '/', 1) <> user_id::text;")
if [ "$invalid_preview_path_count" != "0" ]; then
  echo "restored preview paths are outside their owner prefix" >&2
  exit 1
fi

invalid_preview_object_count=$(database_query "select count(*) from storage.objects object left join public.photos photo on photo.preview_path = object.name where object.bucket_id = 'previews' and (photo.id is null or object.name !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|baidu/[^/]+/[^/]+)\\.jpg$' or split_part(object.name, '/', 1) <> photo.user_id::text or coalesce(object.metadata->>'mimetype', '') <> 'image/jpeg' or coalesce(object.metadata->>'size', '') !~ '^[1-9][0-9]*$');")
if [ "$invalid_preview_object_count" != "0" ]; then
  echo "unrecognized or non-preview objects were found in the previews bucket" >&2
  exit 1
fi

database_query "select 'cloud_connections=' || count(*) from public.cloud_connections union all select 'roll_sources=' || count(*) from public.roll_sources union all select 'photo_assets=' || count(*) from public.photo_assets union all select 'sync_runs=' || count(*) from public.sync_runs union all select 'private.cloud_credentials=' || count(*) from private.cloud_credentials order by 1;" \
  > "$backup_directory/restore-verification.txt"

database_query "select 'cloud_connections=' || count(*) from public.cloud_connections union all select 'photo_assets=' || count(*) from public.photo_assets union all select 'preview_objects=' || count(*) from storage.objects where bucket_id = 'previews' union all select 'private.cloud_credentials=' || count(*) from private.cloud_credentials union all select 'roll_sources=' || count(*) from public.roll_sources union all select 'sync_runs=' || count(*) from public.sync_runs order by 1;" \
  > "$backup_directory/restore-counts.manifest"
if ! cmp -s "$backup_directory/source-counts.manifest" "$backup_directory/restore-counts.manifest"; then
  echo "restored source, private, or preview counts do not match the backup manifest" >&2
  exit 1
fi

if [ -z "${CREDENTIAL_ENCRYPTION_KEY:-}" ]; then
  echo "warning: CREDENTIAL_ENCRYPTION_KEY is not set; Baidu connections must be reconnected" >&2
fi

echo "restore checks passed; restart auth, rest, storage and kong, then verify one signed preview over HTTPS"
