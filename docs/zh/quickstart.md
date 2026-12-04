---
title: 快速上手
description: 准备共同运行环境，再用 Subagents 检查真实仓库，导出带文件依据的工程交接报告。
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

若 context 不正确，执行 `docker context use <本地-context>`，并检查 `DOCKER_CONTEXT` 或 `DOCKER_HOST` 是否覆盖了该选择。Apple Silicon 对应 Linux ARM64，Intel 对应 Linux x86-64；setup 不会切换到模拟执行。若单独安装的 Docker 客户端提示找不到 `docker-credential-desktop`，在 Docker Desktop 设置中把 CLI 工具加入 PATH，或将 `/Applications/Docker.app/Contents/Resources/bin` 加入 PATH。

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

源码专用教程或尚未合并的改动，需要在打包前检出对应已审阅分支或提交；默认检出的 `main` 只包含已合并工作。候选包可能和发行版显示同一个版本号。请记录提交号和 tarball 的 SHA-256。如果要在[独立示例项目](../../examples/README.md)中使用同一份 SDK，请保留生成的候选版 tarball。

### 更新 CLI

两个通道都沿用安装时的 npm prefix。`anyswarm update` 显示稳定版的更新命令。要继续使用预览版，请再次显式安装 `@anyswarm/core@next`。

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

setup 为本地 Docker 构建预留最多 30 分钟。若构建超时，重新运行 `anyswarm setup` 可复用 Docker 已缓存的镜像层。

## 3. 为真实仓库生成工程交接报告

使用 AnySwarm 0.6.0 或[匹配的源码构建包](#从源码构建并安装main)导出交接示例。下面固定了 [p-limit 真实验收](https://github.com/AnySwarm/anyswarm/issues/358#issuecomment-7385075753)的仓库版本。体验后可把输入路径换成自己仓库中一个聚焦目录。

先配置支持流式响应和工具调用的模型及凭据。命令以 OpenAI Responses 为例。独立 VM 验收通过配置的 Responses 服务使用 GPT-6.1 Sol。其他协议和执行器可查阅 [CLI 参考](reference/cli.md)。

```bash
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
export ANYSWARM_MODEL_TOKEN='<your-api-key>'

git clone https://github.com/sindresorhus/p-limit.git ./handoff-input
git -C ./handoff-input checkout --detach a8a6fbec4e0e866d6d779b10889bb4f5567e70eb
anyswarm eject subagents --dir ./handoff
(
  cd ./handoff
  npm install
  npm start -- --config ./handoff-config.ts --cwd ../handoff-input \
    --prompt 'Prepare an engineering handoff for this repository. Assign two different children: ask one to find its public entry points, exported types and how to run the repository checks, and ask the other to identify scheduling flow, core state and test coverage. Have both return independent concrete findings to Root with file paths and line numbers. Wait for both; cross-check their citations. Write a useful report.md with the architecture, verified commands, risks and open questions. Only create report.md; do not modify source, install dependencies or claim to have run checks you only read about.' \
    --output-dir ../runs
)
```

该配置允许 360 秒工作、70 秒单次模型请求和 60 秒清理，最多运行 Root 与两名直属子成员，要求导出不超过 1 MiB 的 `report.md`。实际耗时取决于输入、模型及运行环境。通用内置 Subagents 有自己的较短默认值。宿主捕获输入快照，Agent 在各自的副本工作，结果导出到 `./runs`。按终端给出的产物路径查看报告。

## 4. 检查报告和背后的协作

```bash
anyswarm trace --root ./runs --port 8787
```

打开终端打印的本地地址。远程宿主可使用 SSH 转发，例如 `ssh -N -L 8787:127.0.0.1:8787 user@host`，然后在本地打开 `http://127.0.0.1:8787`。

针对同一次 Run，分别核对：

- **工作过程：** Root 是否创建了要求的子 Agent，各自是否读取了不同部分，Root 是否收到他们的发现。时间线可以确认工作是否真正重叠。
- **报告：** 从最终产物路径或 **Files & results** 找到 `report.md`，对照捕获文件检查路径与行号范围。只从文档找到的命令应与实际执行过的命令区分。
- **状态：** 分别查看业务结果、导出和清理。Agent 完成回合不等于报告质量经过独立验收。通用 Subagents 的 `acceptance.status` 为 `"not-run"`，内容结论仍需判断；有最终答复也不能忽略缺文件、导出不完整或 cleanup pending。

无需安装或凭据即可打开 [p-limit 真实交接回放](./trace-viewer.md)，查看 Root 和两个子成员如何协作，以及他们导出的 `report.md`。

## 下一步

- [选择示例](harnesses/index.md)——按三层定位了解应用、协作参考与进阶集成。
- [第一个 SDK Harness](first-harness.md) → [并行 Swarm](build-your-harness.md)——学习 Service 交接、字节检查、并行互评与汇总。
- [AutoResearch](autoresearch.md)——了解当前研究应用与 Evaluator 要求。
