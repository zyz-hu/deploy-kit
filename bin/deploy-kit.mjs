#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'

const [, , command = 'help', configArgument = 'deploy.config.yaml'] = process.argv

function fail(message) {
  console.error(`deploy-kit: ${message}`)
  process.exitCode = 1
}

function loadConfig(file) {
  const path = resolve(file)
  if (!existsSync(path)) throw new Error(`config file not found: ${path}`)
  let config
  try {
    const content = readFileSync(path, 'utf8')
    config = path.endsWith('.json') ? JSON.parse(content) : parseYaml(content)
  } catch (error) {
    throw new Error(`invalid YAML or JSON in ${path}: ${error.message}`)
  }
  return { path, config }
}

function validate(config) {
  const errors = []
  if (!config || typeof config !== 'object' || Array.isArray(config)) errors.push('config must be an object')
  if (!config.project || typeof config.project !== 'string') errors.push('project must be a non-empty string')
  if (!config.composeFile || typeof config.composeFile !== 'string') errors.push('composeFile must be a non-empty string')
  if (!config.registry || typeof config.registry !== 'string') errors.push('registry must be a non-empty string')
  if (!Array.isArray(config.services) || config.services.length === 0) errors.push('services must contain at least one service')
  if (Array.isArray(config.services) && config.services.some((service) => typeof service !== 'string' || service.length === 0)) {
    errors.push('services must contain only non-empty strings')
  }
  if (config.images !== undefined) {
    if (!Array.isArray(config.images) || config.images.length === 0) errors.push('images must contain at least one image')
    if (Array.isArray(config.images)) {
      for (const [index, image] of config.images.entries()) {
        if (!image || typeof image.service !== 'string' || typeof image.context !== 'string' || typeof image.dockerfile !== 'string') {
          errors.push(`images[${index}] requires service, context and dockerfile strings`)
        }
      }
    }
  }
  if (config.migration !== undefined && (typeof config.migration !== 'object' || typeof config.migration.command !== 'string')) {
    errors.push('migration.command must be a string when migration is configured')
  }
  if (!Array.isArray(config.health) || config.health.length === 0) errors.push('health must contain at least one check')
  if (Array.isArray(config.health)) {
    for (const [index, check] of config.health.entries()) {
      if (!check || typeof check.url !== 'string') errors.push(`health[${index}].url must be a string`)
    }
  }
  return errors
}

function main() {
  if (command === 'help' || command === '--help') {
    console.log('Usage: deploy-kit <doctor|validate|image-tags> [deploy.config.json]')
    return
  }

  if (command === 'doctor') {
    for (const args of [['--version'], ['compose', 'version']]) {
      const result = spawnSync('docker', args, { encoding: 'utf8' })
      if (result.status !== 0) throw new Error(`docker ${args.join(' ')} is unavailable`)
      process.stdout.write(result.stdout)
    }
    return
  }

  const { path, config } = loadConfig(configArgument)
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
    for (const service of config.services) console.log(`${config.registry}/${service}:${sha}`)
    return
  }

  fail(`unknown command: ${command}`)
}

try {
  main()
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}
