import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import Ajv from 'ajv'
import { parse, stringify } from 'yaml'
import schema from '../schemas/deploy.config.schema.json' with { type: 'json' }
import { isPnpm, manifest, projectName } from './detect.mjs'

const check = new Ajv({ allErrors: true, ownProperties: true }).compile(schema)
const reserved = new Set(['postgres', 'redis', 'migration', 'constructor', 'prototype'])
const envString = (env, key) => env[key] || undefined

export function assert(ok, message) {
  if (!ok) throw new Error(message)
}

function safeFile(root, path, isDir = false) {
  assert(!isAbsolute(path) && !/^[A-Za-z]:|[\\\x00-\x1f]|(^|\/)\.\.(\/|$)|^-/.test(path),
    `请使用项目内的相对路径和正斜杠：${path}`)
  const full = resolve(root, path)
  assert(existsSync(full), `找不到 ${path}，请检查构建目录和 Dockerfile。`)
  const rel = relative(realpathSync(root), realpathSync(full))
  assert(!isAbsolute(rel) && !/^\.\.(?:[\\/]|$)/.test(rel), `文件超出项目范围：${path}`)
  assert(isDir ? statSync(full).isDirectory() : statSync(full).isFile(), `路径类型错误：${path}`)
  return path
}

function verifyProbe(probe) {
  let url
  try { url = new URL(probe.url) } catch { /* rejected below */ }
  assert(url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !/[\s\x00-\x1f]/.test(probe.url),
  '健康检查必须是宿主机本地的 HTTP(S) 地址，或使用服务的 /路径。')
  return { ...probe, url: url.href }
}

function resolveImages(raw, services, root, preset) {
  if (raw.images) {
    const names = raw.images.map(image => image.service)
    assert(names.length === Object.keys(services).length && Object.keys(services).every(name => names.includes(name)),
      'images 必须与 services 一一对应。')
  }
  return (raw.images ?? Object.keys(services).map(service => ({ service, ...services[service] }))).map(image => {
    const service = image.service
    const context = safeFile(root, image.context ?? '.', true)
    const defaults = [`deploy/docker/${service}.Dockerfile`, context === '.' ? 'Dockerfile' : context + '/Dockerfile']
    const file = image.dockerfile ?? defaults.find(path => existsSync(join(root, path)))
    if (file) return { service, context, dockerfile: safeFile(root, file) }
    assert(preset === 'node-pnpm', `${service} 找不到 Dockerfile，请在 services.${service}.dockerfile 指定文件。`)
    const cwd = join(root, context)
    const pkg = manifest(cwd)
    assert(pkg?.scripts?.start && existsSync(join(cwd, 'pnpm-lock.yaml')),
      `${service} 的自动构建需要 scripts.start 和 pnpm-lock.yaml。复杂项目请提供自己的 Dockerfile。`)
    const manager = pkg.packageManager ?? 'pnpm@12.5.1'
    assert(/^pnpm@\d+\.\d+\.\d+(?:\+sha\d+\.[a-f0-9]+)?$/.test(manager), '请在 packageManager 指定固定的 pnpm 版本。')
    return { service, context, dockerfile: null, node: { manager: manager.split('+')[0], build: Boolean(pkg.scripts.build) } }
  })
}

function diagnostics(errors) {
  const types = { object: '对象', array: '列表', integer: '整数', boolean: '布尔值', string: '字符串' }
  const messages = new Set()
  for (const e of errors) {
    if (['oneOf', 'propertyNames'].includes(e.keyword)) continue
    // Do not tell someone to switch to the other oneOf shape because of one bad key.
    if (e.keyword === 'type' && errors.some(other => other.instancePath.startsWith(e.instancePath + '/') ||
      (other.instancePath === e.instancePath && !['type', 'oneOf'].includes(other.keyword)))) continue
    const key = e.params.additionalProperty ?? e.params.missingProperty ?? e.propertyName
    const field = [...e.instancePath.split('/'), key].filter(Boolean).join('.') || 'deploy.yaml'
    const message = {
      required: '缺少必填字段', additionalProperties: '不支持该字段，请检查拼写',
      type: '应为' + types[e.params.type], minLength: '不能为空', minItems: '列表不能为空',
      minProperties: '至少需要一个服务', uniqueItems: '不能重复', enum: '可选值为 ' + e.params.allowedValues?.join('、'),
      const: '仅支持 ' + e.params.allowedValue, pattern: '格式应符合 ' + e.params.pattern,
      minimum: '不能小于 ' + e.params.limit, maximum: '不能超过 ' + e.params.limit,
    }[e.keyword] ?? e.message
    messages.add(`${field} ${message}`)
  }
  return [...messages].slice(0, 6).join('\n') || '配置格式错误。'
}

