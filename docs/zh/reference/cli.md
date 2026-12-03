---
title: CLI 参考
description: 宿主机 AnySwarm 命令行、统一环境变量表、容器内 swarm CLI 及源码前台运行器的完整参数参考。
section: 参考手册
order: 16
---

宿主命令为 `anyswarm`。无参数时显示 Quickstart，命令加上 `--help` 可查看选项。Worker 内的 Agent 通过 `swarm` 调用 Bridge 上的 Service。

## 宿主命令

| 用途 | 命令 |
| --- | --- |
| 准备和验证本地环境 | `anyswarm setup`、`anyswarm doctor --smoke` |
| 升级 CLI | `anyswarm update` 打印当前全局安装对应的 npm 升级命令。在同一 Node/npm 环境下执行该命令。 |
| 运行可编辑 Harness | `anyswarm run ./project.ts --cwd ./input --config ./config.ts --prompt "检查项目"` |
| 运行内置 Harness 或连接客户端 | `anyswarm --harness subagents --prompt "读取 README.md" --output-dir ./runs`，或 `anyswarm --harness subagents --mode rpc` |
| 导出源码与精确绑定的 SDK | `anyswarm eject example --dir ./my-harness` |
| 查看记录或恢复待清理资源 | `anyswarm trace --root ./runs --port 8787 --open`、`anyswarm recover --run-dir <dir> --config <module>` |

`anyswarm --version` 显示已安装版本。安装方式、本地准备和连接已有 OpenSandbox 的步骤见[快速上手](../quickstart.md)。

## 运行 Harness

参数可为内置名称、显式 TypeScript 或 ESM 路径，也可为从启动目录解析的 npm 包。内置名称有 `subagents`、`autoresearch`、`taskpool`、`peermesh`、`substrate`、`lead-worker`、`notes` 和 `messages`。项目默认为启动目录，`--cwd` 可指定其他目录，`--config` 可指定可信模块，`--output-dir` 可指定 Run 记录根目录。

单次运行由 prompt 开始。直接用 `run` 启动源码 Harness 时，可以省略 prompt 并使用默认值。标准输出连接终端时，显示 Run、Agent 和可见的 Service 阶段，产物路径、清理状态，以及查看 Trace 的命令。重定向标准输出时，只输出一条 JSON 结果或启动错误。源码和 Harness 诊断写到标准错误。`run` 也可执行普通的可信源码脚本，并传递原始参数。

多轮客户端使用 `--mode rpc`。收到 JSONL 的 `ready` 后，发送带 `cwd` 和 `prompt` 的 `run` 请求。Harness 支持交互生命周期时可传 `--lifetime interactive`，客户端能回答问题时可传 `--interaction questions`。回应、事件和最终结果写到标准输出。用 `describe` 查询控制能力，用 `stop` 开始清理。[HarnessSession 示例](../../../examples/harness-session/README.md)

导出后，在导出目录执行 `npm install`，再用项目本地 CLI 启动可编辑入口，例如 `npm run start -- --prompt "检查项目"`。[Code](../../../examples/code/README.md) 和 [Personal](../../../examples/super/README.md) 展示进阶 SDK 用法。

### AutoResearch

AutoResearch 是非交互研究示例。在独立 Sandbox 中启动平级成员，通过研究 Service 协作，并将候选、train 和 final 记录保留在 [Trace Viewer](../trace-viewer.md)。

```sh
anyswarm --harness autoresearch --config ./research.ts --prompt "研究目标" --output-dir ./runs
```

[AutoResearch 指南](../../../examples/autoresearch/README.md)包含固定版本的 FrontierCS-2 demo 准备步骤及源码导出方式。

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
