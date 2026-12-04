---
title: 如何设计 Harness
description: 面向多智能体系统的实用四步设计法：先设计 Services，再定 Profile 与权限，最后用编排与事件串联，配三种典型范式。
section: DESIGNING HARNESSES
order: 10
---

在 AnySwarm 上搭建可靠的多智能体系统，不需要学习复杂的图编排 DSL。每个 Harness 都是一段普通的 TypeScript 程序，按**四个清晰的步骤**就能设计出来。

## 设计多智能体 Harness 的四个步骤

### 1. 先设计 Services（宿主机托管的共享状态）
第一步只问一个问题：*哪些信息、锁或协作规则必须超越单个 Agent 的上下文？*把它们做成宿主机上的类型化 [Services](../services.md)：
- **轻量交接或看板：** 内存或本地文件驱动的 `inProcessService`。
- **事务型任务队列、独占租约或引文库：** SQLite 驱动的 `inProcessService`。
- **外部系统或权威评测器：** 包装验证服务、Git 或聊天工具的 `httpService` / `mcpService`。

因为 Host Gateway 会校验 JSON Schema 并注入不可伪造的 `caller.agentId`，你可以把关键业务约束（如独占租约、禁止自评、评测预算上限）牢牢锁在宿主机。

### 2. 再设计 Agent 的 Profile 与权限（谁能做什么）
按最小权限原则，将团队中的每个角色映射为一个 [Profile](../agents.md)：
- **工作区写权限：** 调研、规划、评审角色保持 `writable: false`；只给真正需要产出文件或 Patch 的角色开启 `writable: true`（或在拿到租约时通过 `runtime.files.replace()` 动态解锁写入）。
- **Service 操作权限：** 每个角色只授予所需的精确操作（例如 `lead` 能发方向，`worker` 只能领任务和提 Patch）。
- **模型与资源配额：** 按角色分配不同模型、CPU/内存上限或容器镜像。

### 3. 编排团队并处理 Events
在同一个 `createRuntime()` 中把角色串起来：
- **串行阶段 vs 并发协作：** 阶段式交接用 `runInput()`，多 Peer 并发用 `Promise.all` / `runtime.send()`。
- **基于事件（Events）的动态响应：** 订阅 `runtime.onEvent()`，当某个 Agent 完成回合、发布新发现或触发异常时，按需唤醒父节点、用 `send({ mode: 'steer', wakeIfIdle: false })` 纠偏跑偏的 Agent，或在达成目标分时提前终止其余分支。
- **明确边界：** 为每轮输入设置超时、为全局设置时间/预算上限和清晰的停止条件。

### 4. 在宿主机独立验收并安全收尾
不要把 Agent 的口头汇报当成成功依据。在宿主机执行独立验收（字节核对、测试门禁或隔离 Evaluator），最后调用 `runtime.close()`，按 `Stop → Export → Delete` 归档全部轨迹与必需产物后再删除容器。

---

## 三种典型协作范式对比

下面三种范式运行在**完全相同的 Runtime** 上，且零外部基础设施依赖——区别仅仅在于 **Services、Profiles 与编排/事件** 的设计选择：

| 范式 | 适用场景 | 宿主机 Services | Profile 与权限 | 编排与事件处理 |
| --- | --- | --- | --- | --- |
| **[Subagents](subagents.md)** | 需要主节点拆分复杂任务、按需派发子任务并汇总结果 | 成员树与邮箱（`collaboration`） | `/root` 负责派发与汇总；子 Agent 只处理指定切片 | 监听子 Agent 完成或邮箱事件，按需唤醒或实时纠偏 |
| **[TaskPool](taskpool.md)** | 多名 Worker 并行发现与领取任务，且严禁同时修改同一目标 | 独占租约队列（`task`）、共享笔记（`context`）、版本化 `workspace` | Worker 默认**只读**；抢到限时租约后动态解锁写入 | 宿主机追踪租约超时，到期或完成后自动回收并轮转 |
| **[Substrate](substrate.md)** | 平等 Peer 在开放空间并行探索，通过引用前人成果持续累积 | 只追加 SQLite 引文库（`publish` / `search` / `visit`） | 所有 Peer 共用同一平等 Profile，无中心管理者 | 无锁完全并发，靠显式引文链自然汇聚进展 |

> **需要对接真实 Git 仓库或团队聊天平台？** 源码仓库中还保留了 `examples/peermesh`（Gitea + Mattermost + MySQL）与 `examples/lead-worker`（Gitea + SQLite 看板）作为进阶外部集成参考。

---

<span id="coding-agent-prompt"></span>

## 让你的 Coding Agent 直接按你的问题定制

挑一个最接近你需求的范式，导出后交给你的 Coding Agent，让它按上述四步帮你改写：

```text
帮我针对我的业务场景设计并实现一个自定义 AnySwarm Harness：
1. 若 ./my-harness 尚不存在，先导出最接近的模板（例如 `anyswarm eject subagents --dir ./my-harness`，或 `taskpool` / `substrate` / `first-harness`）。
2. 阅读导出目录中的 README.md、AGENTS.md 以及已安装的 @anyswarm/core 类型定义。
3. 若我尚未提供业务目标、输入目录或客观验收标准，请先向我确认。
4. 基于公开 SDK 在单个 Runtime 上设计宿主机 Services、各角色 Profile 与权限、事件编排循环和宿主机验收。
5. 跑通本地校验并说明运行方式——未经我明确批准，不要修改我的原仓库，也不要发起付费模型运行。
```
