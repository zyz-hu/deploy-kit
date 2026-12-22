import { build } from 'esbuild'
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { source, version } from '../src/project.mjs'

const { KIT_REPOSITORY, KIT_REVISION } = process.env
const release = KIT_REPOSITORY || KIT_REVISION ? source(KIT_REPOSITORY, KIT_REVISION) : null
const script = readFileSync('scripts/remote-compose-deploy.sh', 'utf8').replace(/\r\n/g, '\n')
mkdirSync('dist', { recursive: true })
const result = await build({
  metafile: true,
  entryPoints: ['bin/deploy-kit.mjs'], bundle: true, format: 'cjs', platform: 'node', target: 'node26',
  outfile: 'dist/cli.cjs', legalComments: 'eof',
  define: { __DK_RELEASE__: JSON.stringify(release), __DK_SCRIPT__: JSON.stringify(script) },
})
const modules = new Set()
for (const input of Object.keys(result.metafile.inputs)) {
  const match = input.replaceAll('\\', '/').match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)
  if (match) modules.add(match[1])
}
const notices = [...modules].sort().map(dir => {
  const { name, version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const license = readdirSync(dir).find(name => /^licen[sc]e(\.(txt|md))?$/i.test(name))
  if (!license) throw new Error('License file missing: ' + name)
  return name + ' ' + version + '\n' + readFileSync(join(dir, license), 'utf8')
})
writeFileSync('dist/licenses.txt', notices.join('\n\n'))
writeFileSync('dist/build.json', JSON.stringify({ version, release }))
if (!process.argv.includes('--bundle')) await import('./pack.mjs')
