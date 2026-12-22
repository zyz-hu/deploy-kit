# deploy-kit

一个面向 Docker 主机的通用部署工具包。项目通过一份 `deploy.config.json` 描述镜像、Compose、迁移和健康检查，GitHub Actions 负责构建和发布不可变镜像，目标服务器负责拉取指定版本并启动。

## 当前版本的边界

V0.1 支持：

- 配置校验
- Docker 和 Compose 环境检查
- Git SHA 镜像标签
- GitHub Actions 可复用工作流
- Docker Compose 部署约定
- 数据库迁移命令约定
- 健康检查约定
- 单 Docker 主机的安全 SSH 部署脚本

云服务器创建、DNS、托管数据库和云 Secret Manager 保留为后续 Provider。工具包先把发布链路做稳定，再扩展云厂商差异。

## 项目接入只需要一份配置

```json
{
  "project": "example-service",
  "registry": "ghcr.io/example-owner/example-service",
  "composeFile": "deploy/compose.production.yml",
  "services": ["api", "web"],
  "images": [
    { "service": "api", "context": ".", "dockerfile": "deploy/docker/api.Dockerfile" },
    { "service": "web", "context": ".", "dockerfile": "deploy/docker/web.Dockerfile" }
  ],
  "migration": { "command": "pnpm db:migrate" },
  "health": [{ "name": "api", "url": "http://127.0.0.1:4000/health" }],
  "deploy": { "directory": "/opt/example-service", "user": "deploy" }
}
```

校验配置：

```bash
node bin/deploy-kit.mjs validate deploy.config.json
```

检查本机部署依赖：

```bash
node bin/deploy-kit.mjs doctor
```

## 设计约束

- CI 构建一次，部署同一个 Git SHA 镜像
- 服务器不执行 `git pull` 和生产构建
- 密钥通过 GitHub Environment 或云 Secret Manager 注入
- 数据库迁移在应用切换前执行
- 健康检查失败时保留旧版本，回滚依赖上一个镜像 SHA
- 数据库迁移必须采用向前兼容的扩展式步骤，应用回滚不自动回滚数据库
- 业务项目不需要理解工具包内部实现，只需要填写配置和 Compose
