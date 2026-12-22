#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { basename, dirname, resolve } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

const DEFAULT_CONFIG_FILE = 'deploy.yaml'
const DEFAULTS = {
  version: 1,
  preset: 'compose',
  composeFile: 'deploy/compose.production.yml',
  deploy: { user: 'deploy' },
}

const [, , command = 'help', ...argumentsList] = process.argv

function fail(message) {
  console.error(`deploy-kit: ${message}`)
  process.exitCode = 1
}

function readConfig(file) {
  const path = resolve(file || DEFAULT_CONFIG_FILE)
  if (!existsSync(path)) throw new Error(`config file not found: ${path}`)
  try {
    const content = readFileSync(path, 'utf8')
    const config = path.endsWith('.json') ? JSON.parse(content) : parseYaml(content)
    return { path, config }
  } catch (error) {
    throw new Error(`invalid YAML or JSON in ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function mergeObjects(base, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return override ?? base
  const output = { ...(base && typeof base === 'object' && !Array.isArray(base) ? base : {}) }
  for (const [key, value] of Object.entries(override)) {
    const current = output[key]
    output[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? mergeObjects(current, value)
      : value
  }
  return output
}

function presetDefaults(preset) {
  if (preset === 'node-pnpm') {
    return {
      composeFile: 'deploy/compose.production.yml',
      build: { packageManager: 'pnpm' },
      deploy: { user: 'deploy' },
    }
  }
  return {}
}

function serviceMap(services) {
  if (Array.isArray(services)) return Object.fromEntries(services.map((service) => [service, {}]))
  if (services && typeof services === 'object') return services
  return {}
}

function repositoryRegistry(project, configuredRegistry) {
  if (configuredRegistry) return configuredRegistry
  if (process.env.GITHUB_REPOSITORY) return `ghcr.io/${process.env.GITHUB_REPOSITORY.toLowerCase()}`
  return `ghcr.io/local/${project}`
}

function resolveConfig(raw) {
  const project = raw?.project || basename(process.cwd())
  const preset = raw?.preset || DEFAULTS.preset
  const merged = mergeObjects(mergeObjects(DEFAULTS, presetDefaults(preset)), raw || {})
  const services = serviceMap(merged.services)
  const images = Array.isArray(merged.images) && merged.images.length > 0
    ? merged.images
    : Object.entries(services).map(([service, options]) => ({
      service,
      context: options.context || '.',
      dockerfile: options.dockerfile || `deploy/docker/${service}.Dockerfile`,
    }))
  const health = Array.isArray(merged.health) && merged.health.length > 0
    ? merged.health
    : Object.entries(services).flatMap(([service, options]) => {
      if (!options.health) return []
      if (typeof options.health === 'string') {
        const port = options.port || 4000
        return [{ name: service, url: `http://127.0.0.1:${port}${options.health}` }]
      }
      return [options.health]
    })

  const envOverrides = {
    ...(process.env.DEPLOY_REGISTRY ? { registry: process.env.DEPLOY_REGISTRY } : {}),
    deploy: {
      ...(process.env.DEPLOY_USER ? { user: process.env.DEPLOY_USER } : {}),
      ...(process.env.DEPLOY_DIRECTORY ? { directory: process.env.DEPLOY_DIRECTORY } : {}),
    },
  }

  return {
    ...merged,
    version: merged.version || 1,
    project,
    preset,
    registry: repositoryRegistry(project, merged.registry),
    composeFile: merged.composeFile || DEFAULTS.composeFile,
    services,
    images,
    health,
    deploy: {
      user: 'deploy',
      directory: `/opt/${project}`,
      ...(merged.deploy || {}),
      ...envOverrides.deploy,
    },
    ...(envOverrides.registry ? { registry: envOverrides.registry } : {}),
  }
}

function validate(config) {
  const errors = []
  if (!config || typeof config !== 'object' || Array.isArray(config)) errors.push('config must be an object')
  if (!config.project || typeof config.project !== 'string') errors.push('project must be a non-empty string')
  if (!config.composeFile || typeof config.composeFile !== 'string') errors.push('composeFile must be a non-empty string')
  if (!config.registry || typeof config.registry !== 'string') errors.push('registry must be a non-empty string')
  if (!config.services || typeof config.services !== 'object' || Array.isArray(config.services) || Object.keys(config.services).length === 0) {
    errors.push('services must contain at least one service')
  }
  if (!Array.isArray(config.images) || config.images.length === 0) errors.push('images must contain at least one service image')
  if (Array.isArray(config.images)) {
    for (const [index, image] of config.images.entries()) {
      if (!image || typeof image.service !== 'string' || typeof image.context !== 'string' || typeof image.dockerfile !== 'string') {
        errors.push(`images[${index}] requires service, context and dockerfile strings`)
      }
    }
  }
  if (config.health !== undefined && !Array.isArray(config.health)) errors.push('health must be an array when configured')
  if (Array.isArray(config.health)) {
    for (const [index, check] of config.health.entries()) {
      if (!check || typeof check.url !== 'string') errors.push(`health[${index}].url must be a string`)
    }
  }
  if (config.migration !== undefined && (typeof config.migration !== 'object' || typeof config.migration.command !== 'string')) {
    errors.push('migration.command must be a string when migration is configured')
  }
  return errors
}

