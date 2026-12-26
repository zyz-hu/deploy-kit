# deploy-kit 使用指南

适合把容器应用发布到一台 Linux x64 服务器。用户只需安装 CLI。构建运行在 GitHub Actions，服务器拉取成品镜像。工具不创建云主机、域名、证书，也不替代数据备份。

## 1. 安装一次

从工具仓库的 Releases 下载对应压缩包和 `SHA256SUMS`，先校验文件。以下命令在下载目录运行，以 v0.2.1 为例。

### Windows x64

```powershell
$file = 'deploy-kit-v0.2.1-windows-x64.zip'
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
if (-not ((Get-Content SHA256SUMS) -contains "$hash  $file")) { throw '文件校验失败' }
$dir = Join-Path $env:LOCALAPPDATA 'Programs\deploy-kit'
Expand-Archive -LiteralPath $file -DestinationPath $dir -Force
$env:Path = "$dir;$env:Path"
deploy-kit --help
```

以上命令会在当前终端启用命令。要让新终端也能找到它，在 Windows 的「编辑账户的环境变量 → 用户变量 → Path → 新建」添加 `%LOCALAPPDATA%\Programs\deploy-kit`。

### Linux x64

使用 glibc 发行版，例如 Ubuntu 22.04 或更新版。需要常规 C/C++ 运行库。压缩包自带 libatomic，请保留整个安装目录。

```bash
file=deploy-kit-v0.2.1-linux-x64.tar.gz
awk -v file="$file" '$2 == file' SHA256SUMS | sha256sum -c --strict - || exit 1
mkdir -p "$HOME/.local/share/deploy-kit" "$HOME/.local/bin"
tar -xzf "$file" -C "$HOME/.local/share/deploy-kit"
ln -sfn "$HOME/.local/share/deploy-kit/deploy-kit" "$HOME/.local/bin/deploy-kit"
export PATH="$HOME/.local/bin:$PATH"
deploy-kit --help
```

如新终端找不到命令，把 `export PATH="$HOME/.local/bin:$PATH"` 加入 shell 启动文件。Alpine 的 musl 环境不能直接运行这个 CLI，业务容器仍可使用 Alpine。

## 2. 接入项目

进入**业务项目根目录**运行

```sh
deploy-kit init
deploy-kit plan
```

`init` 先校验，再写入缺失文件。只需维护 `deploy.yaml`。提交工具生成的 `.deploy-kit.lock` 和 `.github/workflows/deploy-kit.yml`，无需手写或复制流水线。重复运行会保留现有配置，检测到手改的工作流会终止。

没有正式发行地址的本地包会生成本地锁，暂不创建在线工作流。安装正式版后执行 `deploy-kit upgrade` 即可绑定。已绑定的项目升级同样使用此命令，确认 Git 差异后一起提交。它只更新项目锁和工作流，不下载或替换机器上的 CLI。

| 项目情况 | 怎么接入 |
|---|---|
| 根目录有 Dockerfile | 自动检测最终构建阶段的 TCP 端口 |
| 未声明或暴露多个端口 | 首次初始化时回答提示，或用 `deploy-kit init --port 8080` |
| 无对外端口的消费者 | `deploy-kit init --no-port` |
| 普通 Node + pnpm | 提供 `pnpm-lock.yaml` 和 `scripts.start`，建议用 `packageManager` 固定 pnpm 版本。有 `scripts.build` 时自动构建，再保留生产依赖 |
| 多服务 | 识别 `deploy/docker/<服务>.Dockerfile`，或 `apps/<服务>/Dockerfile`、`services/<服务>/Dockerfile`。Monorepo 可指定根构建上下文 |
| 自定义文件路径 | 直接创建 `deploy.yaml` 后运行 `deploy-kit init` |

工具生成的 Node 方案使用 Node 24，向应用传入 `PORT`。若项目需要私有包、特殊运行时或多个 workspace，请提供自己的 Dockerfile。自有 Dockerfile 应配套 `.dockerignore`，排除 Git 目录、环境文件、密钥和本地依赖。

### 配置示例

```yaml
project: my-service
services:
  api:
    port: 8080
    health: /health
  web:
    dockerfile: apps/web/Dockerfile
    context: .
    port: 3000
    health: /
    runtimeEnv: false
dependencies:
  postgres: true
  redis: true
migration:
  service: api
  command: pnpm db:migrate
```

这个例子需要能执行迁移的 API 镜像和一个 Web 镜像。单服务只保留使用的部分。最小范例见 [deploy.config.yaml](../examples/deploy.config.yaml)。

- `project` 用于 Compose 项目名、持久卷和部署目录。首次初始化会从包名或目录名生成。上线后修改项目前应先规划原有数据的迁移。
- `port` 是容器 TCP 端口，默认映射到宿主机同端口的 `127.0.0.1`。容器内监听 `0.0.0.0`。可用 `hostPort` 避免冲突。只在确实需要直接对外暴露时设置 `bind: 0.0.0.0` 并配置防火墙。
- `health` 填写真实存在的 HTTP 路径。逐个等待 2xx，单地址最多约 60 秒。未设置时检查容器运行状态和镜像自身的 HEALTHCHECK。
- `runtimeEnv` 默认为 true。无需接触业务密钥的服务请设为 false。迁移使用完整运行环境。
- `dependencies.postgres: true` 启用 PostgreSQL 16。默认用户和数据库均为 `app`，可改成 `{user: app, database: orders}`。Redis 7 默认开启 AOF。两个中间件仅在 Compose 内网可见，使用持久卷。
- `migration.command` 可选。字符串在镜像内用 `/bin/sh -ec` 执行，无 shell 的镜像请用数组，例如 `["/app/migrate", "up"]`。默认使用 api 或唯一服务，多个候选时显式指定 `migration.service`。

