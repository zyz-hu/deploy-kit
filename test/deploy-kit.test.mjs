import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { buildFile, credentials, deploymentFiles, sshCommand, verifyManifest } from '../src/ci.mjs'
import { renderCompose } from '../src/compose.mjs'
import { readProject, resolveConfig } from '../src/config.mjs'
import { configure, projectWorkflow, verifyLock, version } from '../src/project.mjs'

const cli = fileURLToPath(new URL('../bin/deploy-kit.mjs', import.meta.url))
const sha = '0123456789'.repeat(4)
const pin = ['--repository=acme/deploy-kit', '--ref=' + sha]
const source = { repository: 'acme/deploy-kit', revision: sha, version }
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DEPLOY_|GITHUB_)/.test(k)))

function fixture(t, files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deploy-kit-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = file => join(root, file)
  const write = (file, text) => {
    mkdirSync(dirname(path(file)), { recursive: true })
    writeFileSync(path(file), text)
  }
  for (const [file, value] of Object.entries(files)) write(file, value)
  const read = file => readFileSync(path(file), 'utf8')
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
    cwd: root, encoding: 'utf8', env: { ...env, CI: 'true' }, timeout: 15000,
  })
  const ok = (...args) => {
    const result = run(...args)
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
  return { root, path, read, write, run, ok }
}

test('help and version work outside a project and never initialize it', t => {
  const { ok, run, path } = fixture(t)
  assert.match(ok('--help'), /文档.*guide.md/)
  assert.match(ok('help', 'quickstart'), /DEPLOY_HOST/)
  assert.match(ok('init', '--help'), /--no-port/)
  assert.match(ok('config', 'show', '-h'), /YAML/)
  assert.equal(ok('-v').trim(), version)
  assert.equal(run('unknown').status, 1)
  assert(!existsSync(path('deploy.yaml')))
})

test('init detects the final Docker stage and preserves config on repeat', async t => {
  const { root, ok, read, write, path } = fixture(t, {
    'package.json': '{"name":"@acme/My.App"}',
    Dockerfile: 'FROM golang AS compiler\nEXPOSE 3000\nFROM scratch\nEXPOSE 53/udp 8181/tcp\n',
  })
  assert.match(ok('init'), /通过/)
  assert.deepEqual(parse(read('deploy.yaml')), { project: 'my-app', services: { api: { port: 8181 } } })
  const text = '# comment\n' + read('deploy.yaml')
  write('deploy.yaml', text)
  assert.match(await configure(root, {}), /配置未变/)
  assert.equal(read('deploy.yaml'), text)
  assert.equal(verifyLock(root).version, version)
  assert(!existsSync(path('.github/workflows/deploy-kit.yml')))
  assert.match(ok('plan'), /127.0.0.1:8181/)
  assert.match(ok('validate'), /^valid /)
  assert.match(ok('image-tags'), /ghcr.io\/local\/my-app\/api:local/)
})

test('ambiguous ports are never guessed and workers need no published port', t => {
  const { path, ok, run } = fixture(t, { Dockerfile: 'FROM eclipse-temurin:17-jdk\nEXPOSE 8080 8443' })
  assert.match(run('init').stderr, /--port/)
  assert.match(run('init', '--port=70000').stderr, /65535/)
  assert(!existsSync(path('deploy.yaml')))
  ok('init', '--no-port')
  const compose = parse(ok('config', 'compose'))
  assert.equal(compose.services.api.ports, undefined)
  assert.equal(compose.services.migration, undefined)
})

test('existing multi-service Dockerfiles and directory names are detected', async t => {
  const { root, read } = fixture(t, {
    'apps/front/Dockerfile': 'FROM nginx\nEXPOSE 80',
    'apps/back/Dockerfile': 'FROM rust\nEXPOSE 8080',
  })
  await configure(root, {})
  const raw = parse(read('deploy.yaml'))
  assert.equal(raw.services.front.context, 'apps/front')
  assert.equal(raw.services.back.dockerfile, 'apps/back/Dockerfile')
  assert.equal(raw.services.back.port, 8080)
})

test('node-pnpm uses locked dependencies, custom ignore rules, and optional build step', async t => {
  const { root, path, read } = fixture(t, {
    'package.json': JSON.stringify({ name: 'site', packageManager: 'pnpm@12.5.1', scripts: { start: 'next start', build: 'next build' } }),
    'pnpm-lock.yaml': 'lockfileVersion: "9.0"',
    '.dockerignore': 'fixtures/\n',
  })
  await configure(root, {})
  const { config } = readProject(path('deploy.yaml'), {})
  assert.equal(config.preset, 'node-pnpm')
  assert.equal(config.services.api.port, 3000)
  assert.equal(config.images[0].dockerfile, null)
  buildFile(config.images[0], root, root)
  assert.match(read('api.Dockerfile'), /--frozen-lockfile\nRUN pnpm run build/)
  assert.match(read('api.Dockerfile.dockerignore'), /fixtures\/[\s\S]*\*\*\/\.env/)
  assert.equal(parse(renderCompose(config)).services.api.environment.PORT, '3000')
})

