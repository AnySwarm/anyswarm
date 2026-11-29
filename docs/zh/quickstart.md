---
title: 快速上手
description: 在 Linux 上准备环境、安装 murm、初始化 OpenSandbox 与 Worker，并运行第一个多智能体示例。
section: 快速开始
order: 1
---

`murm` 将 CLI 与 TypeScript SDK 打包在同一个安装包中，并在 [OpenSandbox](sandbox.md) 隔离沙箱中运行 Agent。你可以在 Linux 本机通过 Docker 一键启动 OpenSandbox，也可以接入团队已有的 OpenSandbox 服务。

## 前置要求

| 依赖 | 要求与说明 | 检查命令 |
| --- | --- | --- |
| **Linux** | 控制端宿主机（如 Ubuntu / Debian） | `uname -s` |
| **Node.js 与 npm** | `>= 22.19`（Ubuntu 24.04、Debian 13 等软件源默认版本偏旧，请从 [nodejs.org](https://nodejs.org/en/download) 安装 LTS） | `node --version` |
| **Git 与 curl** | 安装脚本与工作区操作必需 | `git --version` |
| **Docker Engine** | 仅本机启动 OpenSandbox 时需要；接入已有服务可跳过（[安装指南](https://docs.docker.com/engine/install/)） | `docker info` |

Ubuntu / Debian 一键安装系统依赖（如已有 Docker 或接入远程服务，去掉 `docker.io` 与 `systemctl` 即可）：

```bash
sudo apt-get update && sudo apt-get install -y docker.io git curl ca-certificates
sudo systemctl enable --now docker.service
```

> **Docker 权限**：请使用实际运行 `murm` 的账号执行 `docker info`。若提示无权访问 socket，请让管理员授权并在用户组变更后重新登录（[`docker` 用户组具有等同于 root 的权限](https://docs.docker.com/engine/install/linux-postinstall/)）。

## 1. 安装 murm

### 方式 A：一键安装最新发行版

```bash
curl -fsSL https://luna-shi.github.io/murm/install.sh | sh
```

安装器优先写入可写的 npm 全局目录，否则自动回退到 `$HOME/.local`。如果终端打印了 `export PATH=...`，请先在当前 shell 执行后再调用 `murm`（可执行 `murm --version` 验证）。

<details>
<summary>使用 npm 直接安装发行版，或维护旧版 v0.2.0 宿主机</summary>

直接通过 npm 安装最新发行版：

```bash
npm install -g --prefix "$HOME/.local" --ignore-scripts --allow-remote=root \
  https://github.com/LuNa-shi/murm/releases/latest/download/luna-shi-murm.tgz
export PATH="$HOME/.local/bin:$PATH"
```

如果你仍在使用旧的 **v0.2.0** 发行版，请按 [v0.2.0 宿主机配置指南](https://github.com/LuNa-shi/murm/blob/v0.2.0/docs/zh/quickstart.md) 提前准备 Landlock ABI 5+、rootful Docker 与免密 `sudo` 规则。

</details>

### 方式 B：从源码构建并安装（`main`）

在仓库根目录依次执行安装依赖、编译打包与全局安装：

```bash
git clone https://github.com/LuNa-shi/murm.git && cd murm
npm ci --no-audit --no-fund
pack_dir=$(mktemp -d)
npm pack --pack-destination "$pack_dir"
npm install -g --prefix "$HOME/.local" --ignore-scripts "$pack_dir"/*.tgz
export PATH="$HOME/.local/bin:$PATH"
```

如果要在[独立示例项目](../../examples/README.md)中使用同一份本地构建的 SDK，保留 `$pack_dir/*.tgz` 即可。

## 2. 准备 OpenSandbox 与 Worker

```bash
murm setup
```

`murm setup` 会按顺序完成环境准备与端到端自检（新机器首次运行需拉取镜像，耗时约数分钟）：

1. **连接或启动 OpenSandbox**：如果已保存或显式配置了远程连接，直接复用并校验；否则在 `127.0.0.1:8080` 启动本机 OpenSandbox 1.2.1（拉取锁定版本的 Server、Execd 与 Egress 镜像）。
2. **准备兼容的 Worker 镜像**：默认优先拉取已发布的兼容镜像（协议版本 `murm-core-v2`）；若本地开发修改了 Worker 源码，可设置 `MURM_BUILD_WORKER=1 murm setup --mode local` 从包内 Dockerfile 重新构建。
3. **运行无 API Key 自检**：创建一个临时沙箱，用内置模拟响应依次验证 Service 调用、模型网关、文件同步、产物导出与沙箱清理。

等待输出中出现 `"ok": true` 和 `"infrastructure": "ready"` 即表示环境就绪。后续可用 `murm doctor` 做只读状态检查，或运行 `murm doctor --smoke` 重跑完整沙箱自检。

<details>
<summary>接入已有的远程 OpenSandbox 服务</summary>

通过 `--mode existing` 保存服务端地址、密钥与统一回调地址（写入仅当前用户可读写的本地配置）：

```bash
export OPEN_SANDBOX_API_KEY='<管理员提供的密钥>'
murm setup --mode existing \
  --endpoint https://sandbox.example.net \
  --public-url https://runtime.example.net/murm
murm doctor --smoke
```

- 控制端（你的本机或调度节点）只需具备 Node.js 与网络访问能力，Worker 镜像由远端服务管理员预置。
- `--public-url`（对应 SDK 的 `connection.publicUrl`）同时承接 Service Bridge 与模型网关回调；若经过反向代理，请将该路径前缀原样转发至 Runtime 监听地址（详见 [Sandbox 隔离沙箱](sandbox.md) 与 [Host Gateway 宿主机网关](gateway.md)）。
- 如果已保存的远程连接不可达，`murm` 会直接报告该连接错误，不会静默回退到本机模式。

</details>

<details>
<summary>镜像拉取或本地构建失败排查</summary>

- **镜像拉取失败**：`murm setup` 会在报错中列出具体的镜像引用与重试命令。请检查 Docker 引擎的 registry 网络、配置代理，或请管理员预置相同固定版本的镜像。
- **离线导入镜像**：在有网且同 CPU 架构的机器上用 `docker save -o worker.tar <image>` 导出，传到目标机执行 `docker load -i worker.tar`，并通过 `export MURM_WORKER_IMAGE=<image>` 指定兼容镜像。
- **从本地 Dockerfile 手动构建 Worker**（需要访问 Node 基础镜像、Debian 软件源与 npm）：

```bash
docker build -f deploy/worker/Dockerfile -t murm-worker:local .
export MURM_WORKER_IMAGE=murm-worker:local
murm setup --mode local
```

</details>

## 3. 运行第一个示例

配置任意兼容 OpenAI Responses 流式协议的模型端点与 API Key（下面以 OpenAI 为例），在新建目录中运行一次内置 `subagents`：

```bash
export MURM_MODEL_URL='https://api.openai.com/v1/responses'
export MURM_MODEL_ID='gpt-5-mini'
export MURM_MODEL_TOKEN='<your-api-key>'

mkdir -p murm-first-example && cd murm-first-example
printf '# Hello from murm\n' > README.md
murm --harness subagents --prompt 'Read README.md and report its heading.' --output-dir ./runs
```

如需切换其他模型服务商、使用 Chat Completions 协议或切换 Codex 执行器，请查看 [CLI 参考](reference/cli.md)。

## 4. 在 Trace Viewer 中回放

```bash
murm trace --root ./runs --port 8787 --open
```

通过 SSH 连接远程机器运行时，`murm trace` 会自动打印一条可直接在本机执行的端口转发命令（如使用了 SSH 别名、自定义端口或跳板机，沿用相同连接参数即可）。

## 下一步

- [核心概念](concepts.md)：2 分钟看懂 6 个核心组件如何协同。
- [搭建第一个 SDK Harness](first-harness.md)：用 TypeScript SDK 亲手跑通双 Agent 交互交接。
- [选择 Harness](harnesses/index.md)：对比 5 种内置多智能体协作模式。
- [实战：构建 Swarm Harness](build-your-harness.md)：从零实现并行调研 + 综合的多智能体系统。
