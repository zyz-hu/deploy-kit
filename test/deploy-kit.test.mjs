import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/deploy-kit.mjs', import.meta.url))
const config = fileURLToPath(new URL('../examples/deploy.config.yaml', import.meta.url))

test('validates the example config', () => {
  const output = execFileSync(process.execPath, [cli, 'validate', config], { encoding: 'utf8' })
  assert.match(output, /^valid /)
})

test('prints immutable image tags from the commit SHA', () => {
  const output = execFileSync(process.execPath, [cli, 'image-tags', config], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_SHA: 'abc123' },
  })
  assert.deepEqual(output.trim().split('\n'), [
    'ghcr.io/example-owner/example-service/api:abc123',
    'ghcr.io/example-owner/example-service/web:abc123',
  ])
})

test('initializes a minimal project with defaults', () => {
  const directory = mkdtempSync(join(tmpdir(), 'deploy-kit-'))
  try {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'sample-app' }))
    execFileSync(process.execPath, [cli, 'init', directory, '--repository=acme/deploy-kit'], { encoding: 'utf8' })
    const config = readFileSync(join(directory, 'deploy.yaml'), 'utf8')
    const workflow = readFileSync(join(directory, '.github/workflows/deploy-kit.yml'), 'utf8')
    const compose = readFileSync(join(directory, 'deploy/compose.production.yml'), 'utf8')
    const dockerfile = readFileSync(join(directory, 'deploy/docker/api.Dockerfile'), 'utf8')
    const envExample = readFileSync(join(directory, 'deploy/.env.production.example'), 'utf8')
    assert.match(config, /project: sample-app/)
    assert.match(config, /preset: node-pnpm/)
    assert.match(workflow, /acme\/deploy-kit/)
    assert.match(workflow, /remote-compose-deploy\.sh/)
    assert.match(workflow, /needs\.prepare\.outputs\.health/)
    assert.match(compose, /image: \$\{REGISTRY/) 
    assert.match(dockerfile, /pnpm build/)
    assert.match(envExample, /NODE_ENV=production/)
    const output = execFileSync(process.execPath, [cli, 'validate', join(directory, 'deploy.yaml')], { encoding: 'utf8' })
    assert.match(output, /^valid /)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
