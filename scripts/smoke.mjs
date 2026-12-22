import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pkg from '../package.json' with { type: 'json' }
const { version } = pkg

const windows = process.platform === 'win32'
const asset = resolve('dist', `deploy-kit-v${version}-${windows ? 'windows-x64.zip' : 'linux-x64.tar.gz'}`)
const checksum = readFileSync(asset + '.sha256', 'utf8').split(' ')[0]
assert.equal(createHash('sha256').update(readFileSync(asset)).digest('hex'), checksum)
const { release } = JSON.parse(readFileSync('dist/build.json', 'utf8'))
const base = mkdtempSync(join(tmpdir(), 'deploy kit smoke-'))
try {
  const bin = join(base, 'tools')
  const cwd = join(base, 'My Go Service')
  mkdirSync(bin)
  mkdirSync(cwd)
  execFileSync('tar', ['-xf', asset, '-C', bin])
  const env = { PATH: bin, ...(windows && { SystemRoot: process.env.SystemRoot, PATHEXT: '.EXE;.CMD' }) }
  const cli = (...args) => execFileSync(windows ? 'deploy-kit.exe' : 'deploy-kit', args, { env, cwd, encoding: 'utf8' })
  const file = path => join(cwd, path)
  assert.equal(cli('--version').trim(), version)
  const usage = cli('--help')
  assert.match(usage, /deploy-kit init/)
  if (release) {
    assert(usage.includes(`https://github.com/${release.repository}/blob/${release.revision}/docs/guide.md`))
    assert(usage.includes(`https://github.com/${release.repository}/issues`))
  } else {
    for (const url of usage.match(/file:\/\/[^\s]+/g)) assert(existsSync(fileURLToPath(url)))
  }
  for (const cmd of ['init', 'validate', 'plan', 'doctor', 'config', 'image-tags', 'upgrade']) {
    assert.match(cli(cmd, '--help'), /用法/)
  }
  assert(!existsSync(file('deploy.yaml')))
  writeFileSync(file('Dockerfile'), 'FROM golang:alpine AS builder\nEXPOSE 80\nFROM scratch\nEXPOSE 9090/tcp\n')
  assert.match(cli('init'), /校验通过/)
  assert.match(cli('init'), /配置未变/)
  assert.match(cli('validate'), /valid /)
  assert.match(cli('plan'), /127\.0\.0\.1:9090/)
  assert.match(cli('config', 'compose'), /my-go-service/)
  assert.equal(JSON.parse(cli('config', 'json')).services.api.port, 9090)
  if (release) assert(readFileSync(file('.github/workflows/deploy-kit.yml'), 'utf8').includes('@' + release.revision))
  assert.equal(cli('upgrade').includes('校验通过'), true)
  console.log('Verified archive, CLI-only PATH, help links, init, validation, plan and version lock on ' + process.platform)
} finally {
  rmSync(base, { recursive: true, force: true })
}
