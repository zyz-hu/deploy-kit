#!/usr/bin/env bash
set -Eeuo pipefail

if [[ $# -lt 7 || $# -gt 8 ]]; then
  echo "usage: remote-compose-deploy.sh HOST USER DIRECTORY COMPOSE_FILE RUNTIME_ENV REGISTRY IMAGE_TAG [HEALTH_URL]" >&2
  exit 2
fi

host="$1"
user="$2"
directory="$3"
compose_file="$4"
runtime_env="$5"
registry="$6"
image_tag="$7"
health_url="${8:-}"
registry_host="${registry%%/*}"

: "${DEPLOY_SSH_KEY:?DEPLOY_SSH_KEY is required}"
: "${DEPLOY_KNOWN_HOSTS:?DEPLOY_KNOWN_HOSTS is required}"
: "${DEPLOY_REGISTRY_USERNAME:?DEPLOY_REGISTRY_USERNAME is required}"
: "${DEPLOY_REGISTRY_TOKEN:?DEPLOY_REGISTRY_TOKEN is required}"

ssh_dir="$(mktemp -d)"
registry_token_file="$(mktemp)"
trap 'rm -rf "$ssh_dir" "$registry_token_file"' EXIT
printf '%s\n' "$DEPLOY_KNOWN_HOSTS" > "$ssh_dir/known_hosts"
printf '%s' "$DEPLOY_REGISTRY_TOKEN" > "$registry_token_file"

ssh_args=(-i "$DEPLOY_SSH_KEY" -o UserKnownHostsFile="$ssh_dir/known_hosts" -o StrictHostKeyChecking=yes)
remote="$user@$host"

ssh "${ssh_args[@]}" "$remote" "mkdir -p '$directory'"
scp "${ssh_args[@]}" "$compose_file" "$remote:$directory/compose.production.yml"
scp "${ssh_args[@]}" "$runtime_env" "$remote:$directory/.env.new"
scp "${ssh_args[@]}" "$registry_token_file" "$remote:$directory/.registry-token.new"

ssh "${ssh_args[@]}" "$remote" "
  set -Eeuo pipefail
  cd '$directory'
  previous=\"\"
  if [[ -f .deploy-current-tag ]]; then previous=\"\$(cat .deploy-current-tag)\"; fi
  mv .env.new .env
  export REGISTRY='$registry' IMAGE_TAG='$image_tag'
  docker login '$registry_host' --username '$DEPLOY_REGISTRY_USERNAME' --password-stdin < .registry-token.new
  rm -f .registry-token.new
  failed=0
  docker compose -f compose.production.yml pull || failed=1
  if [[ \$failed -eq 0 ]] && docker compose -f compose.production.yml config --services | grep -qx migration; then
    docker compose -f compose.production.yml run --rm migration || failed=1
  fi
  if [[ \$failed -eq 0 ]]; then docker compose -f compose.production.yml up -d --remove-orphans || failed=1; fi
  if [[ \$failed -eq 0 && -n '$health_url' ]]; then
    curl --fail --silent --show-error '$health_url' >/dev/null || failed=1
  fi
  if [[ \$failed -ne 0 && -n \$previous ]]; then
    echo \"deployment failed, restoring \$previous\" >&2
    export IMAGE_TAG=\"\$previous\"
    docker compose -f compose.production.yml up -d --remove-orphans
    exit 1
  fi
  if [[ \$failed -ne 0 ]]; then exit 1; fi
  printf '%s' '$image_tag' > .deploy-current-tag
"
