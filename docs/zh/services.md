---
title: Services
description: 注册共享能力、授予 Agent 操作权限并管理 Service 实例。
section: 核心构件
order: 7
---

Service 提供 Agent 协作所需的共享业务能力。业务模块维护规则和状态，操作接口描述调用合同，接入包把调用映射到业务模块或外部提供方。Runtime 管理 Service 实例，宿主 Bridge 每次调用都核验 Agent 身份、权限和参数。

## 注册并授权

```ts
import { inProcessService, ServiceRegistry } from '@anyswarm/core';

const services = new ServiceRegistry();
const catalog = { title: '发布检查', entries: ['验证安装包', '检查资源清理'] };

services.register('checklist', inProcessService({
  description: '读取发布检查清单',
  operations: { read: { description: '读取全部检查项目', sideEffect: 'read' } },
}, { read: () => catalog }), { toolMode: 'direct' });

const reader = {
  model: 'default', image: 'your-worker-image', writable: false,
  tools: [],
  services: { checklist: ['read'] },
  addedSystemPrompt: '报告发布准备情况前，先读取检查清单。',
};
```

调用 `createRuntime()` 时传入 `services` 和 `profiles: { reader }`。注册名只写一次，`operations` 的键是操作名。Service 名和操作名均为 1 到 128 个字符，以小写 ASCII 字母开头，其余字符可用小写 ASCII 字母、数字、连字符和下划线。省略 `inputSchema` 时仅接受 `{}`。可选的 `outputSchema` 校验成功的业务数据。未声明 `sideEffect` 时按可能写入处理，可选的 `idempotent` 和 `timeoutMs` 描述幂等性与调用期限。每次 Bridge 尝试最多派发一次。同一逻辑操作的重试与核对仍取决于该 Service 的幂等规则。

