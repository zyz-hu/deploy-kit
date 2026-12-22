import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve, join, dirname } from 'node:path'

const { version } = JSON.parse(readFileSync('dist/build.json', 'utf8'))
const win = process.platform === 'win32'
if (!['win32', 'linux'].includes(process.platform) || process.arch !== 'x64') throw new Error('仅构建 Windows / Linux x64。')
if (Number(process.versions.node.split('.')[0]) < 26) throw new Error('构建 SEA 需要 Node.js 26。')
const target = win ? 'windows-x64' : 'linux-x64'
const dir = resolve('dist', target)
mkdirSync(dir, { recursive: true })
const binary = win ? 'deploy-kit.exe' : 'deploy-kit'
const output = join(dir, binary)
const config = resolve('dist', target + '.json')
writeFileSync(config, JSON.stringify({
  main: resolve('dist/cli.cjs'), output, disableExperimentalSEAWarning: true, useCodeCache: false,
}))
execFileSync(process.execPath, ['--build-sea', config], { stdio: 'inherit' })
const extras = ['THIRD_PARTY_NOTICES.txt']
const nodeDir = dirname(process.execPath)
const nodeLicense = [join(nodeDir, 'LICENSE'), resolve(nodeDir, '../LICENSE')].find(path => existsSync(path))
if (!nodeLicense) throw new Error('Build with the official Node.js distribution including LICENSE.')
const notices = [readFileSync(nodeLicense, 'utf8'), readFileSync('dist/licenses.txt', 'utf8')]
if (!win) {
  // Minimal glibc images often omit libatomic. Keep this dependency private to the CLI.
  const lib = 'lib/libatomic.so.1'
  mkdirSync(join(dir, 'lib'), { recursive: true })
  copyFileSync('/usr/lib/x86_64-linux-gnu/libatomic.so.1', join(dir, lib))
  execFileSync('patchelf', ['--set-rpath', '$ORIGIN/lib', output])
  extras.push(lib)
  notices.push(readFileSync('/usr/share/doc/libatomic1/copyright', 'utf8'),
    readFileSync('/usr/share/common-licenses/GPL-3', 'utf8'))
}
writeFileSync(join(dir, extras[0]), notices.join('\n\n'))
const actualVersion = execFileSync(output, ['--version'], { encoding: 'utf8' }).trim()
if (actualVersion !== version) throw new Error('构建的 CLI 版本错误')
const docs = ['README.md', 'docs/guide.md', 'examples/deploy.config.yaml', 'examples/Dockerfile', 'schemas/deploy.config.schema.json']
for (const path of docs) {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  copyFileSync(path, join(dir, path))
}
const name = `deploy-kit-v${version}-${target}${win ? '.zip' : '.tar.gz'}`
const file = resolve('dist', name)
execFileSync('tar', [win ? '-acf' : '-czf', file, '-C', dir, binary, ...extras, ...docs], { stdio: 'inherit' })
const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
writeFileSync(file + '.sha256', `${digest}  ${name}\n`)
const sums = ['linux-x64.tar.gz', 'windows-x64.zip']
  .map(suffix => resolve('dist', `deploy-kit-v${version}-${suffix}.sha256`))
  .filter(path => existsSync(path))
  .map(path => readFileSync(path, 'utf8')).join('')
writeFileSync(resolve('dist', 'SHA256SUMS'), sums)
console.log(`${file}\n${digest}`)
