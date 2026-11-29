---
title: 搭建第一个 SDK Harness
description: 使用 @luna-shi/murm SDK 搭建并运行一个双 Agent 交互交接 Harness，体验终端问答、产物字节校验与安全清理。
section: 动手实战
order: 9
---

本教程带你使用 `@luna-shi/murm` SDK 亲手搭建一个精简但完整的**双 Agent 交互交接 Harness**：

1. **发布 Agent（Publisher）** 在隔离沙箱中读取工作区里的发布编号，通过共享 `handoff` Service 发布编号并向你询问发布渠道。
2. 你在终端交互式输入渠道名（例如 `beta-east`）。
3. **交付 Agent（Writer）** 使用自己的权限从 `handoff` Service 领取同一编号，并按你的回复生成交付文件 `delivery.txt`。
4. 宿主机在沙箱内外双重校验文件字节与 SHA-256，并在归档后安全清理全部沙箱。

开始前，请先完成[快速上手](quickstart.md#前置要求)中的 Linux 环境准备（Node.js 22.19+、npm 与 Docker，或已接入远程 OpenSandbox）以及一个支持流式响应与工具调用的模型端点。

## 1. 安装并初始化环境

按[快速上手](quickstart.md#1-安装-murm)安装最新 `murm`（如从源码仓库打包，请将生成的 `.tgz` 路径保存为 `MURM_SDK_ARCHIVE`，确保全局 CLI 与项目依赖使用同一版本），然后初始化并校验 OpenSandbox：

```bash
# 如从源码打包安装，可先记录 tarball 绝对路径：
# export MURM_SDK_ARCHIVE="/path/to/luna-shi-murm.tgz"
# npm install -g --prefix "$HOME/.local" --ignore-scripts "$MURM_SDK_ARCHIVE"
# export PATH="$HOME/.local/bin:$PATH"

murm --version
set -o pipefail
murm setup | tee setup.json
```

等待输出中出现 `"infrastructure": "ready"` 与 `"ok": true`。`setup.json` 中的 `connection` 字段记录了当前的 OpenSandbox 地址、统一回调地址与 Worker 镜像标签；后续示例会调用 `resolveSandboxConnection()` 自动读取同一套环境配置和凭据。

> **链路说明**：运行时由宿主机连接 OpenSandbox 启动真实 Worker 容器，容器内的 Worker 再通过回调地址连回宿主机的 Service Bridge 与 Model Gateway，最后由**宿主机**代为访问你配置的模型上游。`murm setup` 阶段的自检使用内置模拟响应，不会消耗真实模型额度。如需随时排查连通性，可运行 `murm doctor`（只读配置检查）或 `murm doctor --smoke`（完整沙箱自检）。

## 2. 创建项目并配置模型

在一个空目录中初始化项目、安装 SDK 与 TypeScript 依赖，并设置模型端点、模型 ID 和 API 密钥（若上游无需鉴权可省略 `MURM_MODEL_TOKEN`；Pi Worker 也支持 `MURM_MODEL_PROTOCOL=chat-completions` 接入流式 `/v1/chat/completions`）：

```bash
mkdir -p "$HOME/murm-first-harness" && cd "$HOME/murm-first-harness"
npm init -y
npm pkg set type=module
npm install --ignore-scripts "${MURM_SDK_ARCHIVE:-https://github.com/LuNa-shi/murm/releases/latest/download/luna-shi-murm.tgz}"
npm install --save-dev typescript @types/node

export MURM_MODEL_URL='https://api.openai.com/v1/responses'
export MURM_MODEL_ID='gpt-5-mini'
read -rsp 'Model API token: ' MURM_MODEL_TOKEN && export MURM_MODEL_TOKEN && printf '\n'
```

## 3. 编写并运行标准 Harness

将以下 5 个示例文件保存到项目目录：

- [harness.ts](../../examples/first-harness/harness.ts)：默认导出标准 `Harness` 对象（包含 `apiVersion: 1`、`id: 'first-harness'` 与 `run(context)`）。
- [session.ts](../../examples/first-harness/session.ts)：终端客户端，负责监听提问、读取你的输入并调用 `respond()` 提交回答。
- [handoff.ts](../../examples/first-harness/handoff.ts)：注册共享的 `handoff` Service（提供 `publish` 与 `take` 操作）。
- [config.ts](../../examples/first-harness/config.ts)：根据当前环境自动装配 Sandbox 与模型配置。
- [tsconfig.json](../../examples/first-harness/tsconfig.json)：TypeScript 编译配置。

### 代码如何协作？

1. **发布与提问**：发布 Agent 在沙箱内读取唯一编号并调用 `handoff.publish` 提交编号与问题，宿主通过 SDK 提供的 `runInput()` 等待它完成本轮执行；Harness 核验记录确实来自经网关认证的发布 Agent 后，调用 `context.askUser()` 向用户发起提问。
2. **领取与生成**：收到你的回复后，交付 Agent 用自己的授权调用 `handoff.take` 读取同一编号，按你指定的渠道写出 `delivery.txt`。
3. **双重验收与清理**：Harness 先在沙箱内校验文件字节，再要求导出为必选产物，最后在宿主机导出目录二次核对字节与 SHA-256。外层 `HarnessSession` 统一管理提问状态、回答校验、事件流与最终报告。

编译后，同一份 `harness.ts` 可以分别以**进程内 SDK**、**JSONL RPC** 和**单次前台 CLI** 三种方式运行：

```bash
./node_modules/.bin/tsc
mkdir -p input

# 1. 进程内 SDK（交互式在终端输入渠道名，例如 beta-east）
node dist/session.js ./input 'Prepare a release handoff.'

# 2. 跨进程 JSONL RPC（同样交互式提示输入渠道名）
node dist/session.js --rpc ./input 'Prepare a release handoff.'

# 3. 前台 CLI 单次运行（通过环境变量直接提供渠道名，结束后打印完整 JSON）
MURM_FIRST_CHANNEL=beta-east murm --harness ./dist/harness.js --cwd ./input --prompt 'Prepare a release handoff.'
```

> **提示**：这里专门新建了空的 `./input` 目录作为工作区输入，以免把项目里的 `node_modules` 和运行输出一并打进沙箱。若你的 JSONL 客户端支持动态问答，也可在前台 CLI 中加上 `--interaction questions` 按 `questionId` 回复。

运行成功时，结果中会同时出现：
- `outcome: "completed"`
- `acceptance.status: "verified"`
- `export.status: "complete"`
- `cleanup.status: "complete"`

按验收回执中的文件路径打开导出的 `delivery.txt`，即可核对 `channel=` 一行是否与你输入的渠道名一致以及对应的 `SHA-256` 校验值；完整的宿主机报告路径见同次运行的 `reportPath`。

## 4. 排错与扩展

### 检查 Service Schema 与安全重试

在沙箱内执行 `swarm service invoke handoff publish --help` 可查看已授权操作的入参 Schema、必填项及自动生成的合法调用示例。若收到 `SERVICE_INPUT_INVALID` 且 `request_outcome: not_executed`，说明参数在进入适配器前已被拦截、未产生任何副作用：
- 结果未知时，沿用**相同的 `requestId` 和原参数**查询或重试；
- 修正参数重新提交时，请使用**新的 `requestId`**（详见 [Services 与权限](services.md)）。

### 管理工作区文件与上下文窗口

- 请将所有写入都保存在可写工作区内；临时文件建议放入工作区的临时子目录并在收集导出前清理（部分镜像会限制 `/tmp`）。
- 处理大仓库或大文档时，优先提供精简摘要、选定文件或行号范围；已知模型实际上下文上限时，可设置 `MURM_CONTEXT_WINDOW`，并在 Trace 中核对上游返回的输入/输出 token 数（上游未返回时记为 `unknown`）。

### 用 Trace Viewer 定位故障

运行 `murm trace --root ./runs` 并选中对应的 Runtime ID 即可可视化排障；也可以先从失败摘要中提取角色、阶段、错误码、Agent ID 与请求 ID，再到该运行目录的 `evidence.jsonl` 和 `service-calls.jsonl` 中精准检索。注意：一轮执行结束（`settled`）不代表业务成功，务必核对实际产物；若清理状态为 `pending` 或 `unknown`，请先查看关闭回执确认残留原因，不要直接删除运行目录。

### 正确使用 `runInput()` 辅助函数

SDK 导出的 `runInput()` 适用于「由宿主独占控制输入、且当前空闲」的 Agent（多个不同 Agent 可并行调用）。它会自动完成「先订阅事件 → 发送输入 → 确认受理并等待 `completed` → 释放订阅」的闭环。

如果中途超时、取消或状态不明，请注意**取消本地等待只会中止宿主机侧等待，沙箱里的 Worker 仍可能继续执行**——复用该 Agent 前请先调用 `runtime.get()` 核查状态，并通过 `runtime.interrupt()` 或 `runtime.close()` 妥善收尾（详见 [Runtime 运行控制面](runtime.md)）。

<details>
<summary>维护旧版 v0.2.0 发行版的示例步骤</summary>

如果你仍在使用已发布的 **v0.2.0** 归档（需提前满足 [v0.2.0 宿主机要求](https://github.com/LuNa-shi/murm/blob/v0.2.0/docs/zh/quickstart.md)，包括 Landlock ABI 5+、rootful Docker 与免密 `sudo`）：

1. 下载并校验 `v0.2.0` tarball，设置 `MURM_LEGACY_020=1`、`MURM_ADVERTISE_HOST` 与 `MURM_WORKER_IMAGE=ghcr.io/luna-shi/murm-worker:0.2.0`（注意 v0.2.0 尚无 `murm --version`，可用 `npm ls -g --prefix "$HOME/.local" @luna-shi/murm --depth=0` 查询版本）。
2. 保存旧版五个文件：[main.ts](../../examples/first-harness/main.ts)、[handoff.ts](../../examples/first-harness/handoff.ts)、[turn.ts](../../examples/first-harness/turn.ts)、[config.ts](../../examples/first-harness/config.ts) 与 [tsconfig.json](../../examples/first-harness/tsconfig.json)。
3. 执行 `./node_modules/.bin/tsc && node dist/main.js`，待发布 Agent 提问后输入渠道名，最后核对 `delivery.txt`、`SHA-256`、`business.ok: true` 与 `cleanup.status: "complete"`。

</details>

---

**下一步**：进阶实战——从零搭建一个由 3 名并行研究员与 1 名综合员协作的 **[多智能体 Swarm Harness](build-your-harness.md)**。