`register()` 保存定义并检查静态 Schema。Runtime 创建接入实例、执行准备和就绪检查。同一 Run 中获授权的 Agent 共用实例。接入包可以按 Run 创建状态，也可以明确绑定已有系统。上例复用一个内存对象。[持久 Board 示例](https://github.com/AnySwarm/anyswarm/tree/main/examples/services/persistent-board) 将业务模块、接口和接入分开，用 SQLite 提交条目。

## 选择提供方和 Agent 工具模式

| 提供方 | 接入入口 | 执行位置 |
| --- | --- | --- |
| in-process | `inProcessService(interface, handlers)` | 在宿主进程内运行，共用该进程的资源与故障边界。 |
| HTTP | `httpService(interface, { url, operations, mapResponse, token })` | 连接独立 API。宿主映射方法、路径、请求头和 JSON，从可信 Bridge 上下文取得调用者。见 Python Board 示例。 |
| MCP | `mcpService({ url, token })` 或 `mcpService({ command, args })` | 连接远端 Streamable HTTP 服务，或在 Linux 托管 stdio 子进程。宿主负责目录发现、Schema 导入和凭证。 |
| 外部 CLI | 例如 `ghIssuesService({ repository, token })` | 宿主接入包生成受控 argv，运行子进程并解释结果。见 [GitHub Issues 示例](https://github.com/AnySwarm/anyswarm/tree/main/examples/services/github-issues)。 |

[托管 MCP 和进程示例](https://github.com/AnySwarm/anyswarm/tree/main/examples/services/mcp-managed) 可在 Linux 上从已安装的 SDK 复制运行。它用根包导出接入 stdio MCP 和本地主机进程，并检查结构化结果与富内容。独立命令会验证 attached 关闭语义，以及 Controller 崩溃后如何清理原进程。[Agent Control](https://github.com/AnySwarm/anyswarm/tree/main/examples/services/agent-control) 分别输出 Lead 回合结果和 Runtime 的原始关闭回执。

`Profile.serviceToolMode` 优先于注册时的 `toolMode`。两者都省略时使用 `direct`。

| 模式 | Agent 入口 | 后端 |
| --- | --- | --- |
| `direct` | 每个获授权操作对应一个具名工具 | Pi |
| `code` | `tool_search`、Pi 原生 `codemode` 和获授权的操作代理。每次内部调用都经过 Bridge。 | Pi |
| `cli` | `swarm service list`、`swarm service view <id>` 和 `swarm service invoke <id> <operation>` | 有可用 shell 的 Pi 或 Codex |

`Profile.tools` 选择后端的本地工具。省略时使用后端默认值，显式数组指定集合，`[]` 关闭本地工具。Pi 使用支持工具的模型时，即使设置 `tools: []`，仍可使用 direct 和 code Service 工具。Pi 的 CLI 模式要求有效本地工具集中包含 `bash`。模型设置 `capabilities.tools: false` 时，所有模式的 Service 授权都会被拒绝。Codex 需显式选 `serviceToolMode: 'cli'`，并省略 `tools`。进程对文件和网络的其他访问由 Sandbox 策略控制。

运行中的授权与撤权通过 `runtime.access` 更新。旧工具描述和脚本仍须经过 Host 的当前权限检查。Pi 在安全的回合边界报告应用的目录版本，同时记录授权版本。MCP 新增操作需要显式授权；移除后重新出现的同名操作也需要重新授权。

## 默认 Service 与 Agent 控制

**Core 只默认注册 `agent`。** 用户新建的 `ServiceRegistry` 为空，`createRuntime()` 装配内置 `agent`。Board、TaskPool 的 task/context/judge/catalog 等领域 Service 由各自的 Harness 或应用注册。

**注册与授权分别配置。** `services: {}` 或省略 `services` 时，Agent 没有 Service 操作权限。管理直接子 Agent 时，配置 `services: { agent: ['spawn', 'get', 'send', 'stop'] }`，用 `spawnProfiles` 列出允许创建的 Profile。Pi 可用 `tools: []` 搭配 `serviceToolMode: 'direct'` 或 `'code'`，也可用 [Agent 控制示例](https://github.com/AnySwarm/anyswarm/tree/main/examples/services/agent-control) 的 CLI Profile。

| 操作 | 模型侧参数和默认值 | 目标与额外权限 | 回执 |
| --- | --- | --- | --- |
| `spawn` | 必填 `profile`。可选文本 `input`、`mode`（默认 `steer`，也支持 `followUp`）和 `fork`（默认 false）。 | 依据 `spawnProfiles` 创建直接子 Agent。fork 同时要求 `allowContextFork` 和 backend 支持。 | Agent 身份及 `initialInput`，可能是 null、输入回执或显式拒绝。 |
| `get` | 必填 `agent_id`。 | 自己或直接子 Agent。 | 当前状态及公开结果信息。 |
| `send` | 必填 `agent_id` 和文本 `input`。`mode` 默认 `steer`，也支持 `followUp`。`wake_if_idle` 默认 true。 | 自己或直接子 Agent。 | 输入已接纳（已启动、排队或处理）、未接纳（空闲）或未知。 |
| `stop` | 必填 `agent_id`。 | 直接子 Agent。 | 执行停止、清理、产物和公开错误回执。 |
| `access_get` | 必填 `agent_id`。 | Host 的 `agentAccessPolicy` 明确允许查询。 | 当前操作权限和授权版本。 |
| `grant` / `revoke` | 必填 `agent_id`、`service_id` 和非空、无重复的 `operations`。 | Host 的 `agentAccessPolicy` 允许每项操作。拒绝对自己修改权限。 | 更新后的权限和授权版本。 |

在使用示例 Profile 的 lead Agent 中运行 [`flow.sh`](https://github.com/AnySwarm/anyswarm/blob/main/examples/services/agent-control/flow.sh)。脚本从 spawn 回执取到实际子 Agent ID，用这个 ID 查询、发送文本和停止。

`agent.send` 与 Host `runtime.send()` 复用同一文本投递链路。Host API 还支持结构化 context 和额外投递控制。输入接纳表示启动、排队或接收，业务结果需要另行检查。内置 `spawn` 和 `send` 支持在原权限下用同一逻辑 ID、同一参数核对原输入，参数不同返回 `CONFLICT`。CLI 通过 `--request-id` 指定逻辑 ID。目标或策略不允许时返回 `NOT_ALLOWED`，Schema 拒绝发生在提供方派发前。

## 结果与证据

`swarm service invoke`、Pi 具名工具和 code 代理都返回 `ServiceReply`。先判断 `ok`。成功读取 `result`，失败读取 `error.code`、`message`、可选的 `details` 和 `retryable`。提供方还可以提供可序列化的文字、图片等内容块。通用 CLI 成功退出 0，收到 `ok: false` 退出 1。已有的 `swarm agent get` 等命名命令继续使用原业务结果视图。

`meta.operationId` 是逻辑调用身份，`attemptId` 是一次 Bridge 调用尝试。`requestOutcome` 记录调用事实，分别为派发前拒绝 `not_executed`、已获得有效响应 `returned`（也包括业务失败）、执行结果未知 `unknown`。`failureSource` 区分 Service、Bridge 与传输。未收到 Bridge 响应时，保留逻辑 ID，使用该 Service 提供的核对方法。幂等和重放规则由每个 Service 定义。Trace Viewer 可定位原调用。

MCP 的 `structuredContent` 成为业务结果。声明输出 Schema 的成功调用必须提供合法结构化结果，原内容块仍可查看。`isError` 映射为 `MCP_TOOL_ERROR`，保留公开的结构化错误详情。需要交互续接的 MCP 流程返回明确的 unsupported 错误。

## 实例管理与观测

用 `runtime.services.get/list` 检查就绪、所有权和管理状态。实现生命周期钩子的 Service 按能力开放 Host `start`、`stop`、`restart` 和 `retire`，管理动作带请求 ID。提供 health 钩子时可调用 `health`。managed 资源由 Host 创建并清理。attached 连接只释放本地资源，外部服务继续运行。普通 HTTP 映射提供 API 调用能力，本身没有上游启停权限。

关闭或退役时封闭业务入口并收束在途工作。可选的 `exportState` 提供 [Trace Viewer](trace-viewer.md) 可查看的公开 JSON。接入包可以附加真实采集时点、业务版本、字段说明、摘要和表格配置。状态导出用于观测，业务持久化由 Service 自己提交。[Runtime 恢复](runtime.md) 说明原 Run 和存储身份要求。

要在 Run 进行中展示业务状态，实现 `ServiceAdapter.readState({ signal })`，返回 `{ state, capturedAt, revision?, presentation? }`。明确选择可公开字段，为 I/O 传入 signal，并提供 ISO 格式的采集时点。摘要项和表格列使用 JSON Pointer 指定取值位置。展示提示可供读取实时状态的 SDK 或 RPC 客户端使用。

Runtime 的拥有者调用 `runtime.services.listState()` 和 `runtime.services.readState(name)`。HarnessSession 客户端调用 `session.services.list()` 和 `session.services.read(runtimeId, name)`。单次读取限时一秒，上限 64 KiB。失败回执区分不支持、不可用、超时和错误，并在可用时附上上一次采集时间。这个读取入口只向宿主开放。[Persistent Board 示例](../../examples/services/persistent-board/README.md#watch-a-live-board) 展示了通过公开 SDK 开发的 Service 和 Harness。

## 更新现有 SDK 调用

把 `registerService({ manifest, adapter })` 改成 `register(name, definition)`。仍需对接已有 Manifest 协议的应用可以用 `services.register(...serviceFromManifest({ manifest, adapter }))`。将 `Profile.session.tools` 移到 `Profile.tools`，将 `Profile.prompt` 改成 `Profile.addedSystemPrompt`。通用 CLI 成功响应的业务数据在 `.result`，本地命令用法错误仍写入 stderr。旧 Trace 文件仍可读取。

HTTP 映射需要恢复时，设置稳定 JSON `recoveryIdentity`，覆盖请求和响应映射函数闭包中的配置。接入器同时核对端点、认证、限制、映射函数和这个值。闭包中的路由、方法、请求头或结果解释变化时更新该值。新 Run 可省略这个字段，恢复时则因闭包配置无法核对而保持 blocked。托管进程接入器捕获并核对可执行文件、参数、工作目录和实际环境，Runtime get/list 可查看配置指纹。
