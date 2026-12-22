# 维护 deploy-kit

业务项目只安装发行包，使用方法见 [README](README.md)。以下操作留在工具仓库。

## 开发与测试

使用 Node.js 24+ 和 pnpm 12.5.1。项目支持的配置字段定义在 [JSON Schema](schemas/deploy.config.schema.json)，CLI 使用同一份 Schema 做类型校验。服务解析、Compose、工作流锁、CI 和远端切换各自独立。

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm validate:example
```

Linux 额外执行 `bash test/rollout.sh`。它用测试替身检查失败路径，不访问服务器。

## 打包

使用官方 Node.js 26.15.1 x64 发行版，保留随附的 LICENSE。Linux 使用 Ubuntu 和 `patchelf`、`libatomic1`。每个平台分别运行

```sh
pnpm build
pnpm test:dist
```

esbuild 打包 JS 及远端脚本，Node SEA 生成可执行文件。`dist/` 中包含安装包、第三方声明和校验文件。未设置发布元数据时生成离线版。不要把本机暂存目录、可执行文件或密钥提交到 Git。

在有 Docker 的 Linux 主机上准备好 `node:24-alpine` 后，可运行 `bash test/compose.sh`。该测试会创建并清理临时容器、网络和测试镜像，使用本地回环端口，约需 1 分钟。它会让第二个版本持续返回 503，确认上一个版本的响应和运行环境得到恢复。

## 正式发行

发布前确定公共仓库和分发许可。在工具仓库同步更新 `package.json` 的版本和 `.github/workflows/deploy.yml` 的 `KIT_VERSION`。使用规范的 `vX.Y.Z` 标签，避免重用版本号。

标签工作流把工具仓库名和该提交的完整 SHA 作为 `KIT_REPOSITORY`、`KIT_REVISION` 传给构建器。两平台完成打包和验收后才创建 Release。启用 GitHub 的不可变发行版保护，保留旧版本以供已锁定的项目使用。

`bash test/pipeline.sh` 使用绑定了发布元数据的 Linux 包，模拟 GitHub、Docker 仓库及 SSH 交接，不推送镜像。业务仓库调用的工作流通过 GitHub.com 的 `job.workflow_repository` 和 `job.workflow_sha` 识别工具版本，在执行前校验发行包与项目锁。GitHub Enterprise Server 不在首版验证范围。

首个正式版本发布后，用独立测试仓库跑通 main 构建及手动部署。确认部署任务只读取产物、无法写入 GHCR，核对宿主机上的镜像摘要、应用检查和失败恢复。