function getConfigArgument() {
  if (command === 'config') return argumentsList[1] || DEFAULT_CONFIG_FILE
  return argumentsList[0] || DEFAULT_CONFIG_FILE
}

function loadResolvedConfig(file) {
  const loaded = readConfig(file)
  return { ...loaded, config: resolveConfig(loaded.config) }
}

function printHelp() {
  console.log(`Usage:
  deploy-kit init [directory] [--repository=owner/deploy-kit] [--ref=main] [--force] [--scaffold]
  deploy-kit validate [deploy.yaml]
  deploy-kit image-tags [deploy.yaml]
  deploy-kit config show [deploy.yaml]
  deploy-kit config json [deploy.yaml]
  deploy-kit doctor`)
}

function projectWorkflow(repository, ref) {
  return `name: deploy-kit

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  packages: write

jobs:
  prepare:
    runs-on: ubuntu-latest
    outputs:
      images: \${{ steps.config.outputs.images }}
      registry: \${{ steps.config.outputs.registry }}
      compose: \${{ steps.config.outputs.compose }}
      health: \${{ steps.config.outputs.health }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with:
          repository: \${{ vars.DEPLOY_KIT_REPOSITORY || '${repository}' }}
          ref: \${{ vars.DEPLOY_KIT_REF || '${ref}' }}
          path: .deploy-kit
          token: \${{ secrets.DEPLOY_KIT_TOKEN || github.token }}
      - id: config
        shell: bash
        run: |
          node .deploy-kit/bin/deploy-kit.mjs config json deploy.yaml > "$RUNNER_TEMP/effective.json"
          echo "images=$(jq -c '.images' "$RUNNER_TEMP/effective.json")" >> "$GITHUB_OUTPUT"
          echo "registry=$(jq -r '.registry' "$RUNNER_TEMP/effective.json")" >> "$GITHUB_OUTPUT"
          echo "compose=$(jq -r '.composeFile' "$RUNNER_TEMP/effective.json")" >> "$GITHUB_OUTPUT"
          echo "health=$(jq -r '.health[0].url // empty' "$RUNNER_TEMP/effective.json")" >> "$GITHUB_OUTPUT"

  build:
    needs: prepare
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        image: \${{ fromJSON(needs.prepare.outputs.images) }}
    steps:
      - uses: actions/checkout@v4
      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: \${{ github.actor }}
          password: \${{ secrets.GITHUB_TOKEN }}
      - uses: docker/setup-buildx-action@v3
      - uses: docker/build-push-action@v6
        with:
          context: \${{ matrix.image.context }}
          file: \${{ matrix.image.dockerfile }}
          push: true
          tags: \${{ needs.prepare.outputs.registry }}/\${{ matrix.image.service }}:\${{ github.sha }}
          cache-from: type=gha,scope=\${{ matrix.image.service }}
          cache-to: type=gha,mode=max,scope=\${{ matrix.image.service }}

  deploy:
    if: \${{ github.event_name == 'workflow_dispatch' }}
    needs: [prepare, build]
    runs-on: ubuntu-latest
    environment: production
    steps:
      - uses: actions/checkout@v4
      - uses: actions/checkout@v4
        with:
          repository: \${{ vars.DEPLOY_KIT_REPOSITORY || '${repository}' }}
          ref: \${{ vars.DEPLOY_KIT_REF || '${ref}' }}
          path: .deploy-kit
          token: \${{ secrets.DEPLOY_KIT_TOKEN || github.token }}
      - name: Prepare deployment files
        shell: bash
        env:
          DEPLOY_RUNTIME_ENV: \${{ secrets.DEPLOY_RUNTIME_ENV }}
          DEPLOY_KNOWN_HOSTS: \${{ secrets.DEPLOY_KNOWN_HOSTS }}
        run: |
          test -n "$DEPLOY_RUNTIME_ENV"
          test -n "$DEPLOY_KNOWN_HOSTS"
          printf '%s\\n' "$DEPLOY_RUNTIME_ENV" > "$RUNNER_TEMP/runtime.env"
          chmod 600 "$RUNNER_TEMP/runtime.env"
      - name: Deploy
        shell: bash
        env:
          DEPLOY_SSH_KEY: \${{ secrets.DEPLOY_SSH_PRIVATE_KEY }}
          DEPLOY_KNOWN_HOSTS: \${{ secrets.DEPLOY_KNOWN_HOSTS }}
          DEPLOY_REGISTRY_USERNAME: \${{ secrets.DEPLOY_REGISTRY_USERNAME }}
          DEPLOY_REGISTRY_TOKEN: \${{ secrets.DEPLOY_REGISTRY_TOKEN }}
        run: |
          test -n "$DEPLOY_SSH_KEY"
          test -n "$DEPLOY_REGISTRY_USERNAME"
          test -n "$DEPLOY_REGISTRY_TOKEN"
          bash .deploy-kit/scripts/remote-compose-deploy.sh \\
            '\${{ vars.DEPLOY_HOST }}' \\
            '\${{ vars.DEPLOY_USER || 'deploy' }}' \\
            '\${{ vars.DEPLOY_DIRECTORY || format('/opt/{0}', github.event.repository.name) }}' \\
            "\${{ needs.prepare.outputs.compose }}" \\
            "$RUNNER_TEMP/runtime.env" \\
            "\${{ needs.prepare.outputs.registry }}" \\
            "\${{ github.sha }}" \\
            "\${{ needs.prepare.outputs.health }}"
`
}

