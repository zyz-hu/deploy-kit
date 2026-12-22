import { tagFor, yaml } from './config.mjs'

const escapeCompose = value => value.replaceAll('$', () => '$$')
const probe = test => ({ test, interval: '3s', timeout: '4s', retries: 30 })

export function renderCompose(config, digests) {
  const services = {}
  const volumes = {}
  const depends = {}
  const { postgres, redis } = config.dependencies
  if (postgres) {
    services.postgres = {
      image: 'postgres:16-alpine', restart: 'unless-stopped',
      environment: {
        POSTGRES_DB: postgres.database, POSTGRES_USER: postgres.user,
        POSTGRES_PASSWORD: '${POSTGRES_PASSWORD:?POSTGRES_PASSWORD is required}',
      },
      volumes: ['postgres-data:/var/lib/postgresql/data'],
      healthcheck: probe(['CMD', 'pg_isready', '-U', postgres.user, '-d', postgres.database]),
    }
    volumes['postgres-data'] = {}
    depends.postgres = { condition: 'service_healthy' }
  }
  if (redis) {
    services.redis = {
      image: 'redis:7-alpine', restart: 'unless-stopped',
      command: ['redis-server', '--appendonly', 'yes'],
      volumes: ['redis-data:/data'], healthcheck: probe(['CMD', 'redis-cli', 'ping']),
    }
    volumes['redis-data'] = {}
    depends.redis = { condition: 'service_healthy' }
  }
  for (const image of config.images) {
    const service = image.service
    const options = config.services[service]
    services[service] = {
      image: digests ? digests[service] : tagFor(config, service),
      restart: 'unless-stopped',
      ...(options.runtimeEnv !== false && { env_file: ['.env'] }),
      ...(image.node && options.port && { environment: { PORT: String(options.port) } }),
      ...(options.port && { ports: [`${options.bind ?? '127.0.0.1'}:${options.hostPort ?? options.port}:${options.port}`] }),
      ...((postgres || redis) && { depends_on: depends }),
    }
  }
  if (config.migration) {
    const { service, command } = config.migration
    // A profile keeps one-shot commands out of 'up', including on rollback.
    services.migration = {
      image: services[service].image,
      profiles: ['deploy-kit-migration'], restart: 'no',
      env_file: ['.env'], entrypoint: [],
      command: (Array.isArray(command) ? command : ['/bin/sh', '-ec', command]).map(escapeCompose),
    }
  }
  return yaml({ name: config.project, services, ...((postgres || redis) && { volumes }) })
}

export function nodeDockerfile({ manager, build }) {
  return [
    'FROM node:24-alpine AS base',
    'WORKDIR /app',
    'RUN npm install -g ' + manager,
    'FROM base AS build',
    'COPY . .',
    'RUN pnpm install --frozen-lockfile',
    ...(build ? ['RUN pnpm run build'] : []),
    'RUN pnpm prune --prod',
    'FROM base',
    'ENV NODE_ENV=production',
    'COPY --from=build --chown=node:node /app /app',
    'USER node',
    'CMD ["pnpm", "start"]', '',
  ].join('\n')
}

export function preview(config) {
  const deps = Object.entries(config.dependencies).filter(([, enabled]) => enabled).map(([name]) => name)
  return [
    `项目  ${config.project} · ${config.preset}`,
    `目标  ${config.deploy.user}@${process.env.DEPLOY_HOST || '<DEPLOY_HOST>'}  ${config.deploy.directory}`,
    `密钥  ${config.deploy.environment ? 'Environment ' + config.deploy.environment : 'GitHub Actions 仓库密钥'}`,
    ...config.images.map(image => {
      const service = config.services[image.service]
      const port = service.port ? `${service.bind ?? '127.0.0.1'}:${service.hostPort ?? service.port} → ${service.port}` : '无宿主机端口'
      return `构建  ${image.dockerfile || '内置 Node + pnpm'} → ${tagFor(config, image.service)}  (${port})`
    }),
    `依赖  ${deps.join('、') || '无'}${config.dependencies.postgres ? '（需 POSTGRES_PASSWORD）' : ''}`,
    `迁移  ${config.migration ? config.migration.service + ' 镜像，切换前单独执行' : '无'}`,
    `检查  容器就绪${config.health.map(check => ' → ' + check.url).join('')}`,
    '发布  main 构建 → Actions 手动发布相同镜像 → 失败恢复上一个成功版本（不回退数据库）',
  ].join('\n')
}
