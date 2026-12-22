import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { assert, tagFor } from './config.mjs'
import { nodeDockerfile, renderCompose } from './compose.mjs'
import { release, version } from './project.mjs'

function required(key) {
  const value = process.env[key]
  assert(value?.trim(), `缺少 GitHub Actions 配置 ${key}。`)
  return value
}

// Don't forward the job's credentials to every subprocess.
function run(command, args, { cwd, input, capture = false, env = {} } = {}) {
  const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(DEPLOY_|GH_TOKEN$|GITHUB_TOKEN$|ACTIONS_)/.test(key)))
  const result = spawnSync(command, args, {
    cwd, input, env: { ...childEnv, ...env }, maxBuffer: 8 * 1024 * 1024,
    stdio: ['pipe', capture ? 'pipe' : 'inherit', 'inherit'],
  })
  assert(result.status === 0, `${command} 执行失败 (${result.error?.code || result.signal || result.status})。`)
  return result.stdout
}

export function credentials(registry, env) {
  const host = registry.split('/')[0]
  const custom = env.DEPLOY_REGISTRY_USERNAME || env.DEPLOY_REGISTRY_TOKEN
  const github = host === 'ghcr.io' && !custom
  const user = github ? env.GITHUB_ACTOR : env.DEPLOY_REGISTRY_USERNAME
  const token = github ? env.GH_TOKEN : env.DEPLOY_REGISTRY_TOKEN
  assert(user && token, '自定义仓库需要同时设置 DEPLOY_REGISTRY_USERNAME 和 DEPLOY_REGISTRY_TOKEN。')
  assert(/^[\w.][\w.@+-]*(?:\[bot\])?$/.test(user), '镜像仓库用户名无效。')
  return { host, user, token }
}

export function verifyManifest(manifest, config, sha, repository) {
  assert(manifest?.sha === sha && manifest.repository === repository && manifest.version === version,
    '所选产物与当前仓库、提交或工具版本不一致。')
  assert(manifest.images && Object.keys(manifest.images).length === config.images.length, '构建产物服务不完整。')
  for (const { service } of config.images) {
    const image = manifest.images[service]
    const prefix = config.registry + '/' + service + '@sha256:'
    assert(typeof image === 'string' && image.startsWith(prefix) && /^[a-f0-9]{64}$/.test(image.slice(prefix.length)),
      `服务 ${service} 的镜像仓库或摘要不匹配。`)
  }
  return manifest.images
}

export function buildFile(image, root, tmp) {
  if (image.dockerfile) return image.dockerfile
  const file = join(tmp, image.service + '.Dockerfile')
  writeFileSync(file, nodeDockerfile(image.node))
  const ignore = join(root, image.context, '.dockerignore')
  const rules = existsSync(ignore) ? readFileSync(ignore, 'utf8') : ''
  const defaults = ['**/.git', '**/.env', '**/.env.*', '**/.npmrc', '**/*.pem', '**/*.key', '**/node_modules', '**/.next', '**/dist']
  writeFileSync(file + '.dockerignore', [rules, ...defaults, ''].join('\n'))
  return file
}

function build(config, root, tmp, context) {
  const { sha, repository, auth, runner } = context
  const options = { env: { DOCKER_CONFIG: tmp } }
  run('docker', ['login', auth.host, '--username', auth.user, '--password-stdin'], { ...options, input: auth.token })
  const manifest = { version, sha, repository, images: {} }
  for (const image of config.images) {
    const file = buildFile(image, root, tmp)
    const metadata = join(tmp, image.service + '.metadata.json')
    run('docker', ['buildx', 'build', '--platform', 'linux/amd64', '--push',
      '--label', 'org.opencontainers.image.source=https://github.com/' + repository,
      '--label', 'org.opencontainers.image.revision=' + sha,
      '--metadata-file', metadata, '--tag', tagFor(config, image.service, sha),
      '--file', file, image.context], { ...options, cwd: root })
    const digest = JSON.parse(readFileSync(metadata, 'utf8'))['containerimage.digest']
    manifest.images[image.service] = config.registry + '/' + image.service + '@' + digest
  }
  verifyManifest(manifest, config, sha, repository)
  writeFileSync(join(runner, 'deploy-kit-images.json'), JSON.stringify(manifest, null, 2))
}

function fetchImages(config, tmp, { sha, repository }) {
  const options = { env: { GH_TOKEN: required('GH_TOKEN') } }
  const query = `repos/${repository}/actions/workflows/deploy-kit.yml/runs?branch=main&event=push&status=success&head_sha=${sha}&per_page=1`
  const id = run('gh', ['api', query, '--jq', '.workflow_runs[0].id // empty'], { ...options, capture: true }).toString().trim()
  assert(/^\d+$/.test(id), '没有找到该提交的成功构建，请先等待 main 构建完成。')
  run('gh', ['run', 'download', id, '--repo', repository, '--name', 'deploy-kit-' + sha, '--dir', tmp], options)
  const manifest = JSON.parse(readFileSync(join(tmp, 'deploy-kit-images.json'), 'utf8'))
  return verifyManifest(manifest, config, sha, repository)
}