export function resolveConfig(raw, root, env = process.env) {
  if (!check(raw)) throw new Error(diagnostics(check.errors))
  const project = raw.project ?? projectName(root)
  assert(/^[a-z0-9][a-z0-9_-]{0,62}$/.test(project), '请在 project 填写有效的项目英文名。')
  const services = Array.isArray(raw.services) ? Object.fromEntries(raw.services.map(name => [name, {}])) : raw.services
  const names = Object.keys(services)
  const occupied = new Set()
  const checks = []
  for (const [name, service] of Object.entries(services)) {
    assert(!reserved.has(name), `服务名称 ${name} 由工具保留。`)
    assert(!service.bind || service.port, `${name} 指定 bind 时也必须提供容器 port。`)
    assert(!service.hostPort || service.port, `${name} 指定 hostPort 时也必须提供容器 port。`)
    const port = service.hostPort ?? service.port
    if (port) {
      assert(!occupied.has(port), `宿主机端口 ${port} 重复，请修改 ${name}.hostPort。`)
      occupied.add(port)
    }
    if (typeof service.health === 'string') {
      assert(port && !service.health.startsWith('//'), `${name}.health 需要有效路径和 port。`)
      checks.push({ name, url: `http://127.0.0.1:${port}${service.health}` })
    } else if (service.health) checks.push({ name, ...service.health })
  }
  const preset = raw.preset ?? (isPnpm(root) ? 'node-pnpm' : 'compose')
  const images = resolveImages(raw, services, root, preset)
  const registry = envString(env, 'DEPLOY_REGISTRY') ?? raw.registry ??
    'ghcr.io/' + (env.GITHUB_REPOSITORY || 'local/' + project).toLowerCase()
  assert(/^[a-z0-9][a-z0-9.-]*(?::[0-9]{1,5})?(?:\/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)+$/.test(registry),
    'registry 格式错误，请填写小写镜像前缀，如 ghcr.io/owner/project。')
  const deploy = {
    ...raw.deploy,
    user: envString(env, 'DEPLOY_USER') ?? raw.deploy?.user ?? 'deploy',
    directory: envString(env, 'DEPLOY_DIRECTORY') ?? raw.deploy?.directory ?? '/opt/' + project,
  }
  assert(/^[a-z_][a-z0-9_-]{0,31}$/.test(deploy.user), 'deploy.user 需要合法的 Linux 用户名。')
  assert(/^\/[a-zA-Z0-9_-][a-zA-Z0-9._-]*(\/[a-zA-Z0-9_-][a-zA-Z0-9._-]*)+$/.test(deploy.directory),
    'deploy.directory 需要专用绝对路径，例如 /opt/my-api。')
  const pg = raw.dependencies?.postgres
  const dependencies = {
    postgres: pg ? { user: 'app', database: 'app', ...(pg === true ? {} : pg) } : false,
    redis: raw.dependencies?.redis ?? false,
  }
  let migration
  if (raw.migration) {
    const service = raw.migration.service ?? (names.includes('api') ? 'api' : names.length === 1 ? names[0] : null)
    assert(names.includes(service), '请用 migration.service 指定一个现有服务。')
    const command = raw.migration.command
    assert(!JSON.stringify(command).includes('\\u0000'), '迁移命令不能含空字符。')
    migration = { service, command }
  }
  return {
    version: 1, project, preset, registry, deploy, services, images, dependencies,
    ...(migration && { migration }), health: (raw.health ?? checks).map(verifyProbe),
  }
}

export function readProject(path = 'deploy.yaml', env = process.env) {
  path = resolve(path)
  assert(existsSync(path), `找不到 ${path}，请在项目根目录执行 deploy-kit init。`)
  let raw
  try { raw = parse(readFileSync(path, 'utf8'), { maxAliasCount: 20, prettyErrors: false }) }
  catch (err) { throw new Error(`${path} 无法解析：${err.message}`) }
  return { root: dirname(path), path, config: resolveConfig(raw, dirname(path), env) }
}

export function tagFor(config, service, sha = process.env.GITHUB_SHA || 'local') {
  assert(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(sha), '镜像标签无效。')
  return `${config.registry}/${service}:${sha}`
}

export const yaml = data => stringify(data, { lineWidth: 0, aliasDuplicateObjects: false })
