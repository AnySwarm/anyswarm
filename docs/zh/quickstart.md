---
title: 快速上手
description: 在 Linux 上准备环境、安装 AnySwarm、初始化 OpenSandbox 与 Worker，并完成首次 Sandbox 与文件读取检查。
section: GET STARTED
order: 1
---

要使用已安装的 SDK 归档编写自己的应用，请从[搭建第一个 SDK Harness](first-harness.md)开始。

`anyswarm` 将 CLI 与 TypeScript SDK 打包在同一个安装包中，并在 [OpenSandbox](sandbox.md) 隔离沙箱中运行 Agent。你可以在 Linux 本机通过 Docker 一键启动 OpenSandbox，也可以接入团队已有的服务。

本指南适用于 v0.4.0。已安装 v0.3.0 的用户请先完成[迁移步骤](latest.md#从-v030-迁移)。[v0.2.0 的安装路径](latest.md#安装或升级到-v020)使用旧版宿主配置和 Worker 协议。

## 前置要求

| 依赖 | 要求与说明 | 检查命令 |
| --- | --- | --- |
| **Linux** | 控制器宿主机（如 Ubuntu / Debian） | `uname -s` |
| **Node.js** | `>= 22.19`（Ubuntu 24.04、Debian 13 等软件源默认版本偏旧，请从 [nodejs.org](https://nodejs.org/en/download) 安装 LTS） | `node --version` |
| **npm** | 随 Node.js 安装 | `npm --version` |
| **Git** | 用于检出源码与捕获项目 | `git --version` |
| **curl** | 用于下载安装脚本 | `curl --version` |
| **Docker Engine** | 仅本机启动 OpenSandbox 时需要；接入已有服务可跳过（[安装指南](https://docs.docker.com/engine/install/)） | `docker info` |

在 Ubuntu 或 Debian 本机使用 Docker 时，安装系统依赖并启动 Docker：

```bash
sudo apt-get update && sudo apt-get install -y docker.io git curl ca-certificates
sudo systemctl enable --now docker.service
```

连接已有 OpenSandbox 时，只需安装 `git curl ca-certificates`，可跳过 Docker 服务和用户组操作。

若访问 Docker socket 被拒绝，管理员可执行 `sudo usermod -aG docker alice`，将 `alice` 换为运行 AnySwarm 的账号。使用该账号重新登录，执行 `id` 和 `docker info`。[`docker` 用户组具有等同于 root 的权限](https://docs.docker.com/engine/install/linux-postinstall/)。

## 1. 安装 AnySwarm

### 安装公开发行版

```bash
curl -fsSL https://luna-shi.github.io/anyswarm/install.sh | sh
```

该命令安装最新 GitHub Release，输出版本、CLI 路径、实际包根和安装来源。AnySwarm 首版发布前请使用下方的源码安装。若安装器打印了 PATH 命令，请在当前 shell 执行。运行 `anyswarm --version` 确认可用。需要固定 v0.4.0 下载和校验时，请参阅[版本页](latest.md#安装或升级到-v040)。

### 从源码构建并安装（`main`）

在仓库根目录执行以下命令。流程分为三步：`npm ci` 安装依赖、`npm pack` 自动编译并打成发布压缩包、`npm install -g` 将 `anyswarm` CLI 安装到 `$HOME/.local/bin`：

```bash
git clone https://github.com/LuNa-shi/anyswarm.git && cd anyswarm
npm ci --no-audit --no-fund
pack_dir=$(mktemp -d)
npm pack --pack-destination "$pack_dir"
npm install -g --prefix "$HOME/.local" --ignore-scripts "$pack_dir"/*.tgz
export PATH="$HOME/.local/bin:$PATH"
anyswarm --version
```

候选包可能和发行版显示同一个版本号。请记录提交号和 tarball 的 SHA-256。如果要在[独立示例项目](../../examples/README.md)中使用同一份 SDK，请保留生成的候选版 tarball。

## 2. 准备 OpenSandbox 与 Worker

```bash
anyswarm setup
```

已有保存或显式连接时，setup 验证并复用该连接；否则在 `127.0.0.1:8080` 准备本地服务。本地 setup 拉取固定的 Server、Execd、Egress 1.2.1 镜像，准备兼容 Worker，并用受控模型响应完成 Service、模型、文件、导出与删除的有界自检。本地探测成功后会显示 `"ok": true` 和 `"infrastructure": "ready"`。

本地 setup 复用 Docker 缓存中兼容的内置 Worker。默认镜像缺失或不兼容时，按安装包自带配方构建。Worker 必须匹配 `anyswarm-core-v2` 和所选执行器版本。构建需要访问 Node 基础镜像、Debian 源与 npm。显式设置 `ANYSWARM_WORKER_IMAGE` 时，setup 会在本地缺失时拉取所指定的镜像，并校验兼容性。

### 连接已有 OpenSandbox

```bash
export OPEN_SANDBOX_API_KEY='<管理员提供的密钥>'
anyswarm setup --mode existing --endpoint https://sandbox.example.net \
  --public-url https://runtime.example.net/anyswarm
anyswarm doctor --smoke
```

existing setup 验证鉴权，将 endpoint、密钥和回调地址保存在仅当前用户可读写的配置中。远端 Controller 需要 Node 与网络访问，服务管理员准备匹配的 Worker 镜像。`doctor` 只读检查配置与 Lifecycle；`doctor --smoke` 创建临时 Sandbox，验证控制端访问 Worker 和 Sandbox 回连 Runtime，最后确认导出与删除。已保存远端连接不可达时，会报告该连接的具体错误。

`connection.publicUrl` 是 Bridge 与模型请求共用的一个回调地址。反向代理应将此前缀转发至 Runtime 的 `bindHost` 与固定 `bindPort`。本地 setup 自动发现可达宿主地址与可用端口。详细说明与旧配置迁移见 [Sandbox](sandbox.md) 和 [宿主网关](gateway.md)。

### 诊断镜像可用性

setup 显示正在准备的镜像及当前阶段的等待时间。显式 Worker 拉取失败时，若 Docker 提供对应原因，会区分镜像清单不存在、注册表拒绝访问和网络错误。修正镜像引用或注册表访问后重试。也可以通过 `docker save` 和 `docker load` 转移兼容镜像，再用 `ANYSWARM_WORKER_IMAGE` 指定。

内置 Worker 构建失败时，修正构建依赖的访问后重试 `anyswarm setup --mode local`。setup 可在任意工作目录定位安装包内的 Dockerfile。

## 3. 检查 Sandbox 与文件读取

setup 自检使用受控模型响应。下面的示例使用实际模型端点，运行一个 Agent。[浏览器回放](https://luna-shi.github.io/anyswarm/trace-demo/)无需模型凭据。

配置任意兼容 OpenAI Responses 流式协议的模型端点与 API Key（下面以 OpenAI 为例），在新建目录中运行一次内置 `subagents`：

```bash
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
export ANYSWARM_MODEL_TOKEN='<your-api-key>'

mkdir -p anyswarm-first-example && cd anyswarm-first-example
printf '# Hello from AnySwarm\n' > README.md
anyswarm --harness subagents --prompt 'Read README.md and report its heading.' --output-dir ./runs
```

如需切换其他模型服务商或执行器（如 Codex），请查看 [CLI 参考](reference/cli.md)。

预期退出码为 0，`outcome: "completed"`，业务输出包含标题 `# Hello from AnySwarm`，并记录 `cleanup.status: "complete"`。Trace Viewer 可查看 `read` 工具的结果。

## 4. 在 Trace Viewer 中回放

```bash
anyswarm trace --root ./runs --port 8787 --open
```

在客户端复用原本能登录的 SSH 目标与连接选项。比如原来用 `ssh -p 2222 dev@vm-host` 登录，就执行 `ssh -p 2222 -N -L 8787:127.0.0.1:8787 dev@vm-host`，再打开 `http://127.0.0.1:8787`。在 **Files & results** 中核对同一次 Run 的业务结果与清理状态。

沿用同一模型，在 Trace Viewer [验收父子 Agent 委派](harnesses/subagents.md#验收父子-agent-委派)。[双 Agent SDK Harness](first-harness.md) 还可以验收 Service 交接，并核对交付文件包含你的终端回复。

## 下一步

- [核心概念](concepts.md)：2 分钟看懂 6 个核心组件如何协同。
- [选择 Harness](harnesses/index.md)：对比 5 种内置多智能体协作模式。
- [构建自己的 Swarm Harness](build-your-harness.md)：结合 [TypeScript SDK](reference/api.md) 定制你自己的多智能体编排。
