---
title: Runtime 运行控制面
description: 掌握 createRuntime 的核心能力：基础配置、事件监控、文件同步、动态管理、安全收尾、持久化恢复以及会话控制。
section: 核心构件
order: 4
---

**Runtime** 是一次多智能体运行的总控对象。准备好 [Sandbox](sandbox.md)、角色和 Services 之后，所有运行级操作——创建运行、监听事件、跨沙箱同步文件、动态调整配置以及最后归档收尾——都通过 `runtime` 完成。

> 完整参数类型与错误码请查 [SDK 与 API 参考](reference/api.md)。

## 1. 创建 Runtime（基础配置）

当你希望启动一次新的多智能体运行，调用 `createRuntime()` 传入核心配置：

```ts
import {
  DEFAULT_WORKER_IMAGE,
  ServiceRegistry,
  createRuntime,
} from '@luna-shi/anyswarm';

const runtime = await createRuntime({
  sandbox, // 上一章用 createSandbox() 创建的隔离配置
  executor: 'pi', // 执行器：默认 'pi'，也可切换为 'codex'

  // 可选：本地 Docker 模式会自动解析；远程部署或经过反向代理时显式指定统一回调地址
  ...(process.env.ANYSWARM_RUNTIME_PUBLIC_URL
    ? { connection: { publicUrl: process.env.ANYSWARM_RUNTIME_PUBLIC_URL } }
    : {}),

  // 模型别名表：上游 URL 和 API Key 只留在宿主机 Model Gateway，绝不进入沙箱
  models: {
    default: {
      provider: process.env.ANYSWARM_MODEL_PROVIDER ?? 'openai',
      model: process.env.ANYSWARM_MODEL_ID ?? 'gpt-5.4',
      // protocol 默认 'responses'；使用 Pi 时也可设为 'chat-completions'
      upstream: {
        url: process.env.ANYSWARM_MODEL_URL!,
        headers: process.env.ANYSWARM_MODEL_TOKEN
          ? { authorization: `Bearer ${process.env.ANYSWARM_MODEL_TOKEN}` }
          : {},
      },
    },
  },

  // 可选：大项目可按阶段单独调整文件传输与导出预算（initial / snapshot / replace / export / session）
  // filePolicy: { initial: { maxBytes: 64 * 1024 ** 2 } },

  services: new ServiceRegistry(), // 预注册的共享 Services（见 Services 与权限）
  profiles: {
    researcher: {
      prompt: '分析项目代码并记录关键发现。',
      model: 'default',
      image: DEFAULT_WORKER_IMAGE,
      writable: false,
      services: {},
    },
  },
  maxAgents: 4, // 同一时刻最多活跃的 Agent 数量上限
  outputDir: './runs', // 本次运行轨迹与产物的落盘根目录（实际写入 outputDir/<runtime.id>/）
});
```

调用成功后，`anyswarm` 会在宿主机自动初始化本次运行的目录、Model Gateway 和 Service Bridge，但**尚未启动任何沙箱**——具体何时启动 Agent 由你的 Harness 调用 `runtime.spawn()` 决定（见下一章 [Agent 与 Profile](agents.md)）。

> **灵活的执行器与模型选项**：除了 `'pi'`（默认 `1.3.0`）和 `'codex'`（`0.172.0`）简写外，还可以用 `createPiExecutor({ version: '1.4.0' })`、`createCodexExecutor(...)` 或 `createExecutorAdapter(...)` 指定执行器版本或镜像内自定义执行器；Pi 同时支持 **Responses** 与 **Chat Completions** 协议（详见 [SDK 与 API 参考](reference/api.md)）。

### 自定义推理模型

在 `models.<alias>.capabilities` 中声明自定义模型的窗口、输出上限和推理档位。如果 Pi 使用的上游支持 `xhigh`，可以配置：

```ts
capabilities: {
  contextWindow: 128000,
  maxOutputTokens: 16384,
  tools: true,
  reasoning: true,
  thinkingLevelMap: { xhigh: 'xhigh' },
}
```