test('project overrides and environment are applied in order without exposing secrets', t => {
  const { root } = fixture(t, { 'Dockerfile.custom': 'FROM scratch' })
  const raw = {
    project: 'my-app', services: { api: { dockerfile: 'Dockerfile.custom', port: 8000, hostPort: 8900, health: '/health' } },
    registry: 'ghcr.io/owner/demo', deploy: { user: 'app', directory: '/srv/app' },
  }
  const a = resolveConfig(raw, root, {})
  assert.equal(a.deploy.user, 'app')
  assert.equal(a.registry, raw.registry)
  assert.equal(a.health[0].url, 'http://127.0.0.1:8900/health')
  const b = resolveConfig({ ...raw, health: [] }, root, {
    DEPLOY_USER: 'ops', DEPLOY_DIRECTORY: '/srv/overridden', DEPLOY_REGISTRY: 'registry.test/user/service',
    DEPLOY_RUNTIME_ENV: 'never-show', GH_TOKEN: 'never-show',
  })
  assert.deepEqual(b.deploy, { user: 'ops', directory: '/srv/overridden' })
  assert.deepEqual(b.health, [])
  assert.equal(b.registry, 'registry.test/user/service')
  assert(!JSON.stringify(b).includes('never-show'))
  assert.equal(resolveConfig({ ...raw, registry: undefined }, root, { GITHUB_REPOSITORY: 'Acme/Testing' }).registry, 'ghcr.io/acme/testing')
})

test('unsafe or invalid config fails validation before writing anything', async t => {
  const { root, write, path } = fixture(t, { Dockerfile: 'FROM scratch' })
  const config = { services: { api: { port: 4000 } } }
  for (const bad of [
    { version: 2 }, { preset: 'bad' }, { deply: {} }, { services: {} }, { services: { api: { port: -1 } } },
    { services: { api: { port: 4000 }, web: { port: 4000 } } },
    { services: { api: { health: '/health' } } }, { services: { migration: {} } },
    { services: { api: { dockerfile: '../Dockerfile' } } }, { services: { api: { dockerfile: 'missing' } } },
    { services: { web: { context: '/etc' } } }, { migration: { service: 'other', command: 'foo' } },
    { deploy: { directory: '/opt/../../tmp' } }, { deploy: { user: 'bad user' } },
    { deploy: { directory: "/opt/x'$(uname)" } }, { health: [{ url: 'http://example.com/health' }] },
    { registry: 'ghcr.io/foo\nbar' }, { dependencies: { postgres: 'yes' } },
  ]) assert.throws(() => resolveConfig({ ...config, ...bad }, root, {}), undefined, JSON.stringify(bad))
  write('deploy.yaml', 'services: { api: { port: 80, port: 81 } }')
  await assert.rejects(configure(root, {}), /无法解析/)
  assert(!existsSync(path('.deploy-kit.lock')))
})

test('diagnostics point to the bad field without echoing a value or alternate schema', t => {
  const { root } = fixture(t)
  assert.throws(() => resolveConfig({ services: { api: { pirt: 'private-value' } } }, root),
    { message: 'services.api.pirt 不支持该字段，请检查拼写' })
  assert.throws(() => resolveConfig({ services: { api: { port: -1 } } }, root),
    { message: 'services.api.port 不能小于 1' })
})

test('compose keeps both data volumes, runs migration outside up, and limits frontend env', t => {
  const { root } = fixture(t, { Dockerfile: 'FROM scratch' })
  const config = resolveConfig({
    services: { api: { port: 4000, health: '/health' }, web: { port: 3000, health: '/', runtimeEnv: false } },
    dependencies: { postgres: { user: 'ai_relay', database: 'ai_relay' }, redis: true },
    migration: { command: 'pnpm db:migrate "$TENANT"' },
  }, root, {})
  const compose = parse(renderCompose(config))
  assert.equal(compose.services.postgres.environment.POSTGRES_DB, 'ai_relay')
  assert.equal(compose.services.postgres.ports, undefined)
  assert.equal(compose.services.redis.ports, undefined)
  assert.deepEqual(Object.keys(compose.volumes), ['postgres-data', 'redis-data'])
  assert.equal(compose.services.web.env_file, undefined)
  assert.deepEqual(compose.services.migration.profiles, ['deploy-kit-migration'])
  assert.equal(compose.services.api.image, compose.services.migration.image)
  assert.deepEqual(compose.services.migration.command, ['/bin/sh', '-ec', 'pnpm db:migrate "$$TENANT"'])
  assert.equal(config.health.length, 2)
})

