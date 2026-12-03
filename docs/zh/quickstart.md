---
title: 快速上手
description: 在 Linux 或 macOS 上准备环境、安装 AnySwarm、初始化 OpenSandbox 与 Worker，并完成首次 Sandbox 与文件读取检查。
section: GET STARTED
order: 1
---

要使用已安装的 SDK 归档编写自己的应用，请从[搭建第一个 SDK Harness](first-harness.md)开始。

`anyswarm` 将 CLI 与 TypeScript SDK 打包在同一个安装包中，并在 [OpenSandbox](sandbox.md) 隔离沙箱中运行 Agent。本指南使用 Docker 在本机运行 OpenSandbox 和 Worker。

GitHub 的 `main` 分支与网站 **Next** 频道中的本指南跟随当前开发。
使用正式发行包时，请阅读[稳定版快速上手](https://anyswarm.github.io/anyswarm/zh/docs/quickstart/)。
稳定版网站的版本标签对应已发布的包；Next 文档可能领先于最后一次发布的 npm 预览包。

## 前置要求

| 依赖 | 要求与说明 | 检查命令 |
| --- | --- | --- |
| **Linux 或 macOS** | 控制器宿主机（如 Ubuntu、Debian 或运行 Docker Desktop 的 macOS） | `uname -s` |
| **Node.js** | `>= 22.19`，推荐 Node.js 24（Ubuntu 24.04、Debian 13 等软件源默认版本偏旧，请从 [nodejs.org](https://nodejs.org/en/download) 安装 LTS） | `node --version` |
| **npm** | 随 Node.js 安装 | `npm --version` |
| **Git** | 用于检出源码与捕获项目 | `git --version` |
| **Docker Engine** | 本机运行的 Linux 容器引擎（[安装指南](https://docs.docker.com/engine/install/)） | `docker info` |

在 Ubuntu 或 Debian 本机使用 Docker 时，安装系统依赖并启动 Docker：

```bash
sudo apt-get update && sudo apt-get install -y docker.io git ca-certificates
sudo systemctl enable --now docker.service
```

若访问 Docker socket 被拒绝，管理员可执行 `sudo usermod -aG docker alice`，将 `alice` 换为运行 AnySwarm 的账号。使用该账号重新登录，执行 `id` 和 `docker info`。[`docker` 用户组具有等同于 root 的权限](https://docs.docker.com/engine/install/linux-postinstall/)。

### macOS 上的 Docker

**运行本地 setup 之前：** 安装 [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/)，打开 Docker，等待引擎启动。如果你已有 [OrbStack](https://orbstack.dev/download) 等本地 Linux 容器引擎，启动现有引擎即可。只装 `docker` 客户端（例如 `brew install docker`）不够。npm 会安装 AnySwarm 的 npm 依赖，但 npm 命令和 `anyswarm setup` 都不会替你安装或启动 Docker Desktop。

在准备运行 AnySwarm 的终端里确认当前 context 能访问已启动的引擎：

```bash
docker context ls
docker context show
docker info --format '{{.OSType}}/{{.Architecture}}'
```

若 context 不正确，执行 `docker context use <本地-context>`，并检查 `DOCKER_CONTEXT` 或 `DOCKER_HOST` 是否覆盖了该选择。Apple Silicon 对应 Linux ARM64，Intel 对应 Linux x86-64；setup 不会切换到模拟执行。若单独安装的 Docker 客户端提示找不到 `docker-credential-desktop`，在 Docker Desktop 设置中把 CLI 工具加入 PATH，或将 `/Applications/Docker.app/Contents/Resources/bin` 加入 PATH。运行 TypeScript 作者命令请用 Node.js 24 LTS；Node.js 26 已移除这些命令使用的 transform 模式。

v0.5.1 支持 macOS 原生 setup。请选择兼容的 backend。[#339](https://github.com/AnySwarm/anyswarm/issues/339) 的 macOS 受控模型验证在 Apple Silicon 和 Docker Desktop 上进行，覆盖 npm Pi 1.3.0、1.7.0 及独立 Codex 0.173.0；Intel、其他引擎和其他 backend 版本还没有在 macOS 上验收。

## 1. 安装 AnySwarm

### 安装公开发行版

使用 Node.js 22.19 或更高版本和 npm 安装 CLI。macOS 和 Linux 使用同一条命令。Docker 在运行 setup 时才需要。

```bash
npm install -g @anyswarm/core
anyswarm --version
```

`-g` 将命令装到 npm 的全局目录。若终端找不到命令，请确认 `$(npm prefix -g)/bin` 在 PATH 中，并且当前终端使用的是安装 CLI 时的 Node.js。

如果你要用 TypeScript 编写 Harness，请按[安装 SDK](reference/api.md#安装-sdk)把它加到项目依赖里。

### 显式试用预览包（`next`）

需要测试尚未正式发布的改动时，选择这个频道：

```bash
npm install -g @anyswarm/core@next
anyswarm --version
```

反馈问题时记录实际安装的预发布版本。项目 SDK 使用
`npm install --save-exact @anyswarm/core@next`，并保留 lockfile。
Next 网站跟随 `main`；若它领先于安装包，请以该包自带的示例和文档复现。
使用同一 npm prefix 执行 `npm install -g @anyswarm/core@latest` 可回到稳定版。
预览包由维护者显式发布，合入 `main` 的改动不一定已经出现在 `next` 中。

### 从源码构建并安装（`main`）

在仓库根目录执行以下命令。`npm run pack:release` 构建发行包，最后一条安装命令将归档装入指定的 npm prefix。

```bash
git clone https://github.com/AnySwarm/anyswarm.git && cd anyswarm
npm ci --no-audit --no-fund
pack_dir=$(mktemp -d)
npm run pack:release -- "$pack_dir"
npm install -g --prefix "$HOME/.local" "$pack_dir"/*.tgz
export PATH="$HOME/.local/bin:$PATH"
anyswarm --version
```

候选包可能和发行版显示同一个版本号。请记录提交号和 tarball 的 SHA-256。如果要在[独立示例项目](../../examples/README.md)中使用同一份 SDK，请保留生成的候选版 tarball。

### 更新 CLI

用同一套 Node.js 和 npm prefix 执行 `npm install -g @anyswarm/core@latest` 更新，或执行 `npm uninstall -g @anyswarm/core` 卸载。如果 npm 报 `EACCES`，请改用用户目录下的 Node，或用 `npm install -g --prefix "$HOME/.local" @anyswarm/core` 安装到有写权限的目录。将 `$HOME/.local/bin` 加入 PATH，后续更新和卸载继续使用该 prefix。

如果曾用旧版脚本安装 v0.5.0 或 v0.5.1，请检查 `$(npm prefix -g)/bin` 下的 `anyswarm`、`anys` 和 `swarm`。只清理指向旧安装 `lib/anyswarm/current` 的链接，再用 npm 安装。AnySwarm 配置存放在 CLI 安装目录之外。

更新项目 SDK 时，在项目目录内使用该项目的包管理器。

## 2. 准备 OpenSandbox 与 Worker

在准备运行 OpenSandbox 和 Worker 的本机执行：

```bash
anyswarm setup
```

setup 自动识别操作系统和 Node 版本，检查本机 Docker，并寻找已保存的配置或已安装的 Pi、Codex。缺依赖时，按提示处理后重试。用 `anyswarm doctor` 可以只读检查本机依赖与 Lifecycle 连接。

如果缺执行器，可用 `npm install -g @earendil-works/pi-coding-agent` 安装 Pi，或用 `npm install -g @openai/codex` 安装 Codex。macOS 也支持独立可执行的 Codex，前提是同版本有 Linux npm 包。只找到一种兼容执行器时，setup 会自动选用。两种都兼容时，交互式 setup 会提示选择。自动化里可运行 `anyswarm setup --backend pi` 或 `anyswarm setup --backend codex`。

裸 `setup` 会复用上次保存的可执行文件路径。换一份安装时，用 `--backend pi --backend-path /absolute/path/to/bin/pi` 或相应的 Codex 选项。要固定已安装版本，加 `--backend-version 1.7.0` 并替换为你要使用的版本号。固定版本保存后，如果可执行文件报告其他版本，检查会明确失败。重新显式选择 backend 并省略版本参数，可恢复跟随该安装的升级。

macOS 在原生架构的 Docker 容器内准备同一发行版的 Linux 包。配置保存前会核对 Worker 版本、执行器启动和受控协议 smoke。没有保存的选择时，如果发现两种 backend，交互终端会提示选择。自动化调用可用 `--backend` 明确指定。

首次本地 setup 默认使用 `127.0.0.1:8080`，用选择的本机程序和实际 SDK 包构建 Worker，并拉取固定版本的 OpenSandbox 1.2.1 上游组件。自检经受控模型验证 Worker、Bridge、Gateway、文件、导出和 Sandbox 删除，之后保存托管连接。成功结果为 `"ok": true` 和 `"infrastructure": "ready"`。重复 setup 会恢复已经停止的托管服务并重新自检。测试时可用 `ANYSWARM_CONFIG_DIR=/path/to/private-directory` 和单独的空闲端口。

AnySwarm Worker 在本机构建，内容匹配时复用已有镜像。构建的基础镜像、apt 和 npm 依赖仍可能需要联网。继续用 AnySwarm 环境变量或项目配置提供模型端点和凭据。setup 的受控模型自检不会验证真实模型凭据。可以用 `anyswarm doctor --smoke` 再跑一次受控自检。

本地服务与 CLI 运行在同一台机器。需要接入自己管理的服务时，请参考 [Sandbox](sandbox.md)。

### 诊断镜像可用性

setup 显示正在准备的镜像及当前阶段的等待时间。显式 Worker 拉取失败时，若 Docker 提供对应原因，会区分镜像清单不存在、注册表拒绝访问和网络错误。修正镜像引用或注册表访问后重试。也可以通过 `docker save` 和 `docker load` 转移兼容镜像，再用 `ANYSWARM_WORKER_IMAGE` 指定。

本地构建失败时可根据报告定位阶段并修复对应依赖。setup 会报告 SDK 的版本与内容、所选执行器及其身份、Worker 镜像 ID 和构建或复用结果。

## 3. 检查 Sandbox 与文件读取

setup 自检使用受控模型响应。下面的示例使用实际模型端点，运行一个 Agent。[浏览器回放](https://anyswarm.github.io/anyswarm/trace-demo/)无需模型凭据。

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