映射值是发送给上游的 effort 字符串；`null` 表示不支持该档位。省略的项保留 Pi 的模型默认值，自定义推理模型的 `xhigh` 需要明确映射。框架档位保持为 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`；如果上游把最高档位称为 `max`，配置 `xhigh: 'max'`，调用时仍使用 `thinkingLevel: 'xhigh'`。请使用上游实际支持的名称和容量。Runtime 会复制并冻结映射，将其写入生成的 Pi 模型目录及模型能力记录。

通过 `Profile.session.thinkingLevel`、spawn 覆盖项或 `runtime.session.configure()` 选择档位。显式指定不支持的档位时，启动会在首次模型请求前失败，动态配置会在任何 setter 执行前拒绝整个 patch，不再静默换成其他档位。不填写 `thinkingLevel` 时保持执行器默认行为；`runtime.session.getState()` 返回实际值和可选档位。已有配置只在显式要求自定义模型尚未声明的扩展档位时需要补充映射。

## 2. 监控运行过程：`runtime.onEvent()`

请务必在调用 `spawn()` 或 `send()` 之前注册事件监听，以免漏掉早期生命周期事件。最常用的事件对应四类需求：

| 你想做什么 | 监听的事件类型 | 何时产生 |
| --- | --- | --- |
| 实时打印 Agent 的回复流 | `output` | Agent 在推理过程中输出文本片段时 |
| 知道某轮任务干完了，触发下一步 | `settled` | Agent 结束当前一轮执行时（附带 `outcome: 'completed' \| 'failed' \| 'aborted'`） |
| 捕获异常或沙箱意外崩溃 | `error` / `exit` | 发生执行错误或容器进程退出时（`fatal` / `expected` 标明严重程度） |
| 同步刷新 UI、会话流或内部状态表 | `agentChanged` / `runtimeChanged` / `management` / `session` | Agent 状态变化、会话事件、Runtime 关闭或动态管理操作完成时 |
| 感知慢回调导致的事件丢弃 | `subscriberGap` | 监听器异步回调积压超限时补发，携带丢失事件计数 |

一个典型的宿主用法——用 `settled` 驱动流程流转：

```ts
const completed = new Set<string>();

const unsubscribe = runtime.onEvent((event) => {
  // 1. 实时把模型回复打印到宿主终端
  if (event.type === 'output') {
    process.stdout.write(`[${event.agentId.slice(0, 8)}] ${event.text}`);
    return;
  }

  // 2. 某个 Agent 这一轮执行结束了 → 标记完成并检查是否满足推进条件
  if (event.type === 'settled') {
    if (event.outcome === 'completed') completed.add(event.agentId);
    console.log(`Agent ${event.agentId.slice(0, 8)} 本轮结束: ${event.outcome}`);
    return;
  }

  // 3. 容器意外退出或出现错误 → 记录告警，必要时决定重试或提前终止
  if (event.type === 'error' || (event.type === 'exit' && !event.expected)) {
    console.error('运行异常:', event);
  }
});
```

> **异步回调背压**：为防止慢监听器拖垮内存，每个监听器最多同时积压 **32** 个未完成的异步回调；超出上限时新事件会被丢弃，等积压排空后会向该监听器发送一条携带丢失计数的 `subscriberGap` 事件。收到该事件时，调用 `runtime.get()`、`runtime.list()` 或 `runtime.management.get()` 即可重新同步最新状态。

## 3. 操作沙箱里的文件：`runtime.files`

每个 Agent 的 `/workspace/project` 相互隔离。如果宿主需要读取某个 Agent 写出的文件，或者把 A 的成果安全同步给 B，使用 `runtime.files`：

```ts
// 1. 从 coder 的私有工作区拍一份完整快照（返回文件树和 SHA-256 摘要）
const coderSnap = await runtime.files.snapshot(coder.id, {
  requestId: 'snap-coder-1',
  paths: ['.'],
});

