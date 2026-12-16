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

## 在当前会话里调用 FreeSwarm

使用 Linux 或 macOS、Node 22.19 及以上版本，推荐 Node 24。仅在可信项目内运行。本机模式需要已登录且可用的 Codex 或 Pi，无需 Docker 或 AnySwarm 模型网关。每名成员都会消耗模型额度，且可能直接改动现有文件。先看一眼当前的 Git 修改。

安装 CLI 后即可使用。需要 Codex 的技能和工具时，再执行最后两条命令。

```sh
npm install -g @anyswarm/core@latest
core="$(npm root -g)/@anyswarm/core"
codex plugin marketplace add "$core"
codex plugin add anyswarm@anyswarm-local
```

在目标项目中打开 Codex，调用 swarm 技能。例如，“开两个同伴排查 parser 的回归问题，别碰 tokenizer，15 分钟后停止。” 插件通过 `anyswarm swarm mcp` 暴露九个工具，附带协作示例。先用 `swarm_list` 确认目录。若编辑器给 MCP 的目录不对，改在正确目录里执行 CLI。不要在目标中写入密钥。

### 跑一次完整流程

```sh
# 在目标项目执行。示例用 jq 提取运行 ID。
run=$(anyswarm start --agents 2 --max-agents 4 --time 15m "复现并修复 parser 回归，保留我的修改" | jq -er .run)
anyswarm list "$run"
anyswarm send "$run" "tokenizer 交给我。检查此前是否已改动该模块。"
anyswarm spawn "$run" --workspace worktree "试另一种修复，跑 parser 测试"
anyswarm inspect "$run" --member a3
anyswarm send "$run" --member a1 "把最小复现放进共享目录"
# 仅在该成员仍运行时中断，之后可用 send 继续
anyswarm interrupt "$run" --member a1
anyswarm stop "$run" --member a3
anyswarm close "$run"
```

也可使用完整形式 `anyswarm swarm <action>`。命令输出 JSON。在同一目录用 `anyswarm list` 找回运行 ID，用 `anyswarm list "$run" --watch` 持续观察。按 Ctrl-C 只退出观察。启动回执表示已保留名额。检查成员是否启动失败，用 inspect 读取最近回复。消息已接收或成员空闲都无法证明测试通过，交付时应复核实际差异并重跑验收命令。

- `create "目标"` 建立空队伍，`start` 默认启动两名成员，`spawn` 默认添加一名。用 `--agents N` 指定本次数量。用 `--max-agents N` 限制占用名额，默认 6，最多 32。空闲和失败的成员仍占名额，需要 stop 回收。
- 在 start 或 create 时选择后端和 `--model`，可设 `--time 30m`（单位 ms、s、m、h）和 `--max-tokens N`。只有 Codex、Pi 支持用量阈值。并行推理和回执延迟可能造成超用，不能保证金额上限。未设阈值或时限时控制进程会保留至主动关闭。无人值守时建议设时限。
- Codex 和 Pi 支持在创建和追加成员时设置 `--workspace shared|worktree`。默认共享当前目录，能看到未提交改动，没有文件锁和自动回滚。独立工作树逐次复制普通已跟踪文件和未被忽略的未跟踪文件，保留当前修改。需要已有提交且完整检出，遇到链接或冲突会拒绝，忽略的未跟踪文件和子模块内容不复制。不同时间追加的成员可能拿到不同基线。检查返回路径中的候选成果，差异可能包含原有修改。保留需要的改动后，可用 `git worktree remove <路径>` 手动移除。
- 广播会更新 `coordination/GOAL.md`，给当前成员发指令，后续新成员也能看到。核对每个成员的回执和已接收版本。定向消息不改全局目标。spawn、send、interrupt、stop、close 支持 `--request-id <标识>`，在同一次运行内用相同参数重试。结果不明时先查询，确认清理失败后用新标识再次 stop 或 close。
- 本地 `~/.anyswarm/native/<run>/` 保存目标、输出片段和控制进程的私有信息，不要公开。控制权限限定在本机账户内。若显示 `unreachable`，记录可能过期，检查进程和外部成员再重开。关闭会保留工作文件、候选工作树与运行记录。不会自动合并、回滚、推送回父对话或重启。

