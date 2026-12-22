#!/usr/bin/env bash
# Exercise the production script in a private directory without network or a Docker daemon.
set -Eeuo pipefail
root="$(mktemp -d)"
trap 'rm -rf -- "$root"' EXIT
apply="$(cd "$(dirname "$0")"/.. && pwd)/scripts/remote-compose-deploy.sh"
mkdir "$root/bin"
export LOG="$root/events" PATH="$root/bin:$PATH"
cat > "$root/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
if [[ "$1" == login ]]; then
  [[ "$(cat)" == ephemeral && "$*" != *ephemeral* ]]
  exit
fi
[[ "$1" == compose && "$2" == --project-name && "$3" == demo ]]
env_file="$5"
file="$7"
shift 7
id="$(cat "$file")"
[[ "$(cat "$env_file")" == "SERVICE_ID=$id" ]]
echo "$id $*" >> "$LOG"
case "$1" in
  config|pull|run) [[ "$id:$1" != "${FAIL:-}" ]] || exit 3 ;;
  up) [[ "$*" != *remove-orphans* || "$id:up" != "${FAIL:-}" ]] || exit 3 ;;
  ps) echo api ;;
esac
MOCK
cat > "$root/bin/curl" <<'MOCK'
#!/usr/bin/env bash
set -eu
url="${!#}"
echo "probe $url" >> "$LOG"
if [[ "$url" == *retry && ! -e "$LOG.retry" ]]; then touch "$LOG.retry"; echo 503
elif [[ "$url" == *broken ]]; then echo 503
else echo 200; fi
MOCK
chmod +x "$root/bin/"*
deploy() (
  local name="$1" sha
  sha="$(printf '%s' "$name" | sha1sum | cut -d ' ' -f1)"
  cd "$(mktemp -d "$root/incoming.XXXXXXXX")"
  echo demo >project
  echo "$sha" >revision
  echo api >services
  echo "$name" >compose.yaml
  echo "SERVICE_ID=$name" >.env
  printf 'http://127.0.0.1/%s\nhttp://127.0.0.1/second\n' "$name" >health
  printf 'postgres\nredis\n' >dependencies
  [[ "$name" == simple ]] || touch migrate
  echo ghcr.io >registry
  echo runner >registry-user
  echo ephemeral >registry-token
  bash "$apply"
)
expect_failure() {
  if deploy "$1"; then echo "expected failure: $1" >&2; exit 1; fi
}
state="$root/.deploy-kit"
FAIL=first:up expect_failure first
[[ ! -e "$state/current" ]]
grep -q '^first stop api' "$LOG"
deploy retry
[[ "$(grep -c '/retry$' "$LOG")" -eq 2 ]]
grep -q '/second$' "$LOG"
deploy retry
[[ "$(grep -c '^retry run ' "$LOG")" -eq 1 ]]
FAIL=bad:run expect_failure bad
expect_failure bad
[[ "$(grep -c '^bad run ' "$LOG")" -eq 1 ]]
grep -q '^bad up .*remove-orphans' "$LOG" && exit 1
FAIL=invalid:pull expect_failure invalid
[[ "$(cat "$state/current/compose.yaml")" == retry ]]
deploy simple
grep -q '^simple run ' "$LOG" && exit 1
[[ $(find "$state/releases" -mindepth 1 -maxdepth 1 -type d | wc -l) -eq 2 ]]
# A test-only clock accelerates the health timeout without changing the shipped file.
sed 's/SECONDS + 60/SECONDS + 0/' "$apply" > "$root/short.sh"
apply="$root/short.sh"
expect_failure broken
[[ "$(cat "$state/current/compose.yaml")" == simple ]]
[[ "$(grep -c '^simple up .*remove-orphans' "$LOG")" -eq 2 ]]
[[ "$(grep -c '^broken run ' "$LOG")" -eq 1 ]]
[[ "$(tail -n 1 "$LOG")" == 'simple ps --status running --services' ]]
echo 'Rollout checks passed: pull, readiness, two probes, migration, retry, failure, state restoration.'
