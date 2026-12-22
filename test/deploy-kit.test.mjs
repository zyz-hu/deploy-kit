import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/deploy-kit.mjs', import.meta.url))
const config = fileURLToPath(new URL('../examples/deploy.config.json', import.meta.url))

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
