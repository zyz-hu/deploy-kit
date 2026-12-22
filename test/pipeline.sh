#!/usr/bin/env bash
# Exercise the release CLI. No GitHub, registry or SSH host is contacted.
set -euo pipefail
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
KIT_REPOSITORY="$(node -p "require('./dist/build.json').release.repository")"
KIT_REVISION="$(node -p "require('./dist/build.json').release.revision")"
export KIT_REPOSITORY KIT_REVISION
export PATH="$tmp/bin:$PWD/dist/linux-x64:$PATH"
mkdir "$tmp"/{bin,runner,client}
export RUNNER_TEMP="$tmp/runner" DEPLOY_DIRECTORY="$tmp/target"
export GITHUB_ACTIONS=true GITHUB_OUTPUT="$tmp/out" GITHUB_REPOSITORY=client/website
export GITHUB_ACTOR=ci-bot GITHUB_REF=refs/heads/main GITHUB_EVENT_NAME=push
export GITHUB_SHA=1122334455667788990011223344556677889900
export GH_TOKEN=mock-short-token DEPLOY_HOST=host.invalid DEPLOY_USER=deploy
export DEPLOY_SSH_PRIVATE_KEY=placeholder-key DEPLOY_KNOWN_HOSTS=placeholder-host
export DEPLOY_RUNTIME_ENV='APP_SECRET=mock-app-secret' LOG="$tmp/events"
unset DEPLOY_REGISTRY DEPLOY_REGISTRY_USERNAME DEPLOY_REGISTRY_TOKEN
cat > "$tmp/bin/gh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ "$GH_TOKEN" == mock-short-token ]]
if [[ "$1" == api ]]; then
  [[ "$2" == *"event=push&status=success&head_sha=$GITHUB_SHA"* ]]
  echo 123
else
  [[ "$*" == "run download 123 --repo client/website --name deploy-kit-$GITHUB_SHA --dir "* ]]
  cp "$RUNNER_TEMP/deploy-kit-images.json" "${!#}/"
fi
MOCK
cat > "$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ -z "${GH_TOKEN:-}" && -z "${DEPLOY_SSH_PRIVATE_KEY:-}" && -z "${DEPLOY_RUNTIME_ENV:-}" ]]
echo "$*" >> "$LOG"
case "$1" in
  login) [[ "$*" == *--password-stdin && "$(cat)" == mock-short-token ]] ;;
  buildx)
    [[ "$*" == *"--push"* ]]
    while [[ "$1" != --metadata-file ]]; do shift; done
    printf '{"containerimage.digest":"sha256:%064d"}' 42 > "$2"
    ;;
  compose)
    grep -q 'ghcr.io/client/website/api@sha256:' "$7"
    grep -q 'APP_SECRET=mock-app-secret' "$5"
    if [[ "$8" == ps ]]; then echo api; fi
    ;;
  *) exit 1 ;;
esac
MOCK
cat > "$tmp/bin/ssh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == *StrictHostKeyChecking=yes* && "$*" == *deploy@host.invalid* ]]
[[ "$*" != *placeholder* && "$*" != *mock-* ]]
[[ "$3" == "$RUNNER_TEMP/"*/key && "$(stat -c %a "$3")" == 600 ]]
[[ "$(cat "$3")" == placeholder-key ]]
[[ "${!#}" == *"${RUNNER_TEMP%/runner}/target"* ]]
# Only the trusted test CLI generates this command, against the throwaway directory above.
bash -c "${!#}"
MOCK
chmod +x "$tmp"/bin/*
cd "$tmp/client"
printf 'FROM scratch\nEXPOSE 8080\n' >Dockerfile
deploy-kit init
grep -Fq "$KIT_REPOSITORY/.github/workflows/deploy.yml@$KIT_REVISION" .github/workflows/deploy-kit.yml
deploy-kit ci prepare
grep -qx 'environment=' "$GITHUB_OUTPUT"
deploy-kit ci build
[[ "$(grep -c '^buildx ' "$LOG")" -eq 1 ]]
export GITHUB_EVENT_NAME=workflow_dispatch
if deploy-kit ci build; then exit 1; fi
deploy-kit ci deploy
[[ "$(grep -c '^buildx ' "$LOG")" -eq 1 ]]
[[ "$(cat "$DEPLOY_DIRECTORY/.deploy-kit/current/revision")" == "$GITHUB_SHA" ]]
[[ -z "$(find "$DEPLOY_DIRECTORY" -name '.incoming.*' -o -name 'registry-token')" ]]
[[ -z "$(find "$RUNNER_TEMP" -name key -o -name known_hosts)" ]]
grep -q 'mock-app-secret\|mock-short-token' "$LOG" && exit 1
echo 'Release pipeline smoke passed.'
