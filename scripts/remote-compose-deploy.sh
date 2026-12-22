#!/usr/bin/env bash
# Invoked inside a private temporary directory under the deployment root.
set -Eeuo pipefail
umask 077
payload="$PWD"
base="$(dirname "$payload")"
state="$base/.deploy-kit"
mkdir -p "$state"/{releases,migrations}
exec 9>"$state/deploy.lock"
flock -n 9 || { echo 'Another deployment holds this directory' >&2; exit 1; }
project="$(<project)"
revision="$(<revision)"
[[ $project =~ ^[a-z0-9][a-z0-9_-]{0,62}$ && $revision =~ ^[a-f0-9]{40}$ ]] || exit 2
if [[ -f "$state/project" && "$(cat "$state/project")" != "$project" ]]; then
  echo 'Deployment directory belongs to another project' >&2
  exit 1
fi
printf '%s\n' "$project" > "$state/project"
# Neither the Docker token nor the temporary Docker config go into release history.
export DOCKER_CONFIG="$payload/auth"
mkdir -m 700 "$DOCKER_CONFIG"
if [[ -s registry-token ]]; then
  docker login "$(<registry)" --username "$(<registry-user)" --password-stdin <registry-token
  rm -f registry-token
fi
previous=''
if [[ -L "$state/current" ]]; then
  previous="$(readlink "$state/current")"
  [[ "$previous" == "$state/releases/"* && -f "$previous/compose.yaml" ]] || exit 2
fi
release="$(mktemp -d "$state/releases/$revision.XXXXXXXX")"
switched=0
committed=0
compose() {
  local dir="$1"
  shift
  docker compose --project-name "$project" --env-file "$dir/.env" -f "$dir/compose.yaml" "$@"
}

healthy() {
  local dir="$1" url code deadline running service
  while IFS= read -r url; do
    [[ -n "$url" ]] || continue
    deadline=$((SECONDS + 60))
    until code="$(curl -q --noproxy '*' -s --max-time 4 --output /dev/null -w '%{http_code}' -- "$url")" && [[ "$code" == 2?? ]]; do
      if (( SECONDS >= deadline )); then
        echo 'HTTP readiness check timed out' >&2
        return 1
      fi
      sleep 2
    done
  done < "$dir/health"
  running="$(compose "$dir" ps --status running --services)" || return 1
  while IFS= read -r service; do
    grep -Fqx -- "$service" <<<"$running" || { echo "$service is not running" >&2; return 1; }
  done < "$dir/services"
}

start() {
  compose "$1" up -d --wait --wait-timeout 120 --no-build --pull never --remove-orphans || return 1
  healthy "$1"
}

finish() {
  local status=$?
  trap - EXIT
  if (( committed == 0 )); then
    if (( switched == 1 )); then
      if [[ -n "$previous" ]]; then
        echo 'Deployment failed, restoring previous images, configuration and environment' >&2
        start "$previous" || { echo 'ROLLBACK FAILED: operator action required' >&2; exit 2; }
      else
        mapfile -t apps < "$release/services"
        compose "$release" stop "${apps[@]}" || true
        echo 'First release failed. No previous release; persistent data retained.' >&2
      fi
    fi
    rm -rf -- "$release"
    (( status != 0 )) || status=1
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 1' INT TERM HUP
cp .env compose.yaml revision services health "$release/"
compose "$release" config --quiet
compose "$release" pull
mapfile -t dependencies < dependencies
if (( ${#dependencies[@]} )); then
  # Dependency settings can change before the app switch. Restore those on failure too.
  if [[ -n "$previous" ]]; then switched=1; fi
  compose "$release" up -d --wait --wait-timeout 120 --no-build --pull never "${dependencies[@]}"
fi

# Explicit profile target only. A failed or interrupted attempt needs inspection before retry.
if [[ -f migrate && ! -f "$state/migrations/$revision.ok" ]]; then
  attempt="$state/migrations/$revision.pending"
  if [[ -e "$attempt" ]]; then
    echo "Unconfirmed migration. Inspect the database before resolving $attempt" >&2
    exit 1
  fi
  touch "$attempt"
  compose "$release" run --rm -T --no-deps migration
  mv "$attempt" "$state/migrations/$revision.ok"
fi
switched=1
start "$release"
ln -s "$release" "$payload/current.new"
mv -Tf "$payload/current.new" "$state/current"
committed=1
# Keep only the last two successful versions. Never remove persistent volumes.
for dir in "$state"/releases/*; do
  if [[ "$dir" != "$release" && "$dir" != "$previous" && -d "$dir" && ! -L "$dir" ]]; then
    rm -rf -- "$dir"
  fi
done
echo "Deployed $project at $revision"
