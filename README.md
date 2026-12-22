# deploy-kit

用一份 `deploy.yaml`，把有 Dockerfile 的应用发布到自己的 Linux 服务器。支持多服务、PostgreSQL、Redis、数据库迁移、健康检查和失败恢复。

## 第一次用

从工具仓库 Releases 下载 Windows 或 Linux x64 压缩包，解压后把目录加入 PATH。保留 Linux 包里的 `lib/`。使用者无需安装 Node.js 或克隆工具仓库。

在业务项目根目录执行

```sh
deploy-kit init
deploy-kit plan
```

`init` 会识别项目，写入缺失的配置并校验。只有识别不出的必要信息需要补充。普通 Node + pnpm 单服务项目可以省去 Dockerfile。

例如容器监听 8080，提供 `/health`

```yaml
services:
  api:
    port: 8080
    health: /health
```

默认只监听宿主机回环地址。通过本机反向代理对外提供 HTTPS。应用在容器内应监听 `0.0.0.0`。

## 第一次发布

1. 准备可通过 SSH 访问、已安装 Docker Compose 的 Linux 主机。
2. 在业务仓库的 Actions 设置里添加变量 `DEPLOY_HOST`，密钥 `DEPLOY_SSH_PRIVATE_KEY` 和 `DEPLOY_KNOWN_HOSTS`。业务环境变量按需放入 `DEPLOY_RUNTIME_ENV`。
3. 提交 `deploy.yaml`、`.deploy-kit.lock` 和工具生成的工作流。main 构建成功后，在 **Actions → deploy-kit → Run workflow** 选择 main。

正式包会自动绑定对应的工作流。未绑定仓库的本地包支持离线初始化、校验和预览。换成正式包后运行 `deploy-kit upgrade`。

## 从这里继续

- [安装、配置、服务器准备和故障处理](docs/guide.md)
- [配置示例](examples/deploy.config.yaml) · [对应的 Dockerfile](examples/Dockerfile)
- [配置字段 Schema](schemas/deploy.config.schema.json)

运行 `deploy-kit --help` 查看命令和当前版本文档。离线可用 `deploy-kit help quickstart`。
