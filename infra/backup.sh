#!/usr/bin/env sh
set -eu
umask 077

if [ "$#" -ne 2 ]; then
  echo "usage: backup.sh OUTPUT_DIRECTORY SUPABASE_DIRECTORY" >&2
  exit 2
fi

output_directory=$1
supabase_directory=$2
case "$output_directory" in /*) ;; *) echo "OUTPUT_DIRECTORY must be absolute" >&2; exit 2 ;; esac
case "$supabase_directory" in /*) ;; *) echo "SUPABASE_DIRECTORY must be absolute" >&2; exit 2 ;; esac
if [ ! -f "$supabase_directory/docker/docker-compose.yml" ]; then
  echo "Supabase compose file was not found" >&2
  exit 2
fi
timestamp=$(date -u +%Y%m%dT%H%M%SZ)
backup_directory="$output_directory/frame-index-$timestamp"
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
snapshot_volume=

cleanup_snapshot() {
  cleanup_status=$?
  trap - EXIT
  trap '' HUP INT TERM
  owned_snapshot_volume=$snapshot_volume
  snapshot_volume=
  if [ -n "$owned_snapshot_volume" ]; then
    docker volume rm -f "$owned_snapshot_volume" >/dev/null 2>&1 || true
  fi
  exit "$cleanup_status"
}
trap cleanup_snapshot EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

inspected_storage_volume=$(docker volume inspect --format '{{.Name}}' "$storage_volume")
if [ "$inspected_storage_volume" != "$storage_volume" ]; then
  echo "Docker inspected a different Storage volume" >&2
  exit 1
fi

if [ -e "$backup_directory" ]; then
  echo "backup destination already exists" >&2
  exit 1
fi
mkdir -p "$backup_directory"

database_query() {
  docker compose -f "$supabase_directory/docker/docker-compose.yml" exec -T db \
    psql -U postgres -d postgres -v ON_ERROR_STOP=1 -Atqc "$1"
}

database_query "select 'cloud_connections=' || count(*) from public.cloud_connections union all select 'photo_assets=' || count(*) from public.photo_assets union all select 'preview_objects=' || count(*) from storage.objects where bucket_id = 'previews' union all select 'private.cloud_credentials=' || count(*) from private.cloud_credentials union all select 'roll_sources=' || count(*) from public.roll_sources union all select 'sync_runs=' || count(*) from public.sync_runs order by 1;" \
  > "$backup_directory/source-counts.manifest"

docker compose -f "$supabase_directory/docker/docker-compose.yml" exec -T db \
  pg_dump -U postgres -d postgres -Fc > "$backup_directory/database.dump"

docker compose -f "$supabase_directory/docker/docker-compose.yml" exec -T db \
  pg_restore --list - < "$backup_directory/database.dump" > "$backup_directory/database.contents"

for required_table in \
  "TABLE DATA public cloud_connections" \
  "TABLE DATA public roll_sources" \
  "TABLE DATA public photo_assets" \
  "TABLE DATA public sync_runs" \
  "TABLE DATA private cloud_credentials"
do
  if ! grep -F "$required_table" "$backup_directory/database.contents" >/dev/null; then
    echo "database dump is missing $required_table" >&2
    exit 1
  fi
done

docker run --rm \
  -v "$storage_volume:/source:ro" \
  -v "$backup_directory:/backup" \
  alpine:3.22 sh -c 'cd /source && tar -czf /backup/storage.tar.gz .'

docker image inspect "$connector_image" >/dev/null
created_snapshot_volume=$(docker volume create)
case "$created_snapshot_volume" in
  ''|*[!0-9a-f]*) echo "Docker returned an invalid anonymous volume ID" >&2; exit 1 ;;
esac
if [ "${#created_snapshot_volume}" -ne 64 ]; then
  echo "Docker returned an invalid anonymous volume ID" >&2
  exit 1
fi
if [ "$created_snapshot_volume" = "$storage_volume" ]; then
  echo "Docker returned the configured Storage target as the snapshot volume" >&2
  exit 1
fi
snapshot_volume=$created_snapshot_volume
docker run --rm \
  -v "$snapshot_volume:/snapshot" \
  -v "$backup_directory:/backup:ro" \
  alpine:3.22 sh -eu -c 'tar -xzf /backup/storage.tar.gz -C /snapshot'
docker run --rm --user 0:0 \
  -v "$snapshot_volume:/volume:ro" \
  "$connector_image" \
  node /app/services/baidu-connector/scripts/verify-storage-volume.mjs /volume \
  > "$backup_directory/storage-files.manifest"
test -f "$backup_directory/storage-files.manifest"

source_preview_count=$(awk -F= '$1 == "preview_objects" { print $2 }' "$backup_directory/source-counts.manifest")
snapshot_preview_count=$(awk 'END { print NR }' "$backup_directory/storage-files.manifest")
if [ -z "$source_preview_count" ] || [ "$source_preview_count" != "$snapshot_preview_count" ]; then
  echo "database preview count does not match the Storage tar snapshot" >&2
  exit 1
fi

printf '%s\n' \
  'CREDENTIAL_ENCRYPTION_KEY is intentionally excluded from this backup.' \
  'Keep the matching 32-byte key in an independent secret store.' \
  'Without that key, restored users must reconnect Baidu Netdisk.' \
  > "$backup_directory/RESTORE-NOTICE.txt"

(
  cd "$backup_directory"
  sha256sum \
    database.dump \
    database.contents \
    source-counts.manifest \
    storage-files.manifest \
    storage.tar.gz \
    RESTORE-NOTICE.txt \
    > SHA256SUMS
)

echo "$backup_directory"
