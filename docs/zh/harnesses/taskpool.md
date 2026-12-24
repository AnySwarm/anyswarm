---
title: TaskPool（租约队列）
description: 竞争式任务队列范式：只读 Worker 抢占限时独占租约后解锁写权限，并向版本化主干合并经过验证的改动。
section: DESIGNING HARNESSES
order: 12
---

**TaskPool** 是典型的**独占租约队列**范式。当多名 Worker 需要并行发现并执行任务，同时必须严格避免两个 Agent 同时改写同一份代码或文件时，选择这个范式。

## 设计拆解

### 1. Services
三个本地宿主机 Service 即可完成全部协调，无需外部数据库或中间件：
- **`task`：** 带**限时独占租约**的任务队列（`propose`、`claim`、`complete`、`release`）。同一任务同时只能被一名 Worker 持有，超时自动释放回队列。
- **`context`：** 持久化共享笔记，避免不同 Worker 重复踩进同一个死胡同。
- **`workspace`：** 宿主机维护的版本化工作区，只接收通过校验的提交并推进主干版本（可选接入 `judge` 校验器）。

### 2. Profile 与权限
- Worker 在探索和提议任务阶段默认保持 **`writable: false`（只读）**。
- 只有当某个 Worker 成功抢到 `task.claim` 独占租约后，Harness 才通过 `runtime.files.replace({ writable: true })` 基于最新主干解锁写权限。
- 任务提交或租约超时后，宿主机回收写权限，Worker 回到队列继续领取下一个任务。

### 3. 编排与事件
- Harness 跟踪所有活跃租约，并通过 `runtime.onEvent()` 监听完成、报错与超时事件。
- 一旦某名 Worker 卡死或超时，宿主机立即中断并回收任务，既不阻塞其他 Worker，也不污染主干代码。

## 运行内置示例

直接用内置 `taskpool` 入口在任意项目目录运行：

```bash
anyswarm --harness taskpool --cwd /path/to/project \
  --prompt '将目标拆分为离散任务，独占领取并合并经过验证的改动。' \
  --output-dir ./runs
anyswarm trace --root ./runs --port 8787
```

> **如何基于源码定制：** 当前 `anyswarm eject` 提供 `subagents`、`first-harness` 与 `autoresearch` 三个可导出模板。如需修改 `TaskPool` 源码，可直接复制仓库中的 [`use-cases/taskpool`](../../../use-cases/taskpool/README.md) 目录，改完后用 `anyswarm run` 运行自己的入口文件。

**适合用于：** 并行修 Bug 队列、多步重构流水线、形式化证明子目标拆解，以及任何需要单写者强一致性的场景。