function writeIfMissing(path, content) {
  if (!existsSync(path)) writeFileSync(path, content)
}

function nodePnpmCompose() {
  return `services:
  api:
    image: \${REGISTRY:?REGISTRY is required}/api:\${IMAGE_TAG:?IMAGE_TAG is required}
    restart: unless-stopped
    env_file: .env
    ports:
      - "4000:4000"
`
}

function nodePnpmDockerfile() {
  return `FROM node:20-alpine

WORKDIR /app
RUN corepack enable
COPY . .
RUN if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile; else pnpm install; fi
RUN pnpm build

ENV NODE_ENV=production
EXPOSE 4000
CMD ["pnpm", "start"]
`
}

function runtimeEnvExample(project) {
  return `# Copy the required values into the GitHub Environment secret DEPLOY_RUNTIME_ENV.
# Add the variables required by ${project} below.
# Keep this file free of real credentials.
NODE_ENV=production
`
}

function initProject() {
  const directory = resolve(argumentsList.find((value) => !value.startsWith('--')) || '.')
  const repositoryFlag = argumentsList.find((value) => value.startsWith('--repository='))
  const repository = repositoryFlag ? repositoryFlag.slice('--repository='.length) : 'YOUR_ORG/deploy-kit'
  const packagePath = resolve(directory, 'package.json')
  let project = basename(directory)
  if (existsSync(packagePath)) {
    try { project = JSON.parse(readFileSync(packagePath, 'utf8')).name || project } catch { /* use directory name */ }
  }
  const configPath = resolve(directory, DEFAULT_CONFIG_FILE)
  if (existsSync(configPath) && !argumentsList.includes('--force')) throw new Error(`${DEFAULT_CONFIG_FILE} already exists, use --force to replace it`)
  mkdirSync(directory, { recursive: true })
  writeFileSync(configPath, stringifyYaml({
    version: 1,
    preset: 'node-pnpm',
    project,
    services: { api: { port: 4000, health: '/health' } },
  }))
  const deployDirectory = resolve(directory, 'deploy')
  const dockerDirectory = resolve(deployDirectory, 'docker')
  mkdirSync(dockerDirectory, { recursive: true })
  if (argumentsList.includes('--scaffold') || !existsSync(resolve(deployDirectory, 'compose.production.yml'))) {
    writeIfMissing(resolve(deployDirectory, 'compose.production.yml'), nodePnpmCompose())
  }
  if (argumentsList.includes('--scaffold') || !existsSync(resolve(dockerDirectory, 'api.Dockerfile'))) {
    writeIfMissing(resolve(dockerDirectory, 'api.Dockerfile'), nodePnpmDockerfile())
  }
  writeIfMissing(resolve(deployDirectory, '.env.production.example'), runtimeEnvExample(project))
  const workflowDirectory = resolve(directory, '.github/workflows')
  mkdirSync(workflowDirectory, { recursive: true })
  const refFlag = argumentsList.find((value) => value.startsWith('--ref='))
  const ref = refFlag ? refFlag.slice('--ref='.length) : 'main'
  writeFileSync(resolve(workflowDirectory, 'deploy-kit.yml'), projectWorkflow(repository, ref))
  console.log(`initialized ${directory}`)
  console.log(`edit ${configPath} before the first deployment`)
}

function main() {
  if (command === 'help' || command === '--help') return printHelp()
  if (command === 'init') return initProject()
  if (command === 'doctor') {
    for (const args of [['--version'], ['compose', 'version']]) {
      const result = spawnSync('docker', args, { encoding: 'utf8' })
      if (result.status !== 0) throw new Error(`docker ${args.join(' ')} is unavailable`)
      process.stdout.write(result.stdout)
    }
    return
  }

  const { path, config } = loadResolvedConfig(getConfigArgument())
  const errors = validate(config)
  if (errors.length > 0) {
    for (const error of errors) console.error(`- ${error}`)
    process.exitCode = 1
    return
  }
  if (command === 'validate') {
    console.log(`valid ${path}`)
    return
  }
  if (command === 'image-tags') {
    const sha = process.env.GITHUB_SHA ?? 'local'
    for (const image of config.images) console.log(`${config.registry}/${image.service}:${sha}`)
    return
  }
  if (command === 'config') {
    const subcommand = argumentsList[0] || 'show'
    if (subcommand === 'show') console.log(stringifyYaml(config))
    else if (subcommand === 'json') console.log(JSON.stringify(config))
    else throw new Error(`unknown config command: ${subcommand}`)
    return
  }
  fail(`unknown command: ${command}`)
}

try {
  main()
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}