// 2. 把快照原子写入目标 Agent 的工作区（传 expectedDigest 防止并发修改覆盖）
const receipt = await runtime.files.replace(reviewer.id, {
  requestId: 'sync-to-reviewer-1',
  expectedDigest: reviewerInitialDigest, // 来自目标 Agent 先前的一次 snapshot.digest
  files: coderSnap.files,
  // 可选：如果目标原本是只读（writable: false），传入 writable: true 可同时解锁写入
});
```

- **为什么替换时要传 `expectedDigest`？** `files.replace` 会先暂停沙箱内写进程、校验目标目录摘要未被中途改动，再原子替换全部文件（同时完整保留 Agent 原有的对话会话）。
- **多个 Agent 需要共享工作区？** 内置 OpenSandbox Provider 会强制隔离每个 Agent 的工作区并拒绝实时共享挂载（见 [Sandbox 迁移说明](sandbox.md#4-资源与旧配置迁移)），跨 Agent 交接文件请使用 `runtime.files` 或共享 Service。仅当你接入明确声明支持共享工作区的自定义 `SandboxProvider` 时，才可在 `runtime.spawn()` 中传入 `workspace: { id: 'shared-repo', mode: 'read-write' }`（并在最终导出前先对所有写者调用 `runtime.stop()`）。

## 4. 运行中动态调整配置

Runtime 启动后会自动锁定初始配置，避免外部误改普通对象。若你的 Harness 需要在运行中途扩展团队或调整工具权限，可以使用三组带审计记录的管理接口：

- `runtime.profiles.register(...)`：运行中新增一种角色 Profile。
- `runtime.services.register(...)` / `retire(...)`：动态挂载新 Service，或平滑下线已有 Service。
- `runtime.access.get(...)` / `grant(...)` / `revoke(...)`：实时查询、授予或撤销某个活跃 Agent 的 Service 权限。

## 5. 结束运行与清理回执：`runtime.close()`

任务结束或达到预算上限时，调用 `runtime.close()` 安全收尾：

```ts
const receipt = await runtime.close({ timeoutMs: 60_000 });
unsubscribe();

if (receipt.cleanup !== 'complete') {
  // 例如必选产物导出受阻或沙箱删除超时，查看 receipt.pending 排障后重试 close()
  console.warn('存在尚未清理完成的项:', receipt.pending);
}
```

`runtime.close()` 严格执行**先归档、再销毁**：停止所有执行器 → 导出会话、Service 状态与 `Profile.collect` 声明的产物 → 确认保存完毕后再删除沙箱。如果中途有必选产物导出失败或沙箱删除超时，`receipt.cleanup` 会返回 `'pending'` 并在 `receipt.pending` 列出精确项；处理完问题后在同一个 `runtime` 上再次调用 `close()` 即可恢复清理。

## 6. 持久化恢复与 Kubernetes

如果你的应用希望在控制进程意外退出后接管仍在运行的沙箱，可在 `createRuntime()` 中显式开启持久化恢复模式：

```ts
const options = {
  // 传入原有的 sandbox、models、profiles、services 和 outputDir
  ...applicationOptions,
  connection: {
    publicUrl: process.env.ANYSWARM_RUNTIME_PUBLIC_URL,
    bindHost: '0.0.0.0',
    bindPort: 3100,
  },
  persistence: { deploymentId: 'cluster-a', contract: 'harness-v1', retainForMs: 900_000 },
  operationLimits: { prepare: 8, stop: 8, transfer: 4, queued: 1024, waitMs: 60_000 },
};
```

开启该模式需满足三个前提：**回调地址固定且所有 Worker 都能访问**、**运行目录（`outputDir`）位于私有持久化存储**、**恢复时传入的持久化配置与创建时一致**。在 Kubernetes 部署中，可将 Runtime Service 的 ClusterIP 写入 `publicUrl`，使沙箱直接按精确的 IPv4 与端口规则回连而无需依赖 DNS。`operationLimits` 分别限制沙箱准备（`prepare`）、停止（`stop`）与文件传输（`transfer`）三类操作的并发与排队上限；持久化模式下沙箱默认保留 15 分钟（`retainForMs`）。

原控制进程退出后，可通过 `recoverRuntime()` 重新接管同一批仍在存活的 Worker：

```ts
import { recoverRuntime } from '@luna-shi/anyswarm';

