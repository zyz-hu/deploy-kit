#!/usr/bin/env bash
# Opt-in integration test. Requires a local node:24-alpine image, Linux, Docker and a built CLI.
set -euo pipefail
kit="$(pwd)"
base="$(mktemp -d)"
project="dkverify$(basename "$base" | tr -dc 'a-z0-9')"
port=$(( 41000 + RANDOM % 9000 ))
export REAL_DOCKER
REAL_DOCKER="$(command -v docker)"
docker image inspect node:24-alpine >/dev/null
[[ -z "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ]]
cleanup() {
  if [[ -f "$base/good/compose.yaml" ]]; then
    "$REAL_DOCKER" compose -p "$project" -f "$base/good/compose.yaml" down --remove-orphans -t 3 || true
  fi
  "$REAL_DOCKER" image rm "$project/api:good" "$project/api:bad" >/dev/null || true
  rm -rf -- "$base"
}
trap cleanup EXIT
mkdir -p "$base/bin" "$base/app"
cd "$base/app"
cat > Dockerfile <<'DOCKERFILE'
FROM node:24-alpine
ARG STATUS
ENV STATUS=$STATUS
COPY server.cjs /server.cjs
EXPOSE 8080
CMD ["node", "/server.cjs"]
DOCKERFILE
cat > server.cjs <<'JS'
const http = require('node:http')
http.createServer((req, res) => {
  res.writeHead(Number(process.env.STATUS))
  res.end(process.env.RELEASE_ID)
}).listen(8080, '0.0.0.0')
JS
docker build --network=none --pull=false --build-arg STATUS=200 -t "$project/api:good" --quiet .
docker build --network=none --pull=false --build-arg STATUS=503 -t "$project/api:bad" --quiet .
# Only the registry pull is replaced. Compose and all readiness checks are real.
cat > "$base/bin/docker" <<'SH'
#!/usr/bin/env bash
if [[ "$1" == compose && "$8" == pull ]]; then exit 0; fi
exec "$REAL_DOCKER" "$@"
SH
chmod +x "$base/bin/docker"
export PATH="$base/bin:$kit/dist/linux-x64:$PATH"
cat > deploy.yaml <<YAML
project: $project
services:
  api:
    port: 8080
    hostPort: $port
    health: /health
YAML
deploy-kit init
apply() (
  id="$1"
  staging="$base/$id"
  mkdir "$staging"
  # Ignore the CI repository so Compose uses the local test images.
  GITHUB_REPOSITORY="local/$project" GITHUB_SHA="$id" deploy-kit config compose | sed "s|ghcr.io/local/$project/|$project/|g" > "$staging/compose.yaml"
  cd "$staging"
  echo "RELEASE_ID=$id" > .env
  printf %s "$id" | sha1sum | cut -d ' ' -f 1 >revision
  echo "$project" >project
  echo api >services
  echo "http://127.0.0.1:$port/health" >health
  touch dependencies
  bash "$kit/scripts/remote-compose-deploy.sh"
)
value() { curl --noproxy '*' -fsS "http://127.0.0.1:$port/health"; }
apply good
[[ "$(value)" == good ]]
if apply bad; then echo 'Bad release was incorrectly activated' >&2; exit 1; fi
[[ "$(value)" == good ]]
cmp "$base/good/.env" "$base/.deploy-kit/current/.env"
cmp "$base/good/compose.yaml" "$base/.deploy-kit/current/compose.yaml"
echo 'Docker rollback verified: original image, environment and HTTP response restored.'