test('only explicit upgrade changes locked release and preserves user files', t => {
  const { ok, read, write, run } = fixture(t, { Dockerfile: 'FROM scratch\nEXPOSE 9000' })
  const workflow = '.github/workflows/deploy-kit.yml'
  assert.match(run('init', '--repository=acme/deploy-kit', '--ref=main').stderr, /SHA/)
  ok('init', ...pin)
  const text = read('deploy.yaml')
  assert.equal(read(workflow), projectWorkflow(source))
  assert.equal(parse(read(workflow)).jobs.pipeline.uses, 'acme/deploy-kit/.github/workflows/deploy.yml@' + sha)
  assert.doesNotMatch(read(workflow), /checkout|node |DEPLOY_KIT_TOKEN|production|secrets: inherit/)
  assert.match(run('init', pin[0], '--ref=' + 'b'.repeat(40)).stderr, /upgrade/)
  ok('upgrade', pin[0], '--ref=' + 'b'.repeat(40))
  assert.equal(read('deploy.yaml'), text)
  assert(read(workflow).includes('@' + 'b'.repeat(40)))
  write(workflow, '# hand-edited')
  assert.match(run('upgrade', ...pin).stderr, /覆盖/)
  assert.equal(read(workflow), '# hand-edited')
})

test('offline init respects foreign workflow and lock mismatch', async t => {
  const { root, path, write } = fixture(t, { Dockerfile: 'FROM scratch\nEXPOSE 8080' })
  write('.github/workflows/deploy-kit.yml', 'name: custom')
  await assert.rejects(configure(root, {}), /覆盖/)
  assert(!existsSync(path('deploy.yaml')))
  write('.deploy-kit.lock', '{"version":"0.1.0"}')
  assert.throws(() => verifyLock(root), /upgrade/)
})

test('upgrade accepts a known previous template but never silently downgrades', async t => {
  const { root, read, write } = fixture(t, { Dockerfile: 'FROM scratch', 'deploy.yaml': 'services: [worker]\n' })
  const workflow = '.github/workflows/deploy-kit.yml'
  const previous = '# managed by a previous release\n'
  write(workflow, previous)
  write('.deploy-kit.lock', JSON.stringify({ ...source, version: '0.1.0',
    workflowHash: createHash('sha256').update(previous).digest('hex') }))
  const opts = { repository: source.repository, ref: source.revision }
  await configure(root, opts, true)
  assert.equal(read(workflow), projectWorkflow(source))
  write('.deploy-kit.lock', JSON.stringify({ ...source, version: '99.0.0' }))
  await assert.rejects(configure(root, opts, true), /降级/)
})

test('workflow events, artifacts and optional environment stay separate', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8'))
  const jobs = workflow.jobs
  assert.equal(workflow.env.KIT_VERSION, version)
  assert.match(jobs.build.if, /push/)
  assert.match(jobs.deploy.if, /workflow_dispatch/)
  assert.equal(jobs.deploy.environment, undefined)
  assert.equal(jobs.deploy.permissions.packages, 'read')
  assert.equal(jobs.build.permissions.packages, 'write')
  assert.match(jobs['protected-deploy'].environment, /outputs.environment/)
  assert.deepEqual(jobs.deploy.steps, jobs['protected-deploy'].steps)
  assert(!JSON.stringify(jobs.deploy).includes('ci build'))
  assert(!JSON.stringify(jobs.build).includes('SSH_PRIVATE_KEY'))
  assert.doesNotMatch(JSON.stringify(jobs), /ubuntu.*YOUR_ORG|\.deploy-kit\/bin/)
})

test('deploy requires the exact successful commit, repository, service and digest', t => {
  const { root } = fixture(t, { Dockerfile: 'FROM scratch' })
  const config = resolveConfig({ services: ['api'], project: 'app' }, root, { GITHUB_REPOSITORY: 'a/b' })
  const images = { api: 'ghcr.io/a/b/api@sha256:' + 'a'.repeat(64) }
  const manifest = { sha, version, repository: 'a/b', images }
  assert.deepEqual(verifyManifest(manifest, config, sha, 'a/b'), images)
  for (const bad of [{ repository: 'x/y' }, { sha: 'bad' }, { images: {} }, { images: { api: 'ghcr.io/a/b/api:latest' } }]) {
    assert.throws(() => verifyManifest({ ...manifest, ...bad }, config, sha, 'a/b'))
  }
  const auth = credentials(config.registry, { GITHUB_ACTOR: 'runner', GH_TOKEN: 'secret' })
  const files = deploymentFiles(config, images, sha, auth, {})
  assert.equal(files['.env'], '')
  assert.equal(files['registry-token'], 'secret')
  assert(!files['compose.yaml'].includes('secret'))
  assert.equal(parse(files['compose.yaml']).services.api.image, images.api)
  assert.throws(() => credentials('external.test/a', { GH_TOKEN: 'secret', GITHUB_ACTOR: 'user' }))
  assert.throws(() => deploymentFiles(config, images, sha, auth, { DEPLOY_RUNTIME_ENV: 'COMPOSE_PROFILES=deploy-kit-migration' }))
  assert.throws(() => sshCommand(config, '-oBad=1', root))
  const args = sshCommand(config, 'relay.test', '/tmp/job')
  assert(args.includes('StrictHostKeyChecking=yes'))
  assert(args.includes(join('/tmp/job', 'key')))
  assert(!args.join(' ').includes('secret'))
})
