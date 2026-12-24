---
title: 快速上手
description: 安装 AnySwarm，准备本地 OpenSandbox 容器环境，跑通第一个多智能体任务并在 Trace Viewer 中检查结果。
section: GET STARTED
order: 1
---

使用 [AnySwarm CLI](reference/cli.md#在当前会话里调用-freeswarm) 可在现有项目中启动 Codex 或 Pi 成员执行任务，无需 Docker。需要隔离执行和回放时，请使用下方的 OpenSandbox 工作流。

> **正在使用 Claude Code、Codex 或 Cursor？** 直接把专门为 Coding Agent 编写的纯 Markdown 安装指南交给它：
> `请阅读 https://anyswarm.github.io/anyswarm/zh/setup.md，先检测当前机器环境并在征得我同意后安装配置 @anyswarm/core@latest`
> 它会先只读探测你的环境，在安装 Docker Desktop / Node 等系统依赖前询问你的批准，也不会未经允许发起付费模型调用。

AnySwarm 将 CLI 与 TypeScript SDK 打包在同一个 npm 包（`@anyswarm/core`）中。下方的隔离工作流通过本地 Docker 上的 [OpenSandbox](sandbox.md) 容器运行每个 Agent。

## 前置依赖

| 依赖 | 要求 | 验证命令 |
| --- | --- | --- |
| **操作系统** | Linux 或 macOS（Apple Silicon / Intel） | `uname -sm` |
| **Node.js 与 npm** | Node.js `>= 22.19`（推荐 Node 24 LTS） | `node --version && npm --version` |
| **Git** | 用于工作区快照捕获与示例运行 | `git --version` |
| **Docker** | 正在运行的本地 Linux 容器引擎 | `docker info` |
| **执行器后端** | 宿主机至少安装 **Pi** 或 **Codex** 之一 | `which pi \|\| which codex` |

### Docker 配置说明

- **macOS：** 请先安装并启动 [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/)（或 [OrbStack](https://orbstack.dev/download)）。仅通过 Homebrew 安装 `docker` CLI 无法运行容器。可用 `docker context show` 与 `docker info --format '{{.OSType}}/{{.Architecture}}'` 确认当前上下文正常。
- **Linux：** 安装并启动 Docker Engine（`sudo apt-get update && sudo apt-get install -y docker.io git ca-certificates && sudo systemctl enable --now docker.service`）。若提示 Docker socket 无权限，可将当前用户加入 `docker` 组（`sudo usermod -aG docker "$USER"`）并重新登录。

<span id="1-安装-anyswarm"></span><span id="更新-cli"></span><span id="从源码构建并安装main"></span>

## 1. 安装 AnySwarm 与执行器后端

全局安装 AnySwarm CLI：

```bash
npm install -g @anyswarm/core
anyswarm --version
```

如果机器上还没有沙箱内执行器后端，请安装 **Pi**（推荐默认项，轻量且同时支持 Responses 与 Chat Completions 协议）或 **Codex**（需 Responses 接口）：

```bash
# 方案 A：Pi（推荐默认）
npm install -g @earendil-works/pi-coding-agent

# 方案 B：Codex
npm install -g @openai/codex
```

> 后续升级只需重新执行 `npm install -g @anyswarm/core@latest`（或运行 `anyswarm update` 查看升级指令）。如遇 `EACCES` 权限错误，可改用用户可写前缀安装：`npm install -g --prefix "$HOME/.local" @anyswarm/core@latest`，并将 `$HOME/.local/bin` 加入 `PATH`。

## 2. 初始化 OpenSandbox 并完成本地自检

在准备运行容器的机器上执行：

```bash
anyswarm setup
```

若同时安装了 Pi 与 Codex，可显式传入 `--backend pi` 或 `--backend codex` 跳过交互选择。

`anyswarm setup` 会检测操作系统、Node.js 与 Docker，拉起本地 OpenSandbox 服务（默认 `127.0.0.1:8080`），构建匹配的 Worker 镜像（预留最多 30 分钟，超时重试可复用 Docker 缓存层），并运行一次不消耗模型额度的受控冒烟测试，验证 Worker、Service Bridge、Model Gateway、文件导出与容器清理全链路。

之后可随时运行免费自检：

```bash
anyswarm doctor --smoke
```

预期返回 `"ok": true` 与 `"infrastructure": "ready"`。如需连接远程 OpenSandbox 或 Kubernetes 集群，请参阅 [Sandbox 隔离沙箱](sandbox.md)。

## 3. 运行第一个多智能体任务

配置模型端点与 API Key（密钥仅留在宿主机的 [Host Gateway](gateway.md) 内，绝不注入沙箱容器）：

```bash
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
export ANYSWARM_MODEL_TOKEN='<your-api-key>'
```

克隆一个轻量仓库，导出内置的 `subagents` Harness，让主 Agent 委派两个隔离子沙箱并行调研并汇总出 `report.md`：

```bash
git clone https://github.com/sindresorhus/p-limit.git ./handoff-input
anyswarm eject subagents --dir ./handoff
(
  cd ./handoff
  npm install
  npm start -- --config ./handoff-config.ts --cwd ../handoff-input \
    --prompt '为该仓库生成一份工程交接报告：分派两个子 Agent，一个负责梳理公开入口、导出类型与校验命令，另一个负责分析核心调度流程、状态与测试覆盖。两者分别返回带文件路径和行号的具体发现，由主 Agent 交叉核验引用后写入 report.md，不要修改源码。' \
    --output-dir ../runs
)
```

宿主机在启动时捕获 `./handoff-input` 快照，每个 Agent 在各自的私有副本中工作，最终只把 `report.md` 导出到 `./runs`，不会改动原目录。跑通后可将 `--cwd` 替换为你自己的代码目录。

## 4. 在 Trace Viewer 中检查运行过程

```bash
anyswarm trace --root ./runs --port 8787
```

在浏览器打开输出的本地地址（`http://127.0.0.1:8787`）。若运行在远程 Linux 服务器上，使用 SSH 端口转发：

```bash
ssh -N -L 8787:127.0.0.1:8787 user@your-host
```

打开页面后，建议分别核验三件事：
- **时间轴泳道：** 确认主 Agent 确实拉起了两个子 Agent 并行调研，且发现通过协作 Service 回传。
- **Files & Results：** 打开导出的 `report.md`，核对引用的文件路径与行号范围。
- **生命周期状态：** 分别查看业务结果、产物导出与容器清理回执。

## 5. 可选进阶 Demo：在本地试跑 AutoResearch

跑通基础示例后，你可以用普通模型 API 和一个轻量 Python 评分脚本，在任意本地目录试跑 AnySwarm 的旗舰自主研究闭环（无需重型 Benchmark 镜像）：

```bash
anyswarm eject autoresearch --dir ./research-local
cd ./research-local
npm install
```

将 `config.ts` 指向一个待优化的本地目录和确定性评分脚本（`eval.py`），设好 Peer 数量、时间窗口（如 10–15 分钟）和评测预算，运行后即可在 `anyswarm trace --root ./runs` 中查看每个候选 Patch、互评记录与宿主机权威打分。

> 提示：运行真实 Demo 会调用你的模型 API，启动多 Peer 任务前请先确认 `config.ts` 中的预算与超时上限。

## 下一步

- **[核心概念](concepts.md)** — 2 分钟掌握 AnySwarm 的六大核心构件。
- **[搭建第一个 SDK Harness](first-harness.md)** — 直接用 TypeScript 写一个最小双 Agent 系统。
- **[AutoResearch 旗舰拆解](autoresearch.md)** — 看六大 SDK 构件如何在真实自主研究闭环中协同工作。