新指令会清除上次回复。用 `outcome` 区分中断和结束，另行验收结果。Orca 无法恢复原会话时会返回 `delivery: "started_fresh"` 以及新旧会话 ID，此时需补发关键约束。遇到 `storageError`，请直接在宿主确认清理结果。若 Orca 仍保留终端或无法确认停止，先核实资源状态，再重试关闭。

### 让宿主选择协作方式

调用 swarm 技能时，可以指定模式，也可以让宿主根据任务选择。**free** 共享一个开放目标。**repair** 分开复现和定位，再指定一人改代码。**compare** 用独立工作树尝试不同方案，执行相同验收。**review** 分别检查需求和异常处理，要求成员不修改文件。模式由宿主组合现有工具实现，没有新增 CLI 参数。只读要求靠提示词传达，不限制文件权限。

新版 Pi 扩展可用 `/swarm-status [run]` 刷新状态栏，查看成员、失败数和已上报的 token 用量。新版 DSH 插件可用 `swarm_status` 查看当前根会话仍能停止的成员、启动批次和耗时。重载后请用 `list_agents` 核对宿主会话树。安装方式见 [Pi 包](https://github.com/AnySwarm/anyswarm/tree/6bb4729542219d96642f38c4983724b5abde3373/plugins/pi) 和 [DSH Discover](https://raw.githubusercontent.com/AnySwarm/anyswarm/4e728db8899c84bb7c3fb367d20df2ee2a0d356a/plugins/dsh/market.json)。

先确保 PATH 上有支持 swarm 的 CLI。在上面定义了 `core` 的终端执行 `pi install "$core/plugins/pi"`，重启 Pi，在目标项目输入 `/skill:swarm 用两个同伴审查当前改动，限时十分钟`。快捷命令 `/swarm` 固定启动两名共享目录的成员。如果模型被拒绝，先在 Pi 中选择有权限的模型。

在目标项目执行 `claude --plugin-dir "$core/plugins/anyswarm"`，用 `/anyswarm:swarm` 调用与 Codex 相同的 MCP 工具。Claude Code 是控制者，成员仍使用所选后端。Claude Code 需要独立登录或兼容 Messages 的网关，仅提供 Pi 的 Responses 接口不够。

可选的 Orca 侧栏先用 `orca plugin inspect "$core/plugins/orca"` 检查权限，再执行 `orca plugin install "$core/plugins/orca"`，按提示核对并确认指纹。切换工作区后手动刷新。面板展示整个工作区的成员状态和策略说明，启动任务仍由协调会话负责。

### 宿主选择

| 宿主 | 入口 | 边界 |
| --- | --- | --- |
| Codex | 默认创建独立 App Server 线程，读取本机配置，可显式指定模型 | 不复制父对话，无法保证出现在父会话的子代理列表。沿用本地 Codex 的 `read-only`、`workspace-write` 或 `danger-full-access`，拒绝额外审批请求。完全访问模式下，每名成员都能访问工作树以外的文件，仅在可信项目中使用。 |
| Pi | `pi -e "$core/plugins/pi/index.ts"`，再用 `/swarm <目标>` 或 `anyswarm` 工具。CLI 可选 `--backend pi` | 扩展尽可能传递当前模型和推理强度，单独使用 CLI 则读取 Pi 默认配置。 |
| Orca | 在负责 Issue 的会话里用 `--backend orca` 创建 Orca 管理的 Codex Worker | 仅当前工作区，可 send 和 stop，不支持只中断本轮或用量阈值。 |
| DSH 0.2.2-rc.5 或 0.3.0-rc.2 | 执行 `dsh plugin --profile web add "$core/plugins/dsh"`，重启该配置，用 `swarm_start`、`list_agents`、`send_message`、`swarm_stop` | 使用 DSH 会话树和原生容量限制。没有 CLI 运行 ID、独立工作树、时限或用量阈值。停止仅针对活跃调用。 |
| OpenSandbox | 显式选 `--backend sandbox`，需 Git 项目、[已配置的沙箱](../sandbox.md) 和下文的网关环境。即便使用 Pi，也必须设置 `ANYSWARM_MODEL_ID` 或 `--model`。停止后用 inspect 查看 `coordination/sandbox-<成员编号>/` 下的导出路径。 | 每名成员单独接收已跟踪文件当前内容。运行前检查敏感文件。不能指定 workspace 或用量阈值。停止后查看导出目录，不实时共享。 |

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
