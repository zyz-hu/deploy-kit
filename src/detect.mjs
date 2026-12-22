import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline/promises'

export function projectName(root) {
  const name = manifest(root)?.name
  const from = typeof name === 'string' ? name.split('/').pop() : basename(root)
  return from.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 63)
    .replace(/^[^a-z0-9]+|[-_]+$/g, '')
}

export function manifest(root) {
  const file = join(root, 'package.json')
  if (!existsSync(file)) return
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) }
  catch { throw new Error(`无法解析 ${file}，请检查 package.json。`) }
}

export function isPnpm(root) {
  return existsSync(join(root, 'pnpm-lock.yaml')) || manifest(root)?.packageManager?.startsWith('pnpm@') === true
}

export function exposedPorts(dockerfile) {
  // Only EXPOSE from the final stage describes the shipped container.
  const finalStage = dockerfile.replace(/\\\r?\n/g, ' ').split(/^\s*FROM\s+/im).pop()
  const ports = new Set()
  for (const [, line] of finalStage.matchAll(/^[ \t]*EXPOSE[ \t]+([^#\r\n]+)/gim)) {
    for (const token of line.trim().split(/\s+/)) {
      if (/^\d+(?:\/tcp)?$/i.test(token)) ports.add(parseInt(token, 10))
    }
  }
  return [...ports]
}

function candidates(root) {
  if (existsSync(join(root, 'Dockerfile'))) return [['api', 'Dockerfile', '.']]
  const special = join(root, 'deploy/docker')
  if (existsSync(special)) {
    const files = readdirSync(special).filter(file => file.endsWith('.Dockerfile')).sort()
    if (files.length) return files.map(file => [file.split('.Dockerfile')[0], 'deploy/docker/' + file, '.'])
  }
  for (const parent of ['apps', 'services']) {
    const dir = join(root, parent)
    if (!existsSync(dir)) continue
    const names = readdirSync(dir).sort().filter(name => existsSync(join(dir, name, 'Dockerfile')))
    if (names.length) return names.map(name => [name, parent + '/' + name + '/Dockerfile', parent + '/' + name])
  }
  return []
}

async function ask(question, hint) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI) throw new Error(hint)
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try { return (await rl.question(question)).trim() } finally { rl.close() }
}

export async function detect(root, options) {
  const name = options.project ?? (projectName(root) || await ask('项目英文名 > ', '请用 --project 指定项目英文名。'))
  const files = candidates(root)
  const autoNode = files.length === 0 && isPnpm(root)
  if (!files.length && !autoNode) throw new Error('未找到 Dockerfile 或 pnpm 项目。请提供 Dockerfile，或在 deploy.yaml 指定 services.<服务名>.dockerfile。')
  if (options.port && options['no-port']) throw new Error('--port 和 --no-port 不能同时使用。')
  if (files.length > 1 && (options.port || options['no-port'])) throw new Error('多个服务需要分别设置端口，请使用 deploy.yaml。')
  const config = { project: name, ...(autoNode && { preset: 'node-pnpm' }), services: Object.create(null) }
  const used = new Set()
  for (const [service, dockerfile, context] of autoNode ? [['api', null, '.']] : files) {
    const entry = {}
    let ports = []
    if (dockerfile) {
      if (dockerfile !== 'Dockerfile') entry.dockerfile = dockerfile
      if (context !== '.') entry.context = context
      ports = exposedPorts(readFileSync(join(root, dockerfile), 'utf8'))
    } else {
      const start = manifest(root)?.scripts?.start
      if (!start) throw new Error('Node + pnpm 自动构建需要 package.json 中的 scripts.start，或提供自己的 Dockerfile。')
      const match = start.match(/(?:--port(?:=|\s+)|-p\s+|PORT=)(\d+)/)
      if (match) ports = [Number(match[1])]
      else if (/\bnext start\b/.test(start)) ports = [3000]
    }
    let port = options['no-port'] ? 0 : options.port
    if (port === undefined && ports.length === 1) port = ports[0]
    if (port === undefined) {
      port = await ask(`${service} 的容器 TCP 端口（后台任务输入 0）> `,
        `无法确定 ${service} 的端口。单服务可用 deploy-kit init --port 8080 或 --no-port，多服务请在 deploy.yaml 中逐个填 port。`)
    }
    if (!/^(0|[1-9]\d{0,4})$/.test(String(port)) || Number(port) > 65535) throw new Error('端口应为 1 到 65535，后台任务使用 --no-port。')
    if (Number(port)) {
      entry.port = Number(port)
      if (used.has(entry.port)) {
        entry.hostPort = Number(await ask(`${service} 的宿主机端口（${port} 已占用）> `, '端口冲突，请为服务设置独立的 hostPort。'))
      }
      used.add(entry.hostPort ?? entry.port)
    }
    config.services[service] = entry
  }
  return config
}