const runtime = await recoverRuntime({
  ...options,
  runDirectory: '/private/runs/original-runtime-id',
  restoreService: async (definition) => trustedServiceResolver(definition),
});
```

- **恢复动态 Service**。`trustedServiceResolver` 由应用实现，按持久化业务状态返回合同匹配的 Service 注册；无法恢复时返回 `undefined`。配置中重新提供原始选项和受信宿主凭据。动态注册且不在初始配置内的 Service 必须通过此入口解析。未解析的 Service 会阻止 Agent 恢复权限。Harness 调度和 Service 业务恢复需要各自的持久化合同。Core 对账原输入 ID 和 Worker 游标，不会重新发送初始 prompt。
- **接管边界**：当前仅支持在**同一台 Linux 宿主机且未重启**的前提下获取本地 SQLite 状态库的独占写入锁进行接管（Kubernetes 模板通过 Downward API 注入节点身份，因此同一节点未重启时更换 Pod 名称仍可恢复；切换节点或重启节点后会拒绝接管）。暂不支持控制端自动故障转移或替换已崩溃的 Worker；若原运行已进入关闭阶段，恢复后只会继续完成收尾。
- **纯清理恢复（CLI）**：如果只需要把中断遗留的沙箱归档并清理干净，可传入 `cleanupOnly: true` 或直接运行：

```bash
anyswarm recover --run-dir /private/runs/original-runtime-id --config /private/recovery.mjs
```

配置模块的默认导出可以是原始 `options` 对象或返回该对象的无参异步函数。`anyswarm recover` 只接管清理权限、调用 `close()` 并打印回执（全部清理完成退出码为 `0`，仍有未清理项则为 `1`，未清理资源继续留在待处理清单中）。如果必选产物导出失败，沙箱会暂留至 `expiresAt`，请在到期前排查重试；若输出标记 `retain-at-risk`，说明底层服务未能确认预期的保留时长。

- **事件链路探测**：调用 `runtime.probeWorkerEvent(agentId, { requestId, timeoutMs })` 可在不触发模型调用的情况下，通过真实鉴权事件通道测量 Worker 事件送达 Runtime 的端到端耗时。Worker 使用带游标的长轮询推送事件；一旦检测到事件序列缺口，Runtime 会暂停向该 Agent 派发新任务并保留状态不确定的资源以便排查。

[Kubernetes 部署配置](../../deploy/opensandbox-kubernetes/README.md) 固定官方组件并生成私有部署输入。[容量工作负载](../../benchmarks/kubernetes/README.md) 默认只输出 `not-run` 计划。同一物理主机上的两台 worker VM 完成了 2 档和 8 档真实沙箱工作负载，均使用受控模型端点。8 档持续工作 15 分钟。另有一轮 2 个 Sandbox 的交接使用真实 Kimi K3。32、128 和 1,024 档各通过三轮本机 mock Agent API 验证，覆盖正式 SDK 的接纳、持久归属、事件、导出与回收。这三个档位的真实集群容量仍未验证。工作负载通过后仍需独立完成故障与恢复矩阵，才能声明容量。大规模实验开始前必须得到 owner 批准。完整归属、重试和回收流程见 [Architecture](../architecture/24-runtime-recovery.md)。

## 7. 会话控制与 Harness 收尾

通过 `runtime.session` 命名空间，你可以按 Agent 粒度精细控制底层执行器会话（提供 `configure`、`compact`、`abortRetry`、`clearQueue`、`getState`、`getStats` 和 `getMessages`），也可以通过 `runtime.send()` 注入带显式投递方式（`append` / `nextTurn` / `steer` / `followUp`）的结构化上下文。完整示例见下一章 **[Agent 与 Profile · 会话控制与结构化上下文](agents.md#6-会话控制与结构化上下文)**。

当 Runtime 通过 `HarnessSession` 托管运行时（见 [SDK 与 API 参考](reference/api.md#harnesssession)），停止整次运行会同步关闭新的任务受理，同时保留在途操作供状态对账；注册该 Runtime 的 Harness 仍负责后续的 `stop()` / `close()`、会话归档、必选产物导出与最终清理。

---

**下一步**：学习如何定义角色 Profile、启动持久 Agent 会话、发消息、中断以及使用会话控制与压缩策略——**[Agent 与 Profile](agents.md)**。