export function deploymentFiles(config, images, sha, auth, env) {
  const runtime = (env.DEPLOY_RUNTIME_ENV || '').replace(/\r\n/g, '\n')
  assert(!/^\s*(?:export\s+)?(?:COMPOSE_\w+|DOCKER_\w+|DEPLOY_\w+)\s*=/m.test(runtime),
    'DEPLOY_RUNTIME_ENV 只接受应用环境变量，不能包含部署或 Docker 控制变量。')
  if (config.dependencies.postgres) {
    assert(/^POSTGRES_PASSWORD=.+$/m.test(runtime), '请在 DEPLOY_RUNTIME_ENV 中配置 POSTGRES_PASSWORD。')
  }
  const lines = entries => entries.map(item => item + '\n').join('')
  return {
    '.env': runtime, 'compose.yaml': renderCompose(config, images), revision: sha, project: config.project,
    services: lines(config.images.map(image => image.service)), health: lines(config.health.map(check => check.url)),
    dependencies: lines(Object.keys(config.dependencies).filter(key => config.dependencies[key])),
    ...(config.migration && { migrate: '' }),
    registry: auth.host, 'registry-user': auth.user, 'registry-token': auth.token,
    'apply.sh': typeof __DK_SCRIPT__ === 'undefined'
      ? readFileSync(resolve(dirname(process.argv[1]), '../scripts/remote-compose-deploy.sh'), 'utf8')
      : __DK_SCRIPT__,
  }
}

export function sshCommand(config, host, tmp) {
  assert(/^[\da-zA-Z][\da-zA-Z.-]*$/.test(host), 'DEPLOY_HOST 需要 IPv4 地址或域名。')
  const { user, directory } = config.deploy
  // directory and user are validated before interpolation. The archive travels over SSH stdin.
  const remote = `set -eu; umask 077; mkdir -p '${directory}'; cd '${directory}'; ` +
    `d=$(mktemp -d "$PWD/.incoming.XXXXXXXX"); trap 'rm -rf -- "$d"' EXIT; ` +
    'cd "$d"; tar -xf -; bash ./apply.sh'
  return ['-T', '-i', join(tmp, 'key'), '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=15', '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=' + join(tmp, 'known_hosts'),
    user + '@' + host, remote]
}

function deploy(config, tmp, context) {
  const args = sshCommand(config, required('DEPLOY_HOST'), tmp)
  const privateKey = required('DEPLOY_SSH_PRIVATE_KEY').trim().replace(/\r/g, '')
  const hosts = required('DEPLOY_KNOWN_HOSTS').trim().replace(/\r/g, '')
  const images = fetchImages(config, tmp, context)
  const files = deploymentFiles(config, images, context.sha, context.auth, process.env)
  const write = (name, data) => writeFileSync(join(tmp, name), data, { mode: 0o600, flag: 'wx' })
  write('key', privateKey + '\n')
  write('known_hosts', hosts + '\n')
  for (const [name, value] of Object.entries(files)) write(name, value)
  const archive = run('tar', ['-cf', '-', '--', ...Object.keys(files)], { cwd: tmp, capture: true })
  run('ssh', args, { input: archive })
}

export function runCI(mode, config, root) {
  assert(['prepare', 'build', 'deploy'].includes(mode), '未知 CI 命令。')
  assert(process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_REF === 'refs/heads/main',
    '仅支持 GitHub Actions 在 main 上调用发布流程。')
  assert(release && release.revision === required('KIT_REVISION') && release.repository === required('KIT_REPOSITORY'),
    'CLI 与可复用工作流的发布来源不一致。')
  if (mode === 'prepare') {
    appendFileSync(required('GITHUB_OUTPUT'), `environment=${config.deploy.environment ?? ''}\n`)
    return
  }
  const event = mode === 'build' ? 'push' : 'workflow_dispatch'
  assert(required('GITHUB_EVENT_NAME') === event, `${mode} 只适用于 ${event}。`)
  const sha = required('GITHUB_SHA')
  assert(/^[a-f0-9]{40}$/.test(sha), '提交 SHA 无效。')
  const runner = required('RUNNER_TEMP')
  const context = {
    runner, sha, repository: required('GITHUB_REPOSITORY'), auth: credentials(config.registry, process.env),
  }
  const tmp = mkdtempSync(join(runner, 'deploy-kit-'))
  try {
    if (mode === 'build') build(config, root, tmp, context)
    else deploy(config, tmp, context)
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}
