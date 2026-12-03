---
title: CLI 参考
description: 宿主机 AnySwarm 命令行、统一环境变量表、容器内 swarm CLI 及源码前台运行器的完整参数参考。
section: 参考手册
order: 16
---

`@anyswarm/core` 提供同义宿主入口 **`anyswarm`** 和 **`anys`**，安装、更新、帮助与版本行为一致。Worker 容器中的 **`swarm`** 用于通过 Bridge 调用 Service。

下文的 流式终端、通用加载器、`run` 和 `eject` 需要[当前源码构建的版本](../quickstart.md#从源码构建并安装main)。使用公开包时请参阅 [v0.5.0 CLI 参考](https://github.com/AnySwarm/anyswarm/blob/v0.5.0/docs/zh/reference/cli.md)。

## 宿主机 CLI（`anyswarm`）

### 子命令一览

| 命令 | 用途 |
| --- | --- |
| `anyswarm` / `anys` | 在交互终端打开流式输入框 |
| `anys -u <harness> [prompt]` | 选择内置 Harness、已安装的包或本地模块 |
| `anys -u <harness> --headless [prompt]` | 以 JSONL 输出 Session 动态与最终结果 |
| `anys -u <harness> --rpc` | 打开标准输入输出上的 HarnessSession RPC 协议 |
| `anys -u <harness> --cmd "/action [args]"` | 执行模块声明的独立 Slash Action |
| `anys run ./harness.ts [arguments]` | 直接运行多文件 TypeScript 与公开 SDK 依赖 |
| `anys eject <code\|autoresearch\|super\|example> --dir <target>` | 导出完整 TypeScript 作者源码并绑定 SDK 来源 |
| `anyswarm --version` | 输出当前安装的 `@anyswarm/core` 版本 |
| `anyswarm setup [--mode existing\|local] [--endpoint <url>] [--public-url <url>] [--backend pi\|codex] [--backend-path <executable>] [--backend-version <version>] [--config <module>]` | 本地启动托管 OpenSandbox 并自动生成密钥（`--mode local`），或验证并保存已有 OpenSandbox 连接（`--mode existing`）；`local` 模式同时准备并探测所选 Worker 镜像 |
| `anyswarm doctor [--config <module>] [--smoke]` | 只读诊断配置与 Lifecycle 鉴权；加 `--smoke` 拉起真实 Pi/Codex Worker 运行端到端冒烟验证 |
| `anyswarm update` | 校验、暂存并启用托管安装的最新稳定 CLI。全局 npm 安装会显示适用于当前 prefix 的更新命令 |
| `anyswarm --harness <module> --prompt <text> [options]` | 在前台对项目目录运行内置、本地 TypeScript/ESM 或 npm 包 Harness |
| `anyswarm --harness <module> --mode rpc [options]` | 通过 JSONL `stdin`/`stdout` 以 RPC 模式运行 Harness，支持 `ready`、`run`、`status`、`stop` 与成员控制 |
| `anyswarm recover --run-dir <dir> --config <module>` | 在同主机、同次启动归属下对持久化 Run 执行仅清理恢复并输出最终回执 |
| `anyswarm trace [--root] <runs-dir> [--port 8787] [--open]` | 在 `127.0.0.1` 启动内置浏览器 [Trace Viewer](../trace-viewer.md) |

### 流式终端

在终端运行 `anys` 后输入 `/use <harness> [prompt]`。安装包含相应应用时，可用 `/code`、`/super` 或 `/autoresearch` 快捷进入。也可以选可信的本地文件（如 `/use ./harness.ts`）或当前目录下安装的包。`anys -u ./harness.ts "任务"` 会直接选择 Harness 并提交首轮输入。用 `--config ./config.ts` 指定可信配置，或在界面里通过 `/config`、`/doctor` 排查启动问题。

在 Linux 主机的项目目录运行 `anys -u code [任务]`，主 Agent 会直接编辑。需要并行时，可以在对话里要求它派子 Agent。Code 会话运行时，`/diff` 显示最近一轮的文件、补丁预览和保存位置。`/agents` 可查看成员，`@<编辑器> <消息>` 可引导运行中的成员，`/stop <编辑器>` 可停止该成员。用 `/y` 或 `/n` 回应内联确认，用 `/reply <ID> <答复>` 回答问题。[Code 快速上手](../../../examples/code/README.md)

顶栏显示 Run 阶段、Agent 计数和工作目录或业务摘要，中间滚动显示消息和活动。输入框固定在底部，边框标出当前 Harness 和已选定的 Agent。改变终端尺寸时，文本重新换行，未提交的内容会保留。Enter 提交，Alt+Enter 换行，Tab 补全命令。

| 输入 | 行为 |
| --- | --- |
| `/use <harness> [prompt]` | 切换模式。前台 Run 正在执行时，输入 `/y` 确认停止并等待清理后切换。 |
| `/agents`、`/target <agent\|main>` | 查看成员与控制能力。上下键选中后按 Enter 锁定目标，也可以直接指定。 |
| `@agent 消息`、`/to agent 消息` | 给指定成员发送 steer。用 `/to agent --follow-up 消息` 排入后续轮次。 |
| `/stop [agent]`、Ctrl+C | 停止指定成员或整个 Run。Ctrl+C 中断目标 Agent 的轮次或取消当前选择。 |
| `/y`、`/n`、`/reply [id] <answer>` | 回答内联决策。有多个确认项时可用 `/approve <id>` 或 `/reject <id>`。 |
| `/status` | 查看 Run 和产物路径。 |
| `/trace [记录目录]` | 启动本地 Trace Viewer 并打印 URL。指定目录可切换记录来源。前台模式默认可查看同一输出根目录下的连续 Run。 |
| `/quit` | 等待前台 Run 清理后退出。观察后台 Session 时只断开终端，后台仍继续运行，也可提交 `q`。 |

标准输入或输出重定向时，`-u` 自动走无头 JSONL。裸命令在非 TTY 时提示用法。显式 `--harness H --mode foreground` 和 `--mode rpc` 保留原有传输格式。`anys run <harness> [prompt]` 在交互终端中打开同一个界面。普通 TypeScript 脚本可继续接收自己的 argv。在管道中，无参数或使用旧式 `--prompt` 启动的本地任务 Harness 输出一条前台 JSON 结果。导出项目通过 `npm install` 和 `npm run start` 使用匹配的项目本地 CLI。

Harness 可以在 `inputDescriptor.commands` 里声明补全提示。活跃 Session 中未匹配的 Slash 命令会作为文本传给 Harness 的输入处理器。需要在 Session 创建前提供命令时，可导出 `slashActions`，例如 `export const slashActions = { prepare: ({ args }) => ({ prepared: args }) }`。可在输入框或用 `anys -u H --cmd '/prepare example'` 调用。[应用模块契约](../../architecture/25-foreground-tui.md)

### Personal GitHub Inbox

在输入框选择 `/super`，再执行 `/setup --repo owner/project`、`/start` 和 `/jobs`。用 `/ask #123 <内容>` 或 `@router #123 <内容>` 向 Router 提交工作。界面显示 Router 的问题以及补丁和 Reviewer 意见。用 `/answer #123 <答案>`、`/approve #123` 或 `/reject #123 [原因]` 处理，也可以用无歧义的工作 ID 前缀。非交互调用使用 `anys -u super --cmd '/jobs #123'`。凭据、权限、停止和源码导出见 [Personal 快速上手](../../../examples/super/README.md)。

### 运行 Harness（`anyswarm --harness`）

```bash
# 对当前目录前台运行内置 Subagents
anyswarm --harness subagents --prompt "修复解析器并补充测试"

# 显式指定目标目录、配置模块与输出根目录
anyswarm --harness taskpool \
  --cwd ./my-project \
  --config ./taskpool.config.ts \
  --output-dir ./runs \
  --prompt "修复所有失败的单元测试"

# 运行你自定义打包的本地 TypeScript/ESM Harness 模块
anyswarm --harness ./review-harness.ts --prompt "审计错误处理分支"

# JSONL RPC 模式（收到 ready 后发送 {"id":"1","operation":"run","input":{"cwd":"...","prompt":"..."}}）
anyswarm --harness subagents --mode rpc --output-dir ./runs
```

- **内置 Harness 名称**：`subagents`、`taskpool`、`peermesh`、`substrate`、`lead-worker`、`notes`、`messages`。
- **模块解析规则**：可传内置名称、显式 `.ts`/`.mts` 或 ESM 路径，或当前启动目录已安装的 npm 包名。
- **RPC 协议（`--rpc` 或 `--mode rpc`）**：`stdout` 输出 JSONL 协议帧，`stderr` 输出诊断信息。收到 `ready` 后发送包含 `cwd` 与 `prompt` 的 `run` 请求启动任务。

### 会话选项与控制命令

- **生命周期（`--lifetime task|interactive`）**：默认为单次任务模式 `task`；Subagents 等支持持续对话的 Harness 可选 `interactive`，保留会话直到截止时间或收到 `stop`。
- **人机问答（`--interaction none|questions`）**：默认 `none`；设为 `questions` 表示客户端支持在运行中途响应 Agent 发起的授权提问。
- **消息通道**：带 `--prompt` 的前台命令会立即发起工作；在 `interactive` 或 `questions` 模式下，后续控制命令通过 JSONL 通道交互。`--rpc` 或 `--mode rpc` 则等待 `run` 命令后再启动。
- **支持的操作**：`describe`（查询能力）、`status`（读取快照）、`answer`（按 `questionId` 回答提问）、`stop`（收尾整次 Run）；成员查询与控制包括 `agent.getState`、`agent.getStats`、`agent.getMessages` 以及 `agent.configure`、`agent.compact`、`agent.abortRetry`、`agent.clearQueue`、`agent.send`、`agent.interrupt`、`agent.stop`（实际开放范围由具体 Harness 与执行器决定）。最终结果会分别记录报告保存状态与清理事实。

### AutoResearch

```sh
anys -u autoresearch --cmd /prepare
anys -u autoresearch
```

在终端输入 `/demo frontiercs2`。四名平级 Kimi K3 成员并行研究，终端显示关键活动和实时 Trace 链接。运行时可用 `@peer-2 <建议>`、`/interrupt peer-2` 或 `/stop peer-2` 控制一个成员。无界面运行使用 `anys -u autoresearch --cmd '/demo frontiercs2'`。

用 `anys -u autoresearch --config ./research.ts "研究目标"` 配置自定义可信评测器，或用 `anys eject autoresearch` 导出源码。[快速上手](../../../examples/autoresearch/README.md)

## 统一环境变量清单

内置 CLI Harness（`subagents`、`taskpool`、`notes`、`messages`）共享同一套宿主机环境变量。OpenSandbox 连接由统一解析器处理，标准变量优先于旧的 Harness 专属别名：

| 变量名 | 默认值 | 用途 |
| --- | --- | --- |
| `ANYSWARM_MODEL_URL` | *（必填）* | 兼容流式 OpenAI Responses 的模型端点（以 `/v1/responses` 结尾） |
| `ANYSWARM_MODEL_TOKEN` | *（可选）* | 上游模型 Bearer 密钥，仅保留在宿主机 Model Gateway |
| `ANYSWARM_MODEL_PROVIDER` | `openai` | Pi/Codex 路由的提供方名称（支持任意自定义 provider） |
| `ANYSWARM_MODEL_ID` | `gpt-5.4` *（Pi）* | 传给上游端点的模型 ID（当 `ANYSWARM_EXECUTOR=codex` 时必填） |
| `ANYSWARM_EXECUTOR` | `pi` | 执行器后端：`pi` 或 `codex` |
| `ANYSWARM_WORKER_IMAGE` | 当前 SDK 的本地 Worker | 管理员提供的兼容 Worker，可显式指定 |
| `OPEN_SANDBOX_ENDPOINT` | `http://127.0.0.1:8080/v1` | OpenSandbox Lifecycle 端点，优先于 `anyswarm setup` 保存的连接 |
| `OPEN_SANDBOX_API_KEY` | *保存的连接* | OpenSandbox 管理凭据 |
| `ANYSWARM_RUNTIME_PUBLIC_URL` | *保存值或本地发现* | Sandbox 可达的统一 Runtime 回调地址（支持反向代理前缀） |
| `ANYSWARM_ADVERTISE_HOST` | *本地发现* | 高级回调宿主地址覆盖 |

> `PeerMesh`、`Substrate` 与 `Lead-Worker` 还需要额外的外部设施配置（如 Gitea、Mattermost、Board MySQL DSN 或 Lean 工具链路径），请参见 [内置 Harness](../harnesses/index.md) 下对应页面。

## 容器内 CLI（`swarm`）

每个沙箱内预装了 `swarm` 可执行程序，通过 Core 注入的受保护环境变量（`ANYSWARM_BRIDGE_URL`、`ANYSWARM_BRIDGE_TOKEN`、`ANYSWARM_BRIDGE_CONTRACT_VERSION=2`）与宿主机 Service Bridge 通信：

```bash
# 发现获准调用的 Services 并查看完整 JSON Schema
swarm service list
swarm service view <service-id> --json

# 调用已授权操作（支持具名参数、--input 文件或 --stdin）
swarm <service> <operation> --input payload.json --request-id <unique-id>
swarm <service> <operation> --stdin --request-id <unique-id>
swarm service invoke <service-id> <operation> --input payload.json --request-id <unique-id>

# 内置 agent 控制（需在 Profile.services.agent 中显式授权）
swarm agent spawn --profile worker --text 'Audit src/parser.ts' --fork true --request-id child-1
swarm agent get <agent-id>
swarm agent send <agent-id> --text 'Focus on error paths' --mode steer --wake-if-idle false --request-id steer-1
swarm agent stop <agent-id> --request-id stop-1
```

`swarm service invoke` 把 `ServiceReply` 写入 stdout。`ok: true` 时退出 0，`ok: false` 时退出 1。业务值在 `.result`，可用的 Bridge 调用身份与结果状态在 `.meta`。已有的具名兼容命令保留原输出和退出约定。

### `swarm` 退出码

| 退出码 | 含义 |
| --- | --- |
| `0` | 操作执行成功 |
| `1` | 传输、Bridge 或 Service 运行时错误 |
| `2` | 命令行参数或 JSON Schema 契约错误 |
| `3` | 检查器成功完成但返回业务失败判定（`fail` / `failed` / `source_failure` / `mathematical_failure` / `incorrect`） |

## 仓库前台运行器（从源码使用）

在已构建的 `anyswarm` 源码仓库中开发或运行 `taskpool`/`peermesh` 评测夹具时，还可以使用以下两个开发者脚本（通过 `stdin` JSON 行支持 `status`、`kickoff`、`input`、`wait`、`stop`）：

```bash
node dist/scripts/run-harness.js --config <host-config.ts>
node dist/scripts/read-harness-result.js --run-directory <dir> --runtime-id <id>
```

`runInput`、`runWithReport` 和旧结果读取函数 `readHarnessResult` 均可从 `@anyswarm/core` 包根导入。

## `anyswarm recover`（持久化恢复清理）

```bash
anyswarm recover --run-dir /private/runs/original-runtime-id --config /private/recovery.ts
```

配置模块应默认导出原始 Runtime options 对象，或返回该对象的零参数异步工厂。该命令仅以清理模式恢复控制权、调用 `close()` 并打印清理回执；只有确认清理完成时才会以退出码 `0` 结束。执行恢复要求满足同主机、同次启动（same-host, same-boot）的独占写入归属且持久化配置匹配；账本会继续跟踪未完成清理的资源，直至对账确认执行已停止且资源已删除。必需导出失败时，在回执中的 `expiresAt` 前重试。详见 [Runtime 持久化恢复](../runtime.md#6-持久化恢复与-kubernetes)。
