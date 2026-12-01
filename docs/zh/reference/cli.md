---
title: CLI 参考
description: 宿主机 AnySwarm 命令行、统一环境变量表、容器内 swarm CLI 及源码前台运行器的完整参数参考。
section: 参考手册
order: 16
---

`@luna-shi/anyswarm` 包含两个可执行命令：**`anyswarm`**（运行在可信 Linux 宿主机上）与 **`swarm`**（预装在 Worker 容器内，供 Agent 经 Service Bridge 调用共享服务）。

## 宿主机 CLI（`anyswarm`）

### 子命令一览

| 命令 | 用途 |
| --- | --- |
| `anyswarm` | 在终端或非交互模式下打印帮助并成功退出 |
| `anyswarm --version` | 输出当前安装的 `@luna-shi/anyswarm` 版本 |
| `anyswarm setup [--mode existing\|local] [--endpoint <url>] [--public-url <url>] [--backend pi\|codex] [--backend-path <executable>] [--config <module>]` | 本地启动托管 OpenSandbox 并自动生成密钥（`--mode local`），或验证并保存已有 OpenSandbox 连接（`--mode existing`）；`local` 模式同时准备并探测所选 Worker 镜像 |
| `anyswarm doctor [--config <module>] [--smoke]` | 只读诊断配置与 Lifecycle 鉴权；加 `--smoke` 拉起真实 Pi/Codex Worker 运行端到端冒烟验证 |
| `anyswarm update` | 校验、暂存并启用托管安装的最新稳定 CLI。全局 npm 用户可通过官方安装器切换一次 |
| `anyswarm --harness <module> --prompt <text> [options]` | 在前台对项目目录运行内置、本地 ESM 或 npm 包 Harness |
| `anyswarm --harness <module> --mode rpc [options]` | 通过 JSONL `stdin`/`stdout` 以 RPC 模式运行 Harness，支持 `ready`、`run`、`status`、`stop` 与成员控制 |
| `anyswarm recover --run-dir <dir> --config <module>` | 在同主机、同次启动归属下对持久化 Run 执行仅清理恢复并输出最终回执 |
| `anyswarm trace [--root] <runs-dir> [--port 8787] [--open]` | 在 `127.0.0.1` 启动内置浏览器 [Trace Viewer](../trace-viewer.md) |

脚手架命令已移除。已有自定义 host 可用 `node main.js config.js '任务内容'` 显式执行，或用 `node main.js config.js --interactive` 使用原有终端入口。已经导出 Harness 的项目可用 `anyswarm --harness ./project.js --config ./config.js --cwd ./input --prompt '任务内容'`。正式 TUI 由 [#280](https://github.com/AnySwarm/anyswarm/issues/280) 跟踪。

### 运行 Harness（`anyswarm --harness`）

```bash
# 对当前目录前台运行内置 Subagents
anyswarm --harness subagents --prompt "修复解析器并补充测试"

# 显式指定目标目录、配置模块与输出根目录
anyswarm --harness taskpool \
  --cwd ./my-project \
  --config ./taskpool.config.mjs \
  --output-dir ./runs \
  --prompt "修复所有失败的单元测试"

# 运行你自定义打包的本地 ESM Harness 模块
anyswarm --harness ./review-harness.mjs --prompt "审计错误处理分支"

# JSONL RPC 模式（收到 ready 后发送 {"id":"1","operation":"run","input":{"cwd":"...","prompt":"..."}}）
anyswarm --harness subagents --mode rpc --output-dir ./runs
```

- **内置 Harness 名称**：`subagents`、`taskpool`、`peermesh`、`substrate`、`lead-worker`、`notes`、`messages`。
- **模块解析规则**：可传内置名称、显式 `.mjs`/ESM `.js` 路径，或当前启动目录已安装的 npm 包名。
- **RPC 协议（`--mode rpc`）**：`stdout` 输出 JSONL 协议帧，`stderr` 输出诊断信息。收到 `ready` 后发送包含 `cwd` 与 `prompt` 的 `run` 请求启动任务。

### 会话选项与控制命令

- **生命周期（`--lifetime task|interactive`）**：默认为单次任务模式 `task`；Subagents 等支持持续对话的 Harness 可选 `interactive`，保留会话直到截止时间或收到 `stop`。
- **人机问答（`--interaction none|questions`）**：默认 `none`；设为 `questions` 表示客户端支持在运行中途响应 Agent 发起的授权提问。
- **消息通道**：带 `--prompt` 的前台命令会立即发起工作；在 `interactive` 或 `questions` 模式下，后续控制命令通过 JSONL 通道交互。`--mode rpc` 则等待 `run` 命令后再启动。
- **支持的操作**：`describe`（查询能力）、`status`（读取快照）、`answer`（按 `questionId` 回答提问）、`stop`（收尾整次 Run）；成员查询与控制包括 `agent.getState`、`agent.getStats`、`agent.getMessages` 以及 `agent.configure`、`agent.compact`、`agent.abortRetry`、`agent.clearQueue`、`agent.send`、`agent.interrupt`、`agent.stop`（实际开放范围由具体 Harness 与执行器决定）。最终结果会分别记录报告保存状态与清理事实。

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
node dist/scripts/run-harness.js --config <host-config.mjs>
node dist/scripts/read-harness-result.js --run-directory <dir> --runtime-id <id>
```

`runInput`、`runWithReport` 和旧结果读取函数 `readHarnessResult` 均可从 `@luna-shi/anyswarm` 包根导入。

## `anyswarm recover`（持久化恢复清理）

```bash
anyswarm recover --run-dir /private/runs/original-runtime-id --config /private/recovery.mjs
```

配置模块应默认导出原始 Runtime options 对象，或返回该对象的零参数异步工厂。该命令仅以清理模式恢复控制权、调用 `close()` 并打印清理回执；只有确认清理完成时才会以退出码 `0` 结束。执行恢复要求满足同主机、同次启动（same-host, same-boot）的独占写入归属且持久化配置匹配；账本会继续跟踪未完成清理的资源，直至对账确认执行已停止且资源已删除。必需导出失败时，在回执中的 `expiresAt` 前重试。详见 [Runtime 持久化恢复](../runtime.md#6-持久化恢复与-kubernetes)。
