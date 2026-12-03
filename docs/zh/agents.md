---
title: Agent 与 Profile
description: 学会用 Profile 定义角色、启动持久化 Agent 会话、发送消息与途中纠偏、区分受理与收束，以及处理中断和幂等重试。
section: 核心构件
order: 5
---

在 `anyswarm` 中，**Profile** 是角色蓝图，**Agent** 是按蓝图启动的持久化执行器会话。理解这一页，你就能自如地控制每个成员何时启动、怎么接任务、怎样中途纠偏以及何时回收资源。

## 1. 用 Profile 定义角色

每个 Agent 都从你在 `createRuntime({ profiles })` 中命名的角色模板创建：

```ts
const profiles = {
  researcher: {
    addedSystemPrompt: '独立分析代码库中的性能瓶颈，并把经过验证的结论发布到共享黑板。',
    model: 'default', // 引用 runtime.models 中的别名
    image: DEFAULT_WORKER_IMAGE, // 该角色使用的容器镜像
    writable: false, // 限制是否允许修改 /workspace/project
    services: { board: ['publish', 'search'] }, // 该角色获准调用的 Service 白名单
    collect: { paths: ['notes.md'], includeGit: false, maxBytes: 1_048_576, required: false }, // 关闭前自动导出的产物
  },
};
```

> **为什么 `image` 配在 Profile 而不是 Runtime 上？**
> 在多智能体团队里，不同角色常常需要不同的运行环境——比如普通研究员用本地准备的 Worker（`workerImageFor(executor)` 或 `DEFAULT_WORKER_IMAGE`），而负责形式化证明或特定语言编译的专家角色需要预装 Lean / Rust 工具链的镜像。把 `image` 放在 Profile 上，同一场 Run 就能混编不同环境的角色；如果团队环境相同，所有角色填同一个镜像常量即可。

其余常用可选字段：`spawnProfiles` 与 `allowContextFork`（允许该角色通过内置 `agent` Service 派生哪些子角色以及能否分叉上下文）、`network: { allow: [...] }`（放行特定内网地址）。

Profile 必须填写 `image`。`resolveSandboxConnection()` 解析的是连接配置，返回值中可能没有镜像；构造 Profile 时可使用 `connection.image ?? workerImageFor(executor)`。缺少镜像时，错误会在分配 Sandbox 前指出 `profiles.<name>.image` 及可用的 helper。

