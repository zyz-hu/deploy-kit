#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { assert, readProject, tagFor, yaml } from '../src/config.mjs'
import { preview, renderCompose } from '../src/compose.mjs'
import { configure, verifyLock, version } from '../src/project.mjs'
import { help } from '../src/help.mjs'

async function main(argv) {
  const [command, ...args] = argv
  if (argv.length === 1 && ['--version', '-v'].includes(command)) return version
  if (!command || command === 'help' || argv.includes('--help') || argv.includes('-h')) {
    if (!command || command.startsWith('-')) return help()
    if (command === 'help') return help(args.join(' '))
    return help(command === 'config' && args[0] && !args[0].startsWith('-') ? command + ' ' + args[0] : command)
  }
  if (command === 'init' || command === 'upgrade') {
    const options = { repository: { type: 'string' }, ref: { type: 'string' } }
    if (command === 'init') Object.assign(options, {
      port: { type: 'string' }, project: { type: 'string' }, 'no-port': { type: 'boolean' },
    })
    const { values, positionals } = parseArgs({ args, options, allowPositionals: true })
    assert(positionals.length <= 1, '只能指定一个项目目录。')
    return configure(positionals[0] ?? '.', values, command === 'upgrade')
  }
  if (command === 'doctor') {
    assert(!args.length, '用法：deploy-kit doctor')
    const rows = []
    for (const flags of [['--version'], ['compose', 'version'], ['info', '--format', '{{.ServerVersion}}']]) {
      const res = spawnSync('docker', flags, { encoding: 'utf8', timeout: 15000 })
      assert(res.status === 0, `docker ${flags[0]} 不可用。检查 Docker 安装和引擎是否已启动。`)
      rows.push((flags[0] === 'info' ? 'Engine ' : '') + res.stdout.trim())
    }
    return rows.join('\n')
  }
  assert(['validate', 'config', 'image-tags', 'plan', 'ci'].includes(command), `未知命令 ${command}，请运行 deploy-kit --help。`)
  const mode = command === 'config' || command === 'ci' ? args.shift() ?? 'show' : null
  assert(args.length <= (command === 'ci' ? 0 : 1) && !args[0]?.startsWith('-'), `参数错误，请运行 deploy-kit ${command} --help。`)
  const { path, root, config } = readProject(args[0])
  const lock = verifyLock(root, command === 'ci')
  if (command === 'validate') return 'valid ' + path + (lock ? ' · v' + lock.version : ' · 未锁定，运行 deploy-kit init')
  if (command === 'plan') return preview(config) + (lock?.repository ? '' : '\n状态  本地模式，未绑定在线工作流。')
  if (command === 'image-tags') return config.images.map(image => tagFor(config, image.service)).join('\n')
  if (command === 'ci') return (await import('../src/ci.mjs')).runCI(mode, config, root)
  if (mode === 'show') return yaml(config).trimEnd()
  if (mode === 'json') return JSON.stringify(config)
  if (mode === 'compose') return renderCompose(config).trimEnd()
  throw new Error('用法：deploy-kit config [show|json|compose] [deploy.yaml]')
}

main(process.argv.slice(2)).then(output => {
  if (output) console.log(output)
}).catch(error => {
  console.error('deploy-kit: ' + error.message)
  process.exitCode = 1
})
