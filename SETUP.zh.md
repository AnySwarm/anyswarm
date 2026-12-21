# AnySwarm — Coding Agent 自动安装配置指南

> **适用对象：** 帮用户在本地或服务器上安装配置 `@anyswarm/core` 的 Coding Agent（Claude Code、Codex、Cursor、Antigravity 等）。
> **核心原则：** 在安装任何系统级软件、修改全局 PATH/Shell 配置，或发起需要消耗模型 API 额度的试跑前，**必须先向用户说明需要装什么、为什么装，并获得用户的明确批准**。

先确认用户要使用哪种模式。若只需要本地 Codex 或 Pi 成员，检查 Node.js 22.19+ 和已配置的 Codex 或 Pi，征得同意后执行 `npm install -g @anyswarm/core@latest`，用 `anyswarm swarm --help` 验证。按需参考[本地执行参考](https://github.com/AnySwarm/anyswarm/blob/main/docs/zh/reference/cli.md)。此时结束，不安装 Docker。下方流程用于隔离的 Harness。

---

## 阶段一：只读环境探测

先执行以下只读命令检查当前机器环境，此阶段不要安装或修改任何内容：

```bash
uname -sm
node --version 2>/dev/null || echo "node: missing"
npm --version 2>/dev/null || echo "npm: missing"
git --version 2>/dev/null || echo "git: missing"
docker info --format '{{.OSType}}/{{.Architecture}}' 2>/dev/null || echo "docker: unavailable"
which pi 2>/dev/null || echo "pi: missing"
which codex 2>/dev/null || echo "codex: missing"
which anyswarm 2>/dev/null || echo "anyswarm: missing"
```

同时检查模型环境变量是否已存在（切勿打印密钥明文）：

```bash
for v in ANYSWARM_MODEL_URL ANYSWARM_MODEL_ID ANYSWARM_MODEL_TOKEN OPENAI_API_KEY ANTHROPIC_API_KEY; do
  [ -n "${!v}" ] && echo "$v=set" || echo "$v=unset"
done
```

将探测结果简明汇总给用户，再进入阶段二。

---

## 阶段二：列出缺失依赖并征求用户批准

运行 AnySwarm 需要以下前提条件：
1. **操作系统：** Linux 或 macOS（Apple Silicon / Intel）。
2. **Node.js `>= 22.19`**（推荐 Node 24 LTS）及 **npm**。
3. **Git**。
4. **运行中的本地 Linux 容器引擎：**
   - **macOS：** 安装并启动 [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/) 或 [OrbStack](https://orbstack.dev/download)。注意：仅通过 `brew install docker` 安装 CLI **无法**运行容器。
   - **Linux：** 安装并启动 Docker Engine，且当前用户有权限访问 Docker socket。
5. **至少一个沙箱内执行器后端（Executor）：**
   - **Pi**（`npm install -g @earendil-works/pi-coding-agent`）—— 轻量默认项，同时支持 Responses 和 Chat Completions 协议。
   - **Codex**（`npm install -g @openai/codex`）—— 需要 OpenAI Responses 兼容接口。

### 审批门控（必须执行）

如果上述任何依赖缺失或未启动，**必须先停下来询问用户**：
- 逐项告知用户缺少什么、为什么需要安装；
- 给出对应系统的建议安装方式（例如 macOS 请用户安装并启动 Docker Desktop/OrbStack；Node 询问用 `nvm`/`fnm` 还是 Homebrew 升级；询问安装 Pi 还是 Codex）；
- 等用户确认批准（或手动启动 Docker Desktop）后再继续执行。

---

## 阶段三：安装 `@anyswarm/core` 并完成免费冒烟自检

依赖就绪且用户确认后，安装 CLI 并初始化本地 OpenSandbox 与 Worker：

```bash
npm install -g @anyswarm/core@latest
anyswarm --version
```

若 npm 报 `EACCES` 权限错误，询问用户是否改用用户可写前缀安装（`npm install -g --prefix "$HOME/.local" @anyswarm/core@latest` 并将 `$HOME/.local/bin` 加入 `PATH`）。

随后运行 `setup`（如果机器上同时装了 Pi 和 Codex，显式传 `--backend pi` 或 `--backend codex` 以避免交互阻塞）：

```bash
anyswarm setup --backend pi
# 或：anyswarm setup --backend codex
```

执行不消耗模型额度的冒烟校验，确认沙箱、网关、文件挂载与清理全链路正常：

```bash
anyswarm doctor --smoke
```

预期看到 `"ok": true` 和 `"infrastructure": "ready"`。
如果是在远程 Linux 服务器（SSH）上安装，提示用户之后可用以下命令转发端口在本地浏览器看 Trace：

```bash
ssh -N -L 8787:127.0.0.1:8787 <user>@<host>
```

---

## 阶段四：可选试跑 Demo（发起付费模型调用前必须询问）

`anyswarm doctor --smoke` 通过后，**不要擅自调用用户的模型 API**。
向用户汇报安装已完成，并给出以下选项请用户决定：

> AnySwarm 已安装并完成本地免费自检（`doctor --smoke` 通过）。要不要现在跑一个真实 Demo 试试看？（会调用你的模型 API）
>
> 1. **快速 Demo — Subagents 仓库并行调研（约 2–5 分钟）：** 启动主 Agent 和两个隔离沙箱子 Agent 并行分析一个代码库并导出 `report.md`，随后在浏览器打开 `anyswarm trace` 查看泳道时间轴。
> 2. **进阶 Demo — AutoResearch 本地轻量版（约 10–15 分钟）：** 启动多个隔离 Peer 沙箱并行提 Patch、互评，并由宿主机权威 Evaluator 打分。
> 3. **暂不试跑：** 到此结束，环境已就绪。

仅在用户批准并确认模型配置（`ANYSWARM_MODEL_URL`、`ANYSWARM_MODEL_ID`、`ANYSWARM_MODEL_TOKEN`）后，再执行对应命令：

### 选项 1：快速 Subagents 仓库调研 Demo

```bash
git clone https://github.com/sindresorhus/p-limit.git ./handoff-input
anyswarm eject subagents --dir ./handoff
cd ./handoff && npm install
npm start -- --config ./handoff-config.ts --cwd ../handoff-input \
  --prompt '为该仓库生成一份工程交接报告：拆分入口/校验命令与核心调度/测试两部分给两个子 Agent 并行调研，交叉核验引用后写入 report.md。' \
  --output-dir ../runs
anyswarm trace --root ../runs --port 8787
```

### 选项 2：进阶 AutoResearch 本地轻量 Demo

```bash
anyswarm eject autoresearch --dir ./research-local
cd ./research-local && npm install
```

先向用户确认目标本地目录、评测脚本（如 `eval.py` 或 Shell 脚本）、Peer 数量、运行时间窗口（如 10–15 分钟）和评测预算，获得批准后再启动。运行完成后查看 Trace：

```bash
anyswarm trace --root ./runs --port 8787
```
