# deploy-kit

一个面向 Docker 主机的通用部署工具包。项目通过一份 `deploy.yaml` 描述镜像、Compose、迁移和健康检查，GitHub Actions 负责构建和发布不可变镜像，目标服务器负责拉取指定版本并启动。

## 当前版本的边界

V0.1 支持：

- 默认配置、preset 和项目覆盖
- `deploy-kit init` 自动生成接入文件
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

### 新项目接入

在新项目根目录执行：

```powershell
node D:\rust\project\deploy-kit\bin\deploy-kit.mjs init . --repository=你的GitHub组织/deploy-kit
```

`init` 会生成四类文件：

- `deploy.yaml`，项目唯一需要长期维护的部署配置
- `.github/workflows/deploy-kit.yml`，构建、推送和部署流水线
- `deploy/compose.production.yml`，可直接修改的 Compose 模板
- `deploy/docker/api.Dockerfile`，可直接修改的 Node + pnpm 镜像模板
- `deploy/.env.production.example`，生产环境变量清单模板

接着只改 `deploy.yaml` 里的项目差异。默认生成的是一个 `api` 服务，端口为 `4000`，健康检查为 `/health`。项目没有数据库迁移时不需要补配置。项目有迁移时，在 Compose 中增加 `migration` 服务，并在配置中增加：

```yaml
migration:
  command: pnpm db:migrate
```

最后本地校验：

```powershell
node D:\rust\project\deploy-kit\bin\deploy-kit.mjs validate deploy.yaml
node D:\rust\project\deploy-kit\bin\deploy-kit.mjs config show deploy.yaml
```

以后新项目只需要维护 `deploy.yaml`、自己的 Dockerfile 和 Compose 特殊差异。构建、镜像标签、SSH、密钥注入、迁移执行、健康检查和失败回滚由工具生成的流水线负责。

```yaml
project: example-service
services:
  api:
    port: 4000
    health: /health
migration:
  command: pnpm db:migrate
```

没有写出的字段使用工具默认值。项目需要特殊行为时再覆盖：

```yaml
deploy:
  user: app
  directory: /srv/example-service

services:
  api:
    context: .
    dockerfile: docker/api.Dockerfile
```

默认镜像仓库从 `GITHUB_REPOSITORY` 推导，默认部署目录是 `/opt/<project>`，默认用户是 `deploy`，默认 Compose 文件是 `deploy/compose.production.yml`。

校验配置：

```bash
node bin/deploy-kit.mjs validate deploy.yaml
```

新项目接入：

```bash
node /path/to/deploy-kit/bin/deploy-kit.mjs init . --repository=your-org/deploy-kit
```

它会生成 `deploy.yaml` 和 `.github/workflows/deploy-kit.yml`。项目只需要修改生成的服务、端口和迁移命令。

查看默认值合并后的最终配置：

```bash
node bin/deploy-kit.mjs config show deploy.yaml
```

检查本机部署依赖：

```bash
node bin/deploy-kit.mjs doctor
```

## 设计约束

- CI 构建一次，部署同一个 Git SHA 镜像
- 服务器不执行 `git pull` 和生产构建
- 密钥通过 GitHub Environment 或云 Secret Manager 注入
- 私有镜像仓库凭证只在部署时通过标准输入登录目标服务器
- 数据库迁移在应用切换前执行
- 健康检查失败时保留旧版本，回滚依赖上一个镜像 SHA
- 数据库迁移必须采用向前兼容的扩展式步骤，应用回滚不自动回滚数据库
- 业务项目不需要理解工具包内部实现，只需要填写配置和 Compose
