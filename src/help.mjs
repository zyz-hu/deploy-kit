import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isSea } from 'node:sea'
import { release, version } from './project.mjs'
import { assert } from './config.mjs'

const topics = {
  init: ['初始化并校验当前项目', '[目录] [--project 名称] [--port 数字 | --no-port]',
    '识别 Dockerfile、deploy/docker/*.Dockerfile、apps 或 services 子项目及 Node + pnpm。\n已有 deploy.yaml 保持不变。仅自建发行版需指定 --repository owner/repo --ref 40位SHA。'],
  validate: ['离线检查配置、文件和版本锁', '[deploy.yaml]', '不需要 Docker、Git、生产密钥或网络。'],
  plan: ['预览服务、镜像、依赖、迁移和检查', '[deploy.yaml]', '仅读取项目配置，不连接服务器。'],
  doctor: ['检查本机 Docker 环境', '', '仅在本地构建或测试容器时需要。'],
  config: ['查看最终配置或生成的 Compose', '[show | json | compose] [deploy.yaml]', '例如 deploy-kit config compose'],
  'config show': ['查看合并后的 YAML', '[deploy.yaml]'],
  'config json': ['输出合并后的 JSON', '[deploy.yaml]'],
  'config compose': ['输出 Compose 预览', '[deploy.yaml]', '实际发布使用构建产物中的镜像摘要。预览不会读取生产 .env。'],
  'image-tags': ['列出镜像标签', '[deploy.yaml]'],
  upgrade: ['将项目显式升级至当前 CLI 版本', '[目录]', '先安装目标版本，再执行本命令。保留 deploy.yaml。\n自建发行版可指定 --repository owner/repo --ref 40位SHA。'],
  ci: ['由固定版本的 GitHub 工作流调用', 'prepare | build | deploy', '本地验收请用 validate 和 plan。'],
}

function links() {
  if (release) {
    const home = 'https://github.com/' + release.repository
    const docs = home + '/blob/' + release.revision
    return `文档  ${docs}/docs/guide.md\n示例  ${docs}/examples/deploy.config.yaml\n反馈  ${home}/issues`
  }
  const root = isSea() ? dirname(process.execPath) : resolve(dirname(process.argv[1]), '..')
  const local = file => existsSync(join(root, file)) ? pathToFileURL(join(root, file)).href : 'deploy-kit help quickstart'
  return `文档  ${local('docs/guide.md')}\n示例  ${local('examples/deploy.config.yaml')}\n本地构建，尚未绑定公共反馈地址。`
}

export function help(topic = '') {
  let body
  if (!topic) {
    body = `快速开始  在项目根目录执行 deploy-kit init

常用命令
  init          识别项目、生成配置并自动校验
  validate      离线校验项目
  plan          预览部署，不做变更
  doctor        检查 Docker 环境
  config show   查看最终配置，config compose 查看编排
  image-tags    查看镜像标签
  upgrade       将项目升级到已安装的工具版本

  -h, --help       查看帮助，例如 deploy-kit init --help
  -v, --version    查看版本
  help quickstart  查看离线接入示例`
  } else if (topic === 'quickstart') {
    body = `1. 在有 Dockerfile 或 pnpm-lock.yaml 和 scripts.start 的项目中运行 deploy-kit init。
2. 按需修改 deploy.yaml，例如

services:
  api:
    port: 8080
    health: /health

3. 运行 deploy-kit plan。默认端口仅绑定主机 127.0.0.1，配合反向代理使用。
4. 正式版生成工作流。准备 Linux、Docker Compose、SSH，设置 Actions 变量 DEPLOY_HOST，
   密钥 DEPLOY_SSH_PRIVATE_KEY 和 DEPLOY_KNOWN_HOSTS。应用变量可放入 DEPLOY_RUNTIME_ENV。
5. main 构建通过后，在 Actions → deploy-kit → Run workflow 发布。`
  } else {
    assert(Object.hasOwn(topics, topic), `未知命令 ${topic}。运行 deploy-kit --help 查看命令。`)
    const [summary, args, details] = topics[topic]
    body = [summary, (`用法  deploy-kit ${topic} ${args}`).trim(), details].filter(Boolean).join('\n')
  }
  return `deploy-kit v${version} — 将应用部署到自己的服务器\n\n${body}\n\n${links()}`
}