显式指定的推理档位必须受到所选模型支持。自定义档位请配置[模型能力映射](runtime.md#自定义推理模型)；不支持的启动或动态档位会被拒绝，不再静默降档。

### 本地工具与 Service 工具

`tools` 属于 Profile。省略时采用后端支持的默认本地工具，显式数组替换默认集合，`tools: []` 关闭本地工具。Pi 默认提供 `read`、`bash`、`edit`、`write`。Host 显式加载的扩展可以注册自定义本地工具，再由 Profile 选择。未知或未加载的名称会使启动失败。

`services` 选择 Service 权限。省略和 `{}` 都不授予操作，包括自动注册的 `agent` Service。授权生成的工具独立加入有效工具集，`tools: []` 仍可使用它们。`serviceToolMode` 可选 `direct`、`code`、`cli`，优先于注册项的 `toolMode`，最终默认值为 `direct`。Pi 支持三种模式，CLI 要求启用 Bash。Codex 要求显式选择 CLI，遇到 direct/code 或显式本地工具选择时拒绝配置。

`addedSystemPrompt` 把角色指令追加到后端基础 prompt、工具说明和 AnySwarm 上下文之后。旧 `prompt`、`session.tools` 会返回明确迁移提示。思考、重试、压缩等会话设置继续放在 `session`。新 Profile 定义作用于新 Agent，已有 Agent 的 Service 权限通过 Runtime access 管理更新。Host 每次调用检查最新权限，Pi 在下一轮运行边界刷新工具声明，权限变更不会自动唤醒 Agent。通过 `runtime.session.getState(agent.id)` 查看有效工具与已应用目录版本。

```ts
const reader = {
  model: 'default', image: DEFAULT_WORKER_IMAGE, writable: false,
  tools: [], services: { board: ['list'] }, serviceToolMode: 'direct',
  addedSystemPrompt: '通过 Service 工具读取共享 Board。',
};
```

## 2. 启动与持久化会话生命周期

```text
spawn() ──► starting ──► idle ◄──► running ──► stop() / close() ──► closing ──► closed
                          │           │
                          └───────────┴──► 进程异常退出 ──► exited ──► stop() / close()
```

```ts
// 启动一个 Agent（可选通过 files 灌入初始私有文件）
const researcher = await runtime.spawn({
  requestId: 'spawn-researcher-1',
  profile: 'researcher',
  files: {
    'brief.txt': { encoding: 'utf8', data: '重点检查内存分配与缓存失效。' },
  },
});
```

使用 Agent 时记住三个直观特性：

1. **启动后处于空闲（`idle`）**：`spawn()` 只准备容器与会话，不会自动调用模型，直到你调用 `runtime.send()` 派发任务。
2. **多轮对话保留上下文与文件**：一轮执行结束回到 `idle` 后，Agent 仍保留之前的对话历史和工作区文件，你可以继续追问、让它补充调研或修改代码。
3. **槽位直到 `stop()` 才释放**：每个未关闭的 Agent（包括 `idle` 和异常 `exited`）都会占用 `maxAgents` 配额中的一个槽位。成员干完活不再需要时，调用 `runtime.stop(agent.id)` 归档并销毁容器，槽位随即释放给新成员。

## 3. 给 Agent 发消息：`runtime.send()`

调用 `runtime.send(agentId, text, options)` 可以按不同场景向 Agent 投递输入：

| 选项组合 | 效果 | 适合的场景 |
| --- | --- | --- |
| `mode: 'steer'`（默认） | 如果 Agent 正在干活，在安全边界立刻把消息插进去纠偏；如果空闲则直接开始新一轮 | 中途补充需求、把队友的最新发现推给正在忙的成员 |
| `mode: 'followUp'` | 排在当前轮次后面，等这轮做完再接着做（空闲时立即启动） | 按顺序串联下一阶段任务 |
| `wakeIfIdle: false` | **只投给正在忙的 Agent**；如果对方已经空闲，明确返回 `not-accepted` (`idle`)，不唤醒它 | 避免用一条次要通知无谓唤醒已空闲的成员、浪费 token |

```ts
const receipt = await runtime.send(
  researcher.id,
  '请开始检查缓存模块，并把有价值的发现写进 board。',
  { requestId: 'task-1', mode: 'followUp' },
);
```

## 4. 分清「消息收到了」和「这轮干完了」

调用 `runtime.send()` 会立刻返回一条**接纳回执（receipt）**，它只代表消息有没有送进执行器，不代表推理已经完成：

- **`receipt.status === 'accepted'`**：执行器收下了这条消息（`started` 刚启动 / `queued` 已排队 / `handled` 已注入），请继续在 `runtime.onEvent()` 里等 `settled` 事件判断这一轮是否结束。
- **`receipt.status === 'not-accepted'`**：比如传入 `wakeIfIdle: false` 时目标刚好空闲，你的 Harness 可以放心把消息留在自己的邮箱里，等下次需要时再发。
- **`receipt.status === 'unknown'`**：遇到网络超时等不确定情况时，**千万别换新 `requestId` 重发**（容易导致重复执行）；直接沿用原来的 `requestId` 原样重试 `send()` 对账，Runtime 会告诉你那条消息当初到底有没有被接纳。

> 同理，这一轮执行结束（`settled`）只说明模型停下来了，并不自动等于业务目标达成——真正的验收应结合你的 Service 状态和导出文件判断。

## 5. 中断当前执行而不销毁容器：`runtime.interrupt()`

如果任务方向变了、需要立刻叫停正在推理的 Agent，但又想保留它的对话记忆和工作区文件，调用 `runtime.interrupt()`：

```ts
const result = await runtime.interrupt(researcher.id, {
  requestId: 'interrupt-1',
});
// 如果中断前有排队但尚未消费的消息，result.discardedInputHashes 会返回它们的 SHA-256 摘要，
// 方便你的 Harness 邮箱精准找回未处理的消息。
```

`interrupt()` 会立刻中止当前推理和在途 Service 调用、清空排队输入，同时保留容器、会话和并发槽位；确认中断后即可重新 `send()` 新指令。

## 6. 会话控制与结构化上下文

你可以在 Profile 中或单次 `runtime.spawn()` 时通过 `session` 字段定制执行器会话参数——包括思考深度（`thinkingLevel`）、自动压缩（`compaction`）、失败重试（`retry`）、排队模式以及容器内附加资源。本地工具通过 `Profile.tools` 选择。`spawn()` 传入的嵌套字段会覆盖 Profile 中的同名项，未填字段自动继承；调用 `runtime.session.getState(agent.id)` 可查询执行器实际生效的配置。

```ts
const agent = await runtime.spawn({
  profile: 'researcher',
  requestId: 'researcher-session',
  session: { thinkingLevel: 'low', retry: { enabled: true } },
});

// 运行中调整会话配置
await runtime.session.configure(
  agent.id,
  { thinkingLevel: 'medium', compaction: { enabled: true } },
  { requestId: 'configure-researcher' },
);

// 向会话注入结构化上下文（不启动新一轮模型推理）
await runtime.send(
  agent.id,
  {
    type: 'context',
    customType: 'project-reference',
    content: '请以已评审版本为准。',
    display: false,
    details: { revision: 'reviewed' },
  },
  { requestId: 'reference', delivery: 'append' },
);

// 查询实时会话状态、用量统计与历史消息
const state = await runtime.session.getState(agent.id);
const stats = await runtime.session.getStats(agent.id);
const messages = await runtime.session.getMessages(agent.id, { limit: 50, maxBytes: 65_536 });
```

### 结构化上下文的投递方式（`delivery`）

通过 `runtime.send()` 注入结构化上下文（`type: 'context'`）时，必须显式指定 `delivery`：

| `delivery` 模式 | 行为 |
| --- | --- |
| `'append'` | 在执行器的安全边界直接追加进会话历史，**不触发**新一轮模型推理。 |
| `'nextTurn'` | 暂存起来，等待下一次发起新轮次时一并带入。 |
| `'steer'` / `'followUp'` | 沿用与普通文本相同的途中纠偏或排队时机，支持 `wakeIfIdle` 控制是否唤醒空闲 Agent。 |

调用 `interrupt()`、`clearQueue()` 或 `stop()` 会丢弃尚未投递的 `nextTurn` 与排队中的上下文，但已经进入历史记录的内容会继续保留；每次投递的实际 `inputId` 与处理状态都会记录在回执与事件中。

### 常用会话控制操作

- **`runtime.session.compact(agentId, { requestId })`**：手动压缩会话上下文。要求 Agent 当前处于空闲（`idle`）且没有正在启动的输入（活跃期间会返回 `busy`），压缩期间请由 Harness 暂停向该 Agent 派发新任务。
- **`runtime.session.abortRetry(agentId, { requestId })`**：立即取消执行器当前的自动重试，可能导致本轮以失败结束。
- **`runtime.session.clearQueue(agentId, { requestId })`**：清空执行器内部尚未消费的排队输入，并返回被丢弃文本的 SHA-256 哈希和上下文 ID（如果你的 Harness 自己维护了邮箱或待发批次，请同步对账）。
- **幂等与能力查询**：所有写操作均按 `requestId` 保证幂等——若网络异常丢失回执，请用**相同的 `requestId` 与原参数**重试查询（同一 `requestId` 改参会返回 `CONFLICT`）。具体支持哪些控制操作取决于执行器能力声明与启动握手，不支持或会话已失效时会明确返回 `unsupported` / `unavailable`。`getMessages()` 默认最多返回 100 条 / 64 KiB（上限可调至 1,000 条 / 256 KiB），超限时会在结果中标明截断。

### 拦截自动压缩：`hooks.beforeCompact`

你可以在 `createRuntime()` 中注册 `hooks.beforeCompact` 钩子来约束自动上下文压缩。例如，当 `request.reason !== 'manual' && request.successfulAutoCompactions >= 3` 时返回 `'stop'`（其余返回 `'allow'`），就能在 Agent 准备触发第 4 次自动压缩前主动叫停它。容器内执行器会在限定超时内等待宿主返回决定；返回 `'stop'` 后，Agent 会按正常流程依次完成会话归档、必选产物导出与沙箱清理。钩子函数会收到 `AbortSignal`，当回调超时或取消时应及时停止处理。

### 订阅会话事件与完整示例

- **会话事件流**：在发任务前订阅 `runtime.onEvent()`，会话级事件以 `{ type: 'session', agentId, event }` 推送。流式回复中的 `messageStart`、`textDelta` 和 `messageEnd` 共享同一个 `messageId`（可按消息与内容块增量拼接，收到 `messageEnd` 后用完整消息替换）；`toolActivity` 列出当前正在执行的工具调用。会话总用量与当前上下文用量分开统计（分叉继承的历史可能计入会话总量），未配置单价时费用为 `null`。
- **可运行示例**：仓库自带的 `examples/agent-session.ts` 完整演示了 3 次自动压缩上限策略、`append`/`nextTurn` 上下文注入以及状态与消息查询。可通过 `anyswarm run ./examples/agent-session.ts /absolute/config.ts worker '你的任务'` 运行（配置模块默认导出完整的 `CreateRuntimeOptions`，工作时限 120 秒、清理时限 30 秒）。

---

**下一步**：看看沙箱里的 Agent 是如何穿过 **[Host Gateway 宿主机网关](gateway.md)** 安全调用模型与共享 Services 的。