### 查看生效配置

```sh
deploy-kit validate
deploy-kit config show
deploy-kit config compose
deploy-kit image-tags
deploy-kit doctor
```

校验和预览均可离线运行。`doctor` 额外检查本机 Docker 引擎和 Compose，使用 GitHub 托管构建时本机无需 Docker。预览里的 `ghcr.io/local/...:local` 只代表本地占位。CI 根据业务仓库和提交自动推导，正式发布固定到镜像摘要。

默认值依次由技术栈预设、项目配置和显式环境变量覆盖。可选覆盖如下。

| YAML | Actions 仓库变量 | 默认值 |
|---|---|---|
| `deploy.user` | `DEPLOY_USER` | `deploy` |
| `deploy.directory` | `DEPLOY_DIRECTORY` | `/opt/<project>` |
| `registry` | `DEPLOY_REGISTRY` | `ghcr.io/<owner>/<业务仓库>` |

仓库前缀不含协议和末尾斜杠。使用其他仓库时，另外设置 `DEPLOY_REGISTRY_USERNAME` 和 `DEPLOY_REGISTRY_TOKEN` 两个仓库密钥。构建需要推送权限，发布需要拉取权限。GitHub 的短期令牌只用于 GHCR。

## 3. 首次上线

### 服务器准备

准备 Linux x64 主机、Bash、Docker Engine、Compose v2.20+、SSH、curl、tar、flock 及 GNU coreutils。允许 GitHub 托管运行机通过 SSH 22 端口到达目标主机。默认使用 `deploy` 用户。用管理员账号准备专属目录，例如

```sh
sudo install -d -m 700 -o deploy -g deploy /opt/my-service
```

部署用户需要能直接运行 `docker info` 和 `docker compose version`。Docker 访问权等同于主机高权限，建议使用专门的主机和专用部署账号。

为该项目准备独立 SSH 密钥对，将公钥加入部署用户的 `~/.ssh/authorized_keys`。从云平台控制台等可信渠道核对服务器主机密钥指纹。`DEPLOY_KNOWN_HOSTS` 要填与主机名匹配的完整 known_hosts 行。只填指纹或直接信任未核验的扫描结果都不合适。

### 在业务仓库设置

打开 **Settings → Secrets and variables → Actions**。默认无需创建 GitHub Environment。

| 类型 | 名称 | 值 |
|---|---|---|
| Variable | `DEPLOY_HOST` | 主机 IPv4 或域名，不带协议、用户和端口 |
| Secret | `DEPLOY_SSH_PRIVATE_KEY` | 对应部署用户公钥的多行私钥，非交互式登录 |
| Secret | `DEPLOY_KNOWN_HOSTS` | 已核验的主机公钥记录 |
| Secret | `DEPLOY_RUNTIME_ENV` | 可选，应用需要的多行 .env。内置 PostgreSQL 必须有 POSTGRES_PASSWORD |

启用数据库和缓存时，按应用需要添加连接串。例如下列密码需要替换成同一个 URL 安全的高强度随机值。

```dotenv
POSTGRES_PASSWORD=replace_me
DATABASE_URL=postgresql://app:replace_me@postgres:5432/app
REDIS_URL=redis://redis:6379
```

不要提交真实 .env，也不要将部署凭证写入运行环境。已有 PostgreSQL 卷的密码需在数据库内单独轮换。修改初始化变量不会自动改写数据库账户。

需要部署审批、独立密钥或分支限制时，在 **Settings → Environments** 新建例如 `production` 并设置保护规则。在 `deploy.yaml` 中设置 `deploy.environment: production`，将部署专用变量和密钥置于该环境。仅发布任务进入该环境，构建仍使用仓库权限。

### 发布与恢复

1. 提交项目配置、锁、工作流和自定义 Dockerfile。向 main 提交后自动构建并推送，保留 30 天的镜像摘要清单。
2. 在 **Actions → deploy-kit → Run workflow** 选择 main。只有该提交的成功构建可用于发布。构建未结束或清单过期时，先完成或重跑同一提交的构建。
3. 服务器拉取相同摘要，等待中间件健康，按需执行迁移，切换应用并验证。发布失败时查看 Actions 日志。首次发布没有历史版本，应用检查失败会停止应用并保留持久数据。
4. 成功后，专属目录内的 `.deploy-kit/current` 指向当前发布，最多保留两个成功版本的编排和环境文件。目标主机要限制目录访问，并按业务要求备份数据库。

切换失败会尝试恢复上个成功版本的镜像、编排和运行环境。此流程不保证零停机，也不回滚数据库。使用向前兼容的迁移。成功记录按项目目录和提交 SHA 去重；若迁移中断并留下 `.deploy-kit/migrations/<sha>.pending`，应先核对数据库。确认已经完成后将标记改为同名 `.ok`，确认完全未执行或已恢复后再移除 pending 标记并重试。状态不明确时请先人工处理。

## 4. 常见问题

- **找不到命令**　确认可执行文件目录在 PATH 中，重开终端。Linux 请保留压缩包的目录结构。
- **端口没有对外开放**　默认只监听宿主机回环地址。建议让同机反向代理转发 HTTPS。
- **版本锁不一致**　安装锁定版本，或用目标版本执行 `deploy-kit upgrade` 后提交锁和工作流的变化。不要手改生成的工作流。
- **GHCR 拒绝访问**　检查业务仓库的 Actions 权限和镜像包的关联仓库。自动令牌需要构建写包、发布读包和读取 Actions 产物的权限。
- **本地包没有工作流**　正式版通过发布时注入的仓库和提交 SHA 生成入口。只有维护自己发行版的人需要 `--repository` 和 `--ref`。
