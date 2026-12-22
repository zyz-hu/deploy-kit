#!/usr/bin/env bash
set -Eeuo pipefail

if [[ $# -ne 7 ]]; then
  echo "usage: remote-compose-deploy.sh HOST USER DIRECTORY COMPOSE_FILE RUNTIME_ENV REGISTRY IMAGE_TAG" >&2
  exit 2
fi

host="$1"
user="$2"
directory="$3"
compose_file="$4"
runtime_env="$5"
registry="$6"
image_tag="$7"

: "${DEPLOY_SSH_KEY:?DEPLOY_SSH_KEY is required}"
: "${DEPLOY_KNOWN_HOSTS:?DEPLOY_KNOWN_HOSTS is required}"

ssh_dir="$(mktemp -d)"
trap 'rm -rf "$ssh_dir"' EXIT
printf '%s\n' "$DEPLOY_KNOWN_HOSTS" > "$ssh_dir/known_hosts"

ssh_args=(-i "$DEPLOY_SSH_KEY" -o UserKnownHostsFile="$ssh_dir/known_hosts" -o StrictHostKeyChecking=yes)
remote="$user@$host"

ssh "${ssh_args[@]}" "$remote" "mkdir -p '$directory'"
scp "${ssh_args[@]}" "$compose_file" "$remote:$directory/compose.production.yml"
scp "${ssh_args[@]}" "$runtime_env" "$remote:$directory/.env.new"

ssh "${ssh_args[@]}" "$remote" "
  set -Eeuo pipefail
  cd '$directory'
  previous=\"\"
  if [[ -f .deploy-current-tag ]]; then previous=\"\$(cat .deploy-current-tag)\"; fi
  mv .env.new .env
  export REGISTRY='$registry' IMAGE_TAG='$image_tag'
  failed=0
  docker compose -f compose.production.yml pull || failed=1
  if [[ \$failed -eq 0 ]]; then docker compose -f compose.production.yml run --rm migration || failed=1; fi
  if [[ \$failed -eq 0 ]]; then docker compose -f compose.production.yml up -d --remove-orphans || failed=1; fi
  if [[ \$failed -eq 0 ]]; then curl --fail --silent --show-error http://127.0.0.1:4000/health >/dev/null || failed=1; fi
  if [[ \$failed -ne 0 && -n \$previous ]]; then
    echo \"deployment failed, restoring \$previous\" >&2
    export IMAGE_TAG=\"\$previous\"
    docker compose -f compose.production.yml up -d --remove-orphans
    exit 1
  fi
  if [[ \$failed -ne 0 ]]; then exit 1; fi
  printf '%s' '$image_tag' > .deploy-current-tag
"
