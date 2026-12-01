---
title: SDK 与 API 参考
description: "@anyswarm/anyswarm 公开导出、createSandbox、createRuntime、Agent 生命周期、send/onEvent、runtime.files、Runtime 管理、Service 协议与错误码完整查表。"
section: 参考手册
order: 15
---

本页汇总 **`@anyswarm/anyswarm`（当前源码）** 的公开运行时导出、方法契约与错误恢复规则。概念与实践请先阅读 [Runtime 与 Agent](../runtime.md) 和 [Service 与权限](../services.md)；完整 TypeScript 声明见 [类型定义与源码映射](./types.md)；宿主机与容器命令行参数见 [CLI 参考](./cli.md)。

## 安装 SDK

在 Node.js 22.19+ 项目中，从 npm 安装 SDK。

```bash
npm install @anyswarm/anyswarm
```

也可安装已校验的 [GitHub Release 归档](../latest.md#v041)，或[从源码构建](../quickstart.md#从源码构建并安装main)的 tarball。

```bash
npm install --ignore-scripts /path/to/verified-anyswarm.tgz
```

> 如需查阅旧版 `v0.2.0` 的固定接口文档，请访问 [v0.2.0 归档 API 参考](https://github.com/AnySwarm/anyswarm/blob/v0.2.0/docs/zh/reference/api.md)。请确保项目安装的 SDK、Worker 镜像与文档对应同一版本。

## 公开包入口

所有公开值与 TypeScript 类型均从单一根入口 `@anyswarm/anyswarm` 导入：

| 导出符号 | 类型 | 职责 |
| --- | --- | --- |
| `createSandbox(config)` | 函数 | 创建不可变、可复用的 OpenSandbox 连接配置句柄，或接入自定义 `{ provider }` `SandboxProvider`。 |
| `resolveSandboxConnection(overrides?)` | 函数 | 按与 CLI 一致的优先级解析 Lifecycle 地址、本地密钥与默认镜像（仅在可信宿主配置中使用）。 |
| `createRuntime(options)` | 异步函数 | 启动单次 Run 的控制面（`outputDir/<runtimeId>/`、Service Bridge、Model Gateway），支持 `executor`、`filePolicy` 与持久化恢复选项。 |
| `recoverRuntime(options)` | 异步函数 | 在验证同主机、同次启动归属后恢复持久化 Run，支持仅清理模式与动态 Service 重建。 |
| `createHarnessSession(harness, options)` / `HarnessRpcClient` | 函数 / 类 | 在进程内或通过 JSONL 子进程管道驱动标准 `Harness` 会话，统一支持实时事件、问答与成员控制。 |
| `createPiExecutor({ version })` / `createCodexExecutor({ version })` | 函数 | 显式选择受支持的内置执行器版本（Pi `1.3.0` / `1.4.0`、Codex `0.172.0`）；也可继续使用 `'pi'` / `'codex'` 简写。 |
| `createExecutorAdapter(declaration)` / `EXECUTOR_ADAPTER_PROTOCOL` | 函数 / 常量 | 声明并校验镜像内安装的外部执行器适配器（协议 `anyswarm-executor-v1`）。 |
| `DEFAULT_WORKER_IMAGE` / `workerImageFor(selection)` | 常量 / 函数 | 按 Runtime 选中的执行器准备本地 Worker，也可以指定执行器并校验指定版本。 |
| `getExecutorCapabilities(selection)` | 函数 | 静态查询所选执行器的能力矩阵（无网络副作用）。 |
| `ServiceRegistry` | 类 | 存放传入 `createRuntime()` 的 Service 注册项。 |
| `createInProcessAdapter(impl)` | 函数 | 将宿主进程内的 `invoke` 处理器（及可选 `exportState`）包装为 `ServiceAdapter`。 |
| `createHttpJsonAdapter(options)` | 函数 | 将外部 HTTP JSON Service 包装为 `ServiceAdapter`（携带 `Idempotency-Key` 与可选 Bearer 认证）。 |
| `Harness`、`HarnessContext`、`HarnessInput`、`HarnessJson` | 类型 | 定义标准 ESM Harness 入口、采集的项目输入、宿主回调和最终结果。 |
| `ProjectPreflightError`、`projectConfiguration`、`observeProjectRuntime`、`projectResult` | 类 / 函数 | 处理资源分配前校验失败、可信配置解析、Runtime 状态观测与结果投影。 |
| `runInput`、`createInputAdmission`、`runWithReport`、`readHarnessResult`、`createOwnedResources` | 函数 | 管理独占回合、停止接收新输入、读写运行报告以及清理本次运行拥有的资源。 |
| `checkGitProject`、`seedTeamRepository`、`seededCheckoutInstruction`、`initializeGitRepository`、`importGitTree`、`commitGitTree`、`isGitTreePath` | 函数 | 校验 Git 项目、从采集的 FileTree 初始化并提交团队仓库，以及生成初始检出指令。 |
| `decodeFileTree`、`snapshotFileTree`、`completeFileTreeDigest`、`stableStringify`、`AnySwarmError`、`requestHttp`、`httpClient` | 函数 / 类 | 处理受限文件内容与稳定摘要、保留结构化错误码，以及向可信服务发起 HTTP 请求。 |

五种[参考应用](../../../examples/README.md)均直接基于此根入口构建。生命周期与文件处理规范见 [Harness 作者契约](../../architecture/23-project-harness.md#authoring-an-example)；内置别名会直接加载包内打包的对应入口。

Runtime 会自行拉起 Service Bridge、Model Gateway 与内置 `agent` Service。示例自带的进程内 Service 无需额外容器；外部协作设施及可选的 [Mathlib Search](../../../examples/services/mathlib-search/README.md) 则由各自示例明确部署与资源归属，向 SDK 注册 Service 本身不会启停这些外部设施。详见 [部署说明](../../../deploy/README.md)。

## `createSandbox(config)` 与 `createRuntime(options)`

```ts
import {
  DEFAULT_WORKER_IMAGE,
  ServiceRegistry,
  createRuntime,
  createSandbox,
} from '@anyswarm/anyswarm';

const sandbox = createSandbox(); // 默认读取 anyswarm setup 保存的连接

const runtime = await createRuntime({
  sandbox,
  executor: 'pi', // 'pi'（默认）| 'codex' | createPiExecutor(...) | createExecutorAdapter(...)
  // 可选：当 Worker 需要经由自定义地址或反向代理回连宿主机时指定 publicUrl
  // connection: { publicUrl: 'http://172.17.0.1:43100' },
  models: {
    default: {
      provider: 'openai',
      model: 'gpt-5.4',
      // protocol 默认 'responses'；Pi 同时支持 'chat-completions' 或自定义 ModelTransport
      upstream: { url: modelUrl, headers: modelHeaders },
    },
  },
  services: new ServiceRegistry(),
  profiles: {
    reader: { model: 'default', image: DEFAULT_WORKER_IMAGE, writable: false, services: {} },
  },
  maxAgents: 2,
  outputDir: './runs',
});
```

- **`createSandbox`**：默认读取 `anyswarm setup` 保存的连接配置，也支持显式传入 `endpoint`、`apiKey`、资源上限与初始生命周期；可信宿主还可传入 `{ provider }` 接入自定义 `SandboxProvider`。旧版精确磁盘配额（`isolation.disk`）与 `endpointHost` 改写会在分配前直接拒绝。
- **`connection`**：提供统一的 `publicUrl`（支持反向代理路径前缀），并通过 `bindHost` 与 `bindPort` 控制宿主机监听地址；`modelGateway` 支持设置 `requestTimeoutMs`、`maxOutputTokens` 与 `maxRequests`。

- **`models`**：默认使用流式 Responses 协议；Pi 也支持 `protocol: 'chat-completions'` 与 `capabilities: { contextWindow, maxOutputTokens, tools, reasoning }`；可信宿主还可通过 `ModelTransport` 自定义流式传输。上游凭据始终留在可信宿主机。
- **`filePolicy`**：可选分别调整 `initial`、`snapshot`、`replace`、`export` 与 `session` 阶段的 `maxBytes`、`maxFileBytes`、`maxFiles`、`maxEntries`、`timeoutMs` 以及 `controllerSpoolBytes` / `workerSpoolBytes` 暂存上限。
- **`getExecutorCapabilities(selection)`**：Pi（`1.3.0` / `1.4.0`）支持 `contextFork`、`activeSteer`、`followUp`、`one-at-a-time` 等完整能力；Codex（`0.172.0`）支持 `activeSteer`、`followUp`、`all` 模式且不支持上下文分叉。

## Agent 生命周期

- **`runtime.spawn({ requestId, profile, parentId?, forkFrom?, writable?, files?, bindings?, secretEnv?, workspace?, collect? })`**：预占槽位（受 `maxAgents` 限制）、准备沙箱并返回处于 `idle` 的 `AgentInfo`。通过 `files` 灌入私有初始文件，或向声明共享能力的受信 Provider 请求共享目录。`forkFrom` 在支持的执行器（`pi`）上复制活跃 Agent 的会话上下文。
- **`runtime.get(agentId)`** / **`runtime.list({ parentId?, status? })`**：返回当前 `AgentInfo` 快照。
- **`runtime.state`**：`'open' | 'closing' | 'closed'`。

## 输入投递与实时观察

- **`runtime.send(agentId, text, { requestId, mode?, wakeIfIdle?, source?, steeringMode? })`**：
  - 默认 `mode: 'steer'` 且 `wakeIfIdle: true`；传入 `mode: 'followUp'` 将输入排在当前执行之后。
  - 返回 `InputReceipt`（`{ status: 'accepted', disposition: 'started' | 'queued' | 'handled' }` 或 `{ status: 'unknown' }`），当 `wakeIfIdle: false` 且目标空闲时返回 `{ status: 'not-accepted', reason: 'idle' }`。
  - 遇到 `unknown` 时必须使用完全相同的 `requestId` 和参数重试对账；同一 `requestId` 修改参数会抛出 `CONFLICT`。
- **`runtime.onEvent(listener)`**：返回 `unsubscribe()` 取消订阅函数。建议先订阅再执行 `spawn`/`send`，随后通过 `get`/`list`/`state` 读取初始视图。当单个监听者的异步回调积压达到 32 个时，当前回调完成后会收到带丢弃计数的 `subscriberGap` 事件，此时可重新读取当前状态以恢复同步。
  - 推送 `output`、`settled`、`error`、`exit`、`agentChanged`、`runtimeChanged` 与 `management` 事件。
  - 事件可能在 `send()` 返回之前到达；单个监听者的异常彼此隔离并记录到账本。

## 受控文件原语（`runtime.files`）

```ts
const original = await runtime.files.snapshot(agentId, { requestId: 'capture-1', paths: ['.'] });
const receipt = await runtime.files.replace(agentId, {
  requestId: 'replace-1',
  expectedDigest: original.digest,
  files: nextTree,
  writable: true,
});
```

- `FileTree` 将项目相对路径映射为 UTF-8 或 base64 普通文件，可选权限 `0o644` 或 `0o755`（上限：10,000 个文件、单文件 2 MiB、总计 16 MiB）。
- **`snapshot(agentId, { requestId, paths, maxBytes? })`**：`paths: ['.']` 返回完整摘要 `complete:sha256:...`；指定子路径返回局部摘要 `partial:sha256:...`。
- **`replace(agentId, { requestId, expectedDigest, files, writable? })`**：核对完整摘要、暂停写进程、在私有目录原子安装完整目标树（含删除与权限变更）、可选解锁 `writable: true`，并保留原会话。返回 `completed`、`failed`（已确认回滚）或 `unknown`（沿用原参数对账）。

## 中断、停止与关闭

- **`runtime.interrupt(agentId, { requestId, timeoutMs? })`**：取消挂起 Bridge 调用、清空排队输入（可选返回 `discardedInputHashes`）并中止当前执行，保留容器、会话、文件与槽位。
- **`runtime.stop(agentId, { timeoutMs? })`**：入口立即撤销凭证，确认执行停止后归档会话、收集声明产物、销毁沙箱并释放槽位。返回的 `StopReceipt` 区分 `execution: 'stopped' | 'unknown'` 与 `cleanup: 'complete' | 'pending'`。
- **`runtime.close({ timeoutMs? })`**：默认超时 `60_000` ms。停止所有 Agent、退役动态 Service、调用 `exportState()`、关闭宿主网关、落盘 `runtime.json` 并返回 `CloseReceipt`。必选产物导出失败时保留沙箱；排除障碍后在同一 Runtime 上重试 `stop()` / `close()` 即可恢复。

## Runtime 管理

在 Run 保持打开期间动态演进 Profile、Service 与权限（全部写操作要求稳定 `requestId`）：

- **`runtime.profiles`**：`register({ id, requestId, profile, actorId? })`、`get(id)`、`list()`——运行中新增不可变 Profile。
- **`runtime.services`**：`register({ requestId, registration, deploymentRef, implementationId, ownership, actorId? })`、`get(id)`、`list()`、`retire({ serviceId, requestId, timeoutMs?, actorId? })`——动态注册或平滑排空退役 Service。
- **`runtime.access`**：`get(agentId)`、`grant({ agentId, serviceId, operations, requestId, binding? })`、`revoke({ agentId, serviceId, operations, requestId })`——调整活跃 Agent 的 Service 权限（可选由 `agentAccessPolicy` 守卫）。
- **`runtime.management.get()`**：返回带递增序列号的快照（`{ sequence, profiles, services, access }`）。先通过 `onEvent` 订阅再读取，缓冲并应用编号大于快照 `sequence` 的 `management` 事件；若出现编号跳跃则重新读取。

## Service 协议与内置 `agent` Service

- **注册（`ServiceRegistry.registerService`）**：要求 `contract_version: '2'`、唯一 `id`（不得使用保留名 `'agent'`）、`title`、`purpose`、`provider_version`、`endpoint`（`in-process` 或 `http-json`）及非空 `capabilities`。Schema 使用 Ajv `8.20.0` 严格同步 draft-07 编译（无强制转换与默认值注入）。
- **调用（`ServiceAdapter.invoke`）**：接收 `{ manifest, capability, input, envelope: { operation_id }, caller: { runtimeId, agentId, profile, binding? }, signal, assertAuthorized }`。单次调用默认超时 `30_000` ms（可在能力上通过 `timeout_ms` 设 `1..86_400_000`）。
- **状态导出（`ServiceAdapter.exportState({ signal })`）**：`runtime.close()` 时调用一次（30 秒上限），落盘至 `service-state.<id>.json`。
- **HTTP JSON 传输契约（`createHttpJsonAdapter`）**：向 `endpoint.url + (capability.path ?? '/v2/' + capability.operation)` 发送 POST `{ input, envelope, caller }`，附带 `Content-Type: application/json`、`Idempotency-Key: <operation_id>` 与可选 `Authorization: Bearer <token>`。远端服务必须先认证宿主连接再信任转发的 `caller`，并返回 `{ "ok": true, "result": <json> }`（上限 2 MiB，禁用重定向）。
- **内置 `agent` Service**：通过 `Profile.services.agent` 显式授予——支持子 Agent 生命周期（`['spawn', 'get', 'send', 'stop']`）与可选委托权限管理（`['access_get', 'grant', 'revoke']`，受 `agentAccessPolicy` 守卫）。`spawn` 需目标角色在 `Profile.spawnProfiles` 中（`fork: true` 需 `Profile.allowContextFork: true`）；`get`/`send` 仅限自身或直属子 Agent；`stop` 仅限直属子 Agent。

宿主机 `anyswarm` 命令行、容器内 `swarm` 命令行及统一环境变量清单见 **[CLI 参考](./cli.md)**。

## 错误码与恢复策略

| 错误码 / 状态 | 含义 | 处理建议 |
| --- | --- | --- |
| `INVALID_CONTRACT` / `SERVICE_INPUT_INVALID` | 参数、配置或入参 Schema 不合法 | 修正参数后重发；原操作未执行 |
| `SERVICE_OUTPUT_INVALID` | Adapter 返回值违反 `output_schema` | 写操作可能已生效，重试前请先核查 Service 状态 |
| `NOT_FOUND` / `NOT_ALLOWED` | 目标不存在、Profile 未授权、已触发 fatal 围栏或 Runtime 正在关闭 | 检查权限与 Agent 状态，不要盲目重试 |
| `CONFLICT` | 同一 `requestId` 参数不一致、摘要/版本冲突或并发槽位（`maxAgents`）已满 | 新参数请换新 `requestId`、刷新摘要，或等待 `stop()` 释放槽位 |
| Runtime 输入 `OPERATION_UNKNOWN` / `status: 'unknown'` | 派发后宿主等待超时或传输中断 | 必须使用**完全相同的 `requestId` 与参数**重放对账 |
| `SERVICE_TIMEOUT` / 未知 Service 写入 | Adapter 可能已经产生副作用 | 保留 `operation_id` 并按该 Service 的幂等契约核对状态；Registry 不会自动重试写入 |
| `cleanup: 'pending'` | 停止执行、会话归档、必选 `collect` 或删除沙箱尚未完成 | 检查 `pending[].action` 与 `errors`，排除障碍后在同一 Runtime 上重试 `stop()` / `close()` |

## 持久化恢复与 Worker 事件探测

- **`recoverRuntime(options: RecoverRuntimeOptions): Promise<Runtime>`**：从 `@anyswarm/anyswarm` 根入口导出。选项继承自 `CreateRuntimeOptions`，新增 `runDirectory`、可选的 `cleanupOnly`（仅清理模式）与 `restoreService(definition): Promise<ServiceRegistration | undefined>`（重建动态 Service）。配套地，`createRuntime()` 新增 `persistence: { deploymentId, contract, retainForMs? }` 与 `operationLimits`。恢复前会严格校验原始持久化契约以及同主机、同次启动（same-host, same-boot）的独占归属。
- **`runtime.probeWorkerEvent(agentId, { requestId, timeoutMs? })`**：经由常规事件接纳链路向活跃 Agent 发送探测事件，并在关联事件到达 Core 后返回 `{ requestId, elapsedMs }`。完整行为与约束见 [Runtime 持久化恢复](../runtime.md#6-持久化恢复与-kubernetes)。

## HarnessSession

通过包根导出的 `createHarnessSession(harness, options)` 可为一次多智能体协作创建统一会话句柄：

- **配置选项**：指定 `lifetime`（`'task'` 或 `'interactive'`）、已解析的 `configuration` 或 `configPath`、`outputRoot`，以及可选的 `clientCapabilities.questions`。
- **交互流程**：调用 `describe()` 查询支持的输入格式、生命周期与成员操作；通过 `start({ cwd, prompt }, { requestId })` 启动 Run；借助 `onEvent(handler, { initialSnapshot: true })` 与 `getState()` 实时观察；按需调用 `input()` 追加任务或 `respond()` 回答提问；最后通过 `stop({ requestId, reason })` 收尾并等待 `completion` 检查业务、导出与清理回执。
- **JSONL RPC 客户端**：`HarnessRpcClient` 包装调用方自行管理的子进程管道，在 `ready` 之后提供与进程内 Session 完全一致的方法。完整示例见 [Harness Session 独立示例](../../../examples/harness-session/README.md) 与 [Harness 生命周期手册](../../architecture/23-project-harness.md)。

### 作者接口与兼容迁移

标准 Harness 模块默认导出 `Harness` 对象，其 `run` 方法接收 `HarnessContext` 并返回业务、产物与清理证据；Session 会进一步补充 Run 身份、提问记录、操作回执与报告保存状态，汇总为 `HarnessResult`（注意外层会话的 `runId` 与 Core 内部的 `runtime.id` 分别标识各自生命周期）。

- **推荐写法**：新模块使用 `inputDescriptor`、`context.registerAgentControls({ runtime })` 与 `context.runWithRuntime`，需要独占等待单次 Agent 回合时调用 `runInput`。派发回调同时收到外部 `requestId` 与有界 `operationId`，供原生派发及原回执查询复用。
- **兼容别名**：`ProjectHarness`、`ProjectHarnessContext`、`ProjectHarnessResult` 与 `inputDescription` 作为已弃用的兼容名保留，指向同一套契约，仅会在未来事先公告的兼容性版本中移除。
- **辅助与报告读取**：`projectConfiguration` 用于校验可信配置，`ProjectPreflightError` 表示资源分配前的校验拒绝；`observeProjectRuntime` 将业务状态与回执查询接入 Session 观测；`projectResult` 供旧 `runWithReport` 调用方复用现行清理投影。报告保存成功后请使用宿主返回的 `reportPath`，读取 `project-run.json` 时应核对 `runId`；旧版独立运行结果仍可通过 `readHarnessResult` 按 `runtimeId` 读取。
