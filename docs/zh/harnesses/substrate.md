---
title: Substrate（共享引文库）
description: 平等 Peer 引文范式：无中心管理者、无任务锁，所有 Peer 并行探索并通过只追加 SQLite 引文库持续累积知识。
section: DESIGNING HARNESSES
order: 13
---

**Substrate** 是典型的**开放式 Peer 引文**范式。当你不需要中心调度者也不想要独占任务锁，而是希望多名平等 Peer 并行探索、发布不可变发现，并通过显式引用前人结论持续迭代时，选择这个范式。

## 设计拆解

### 1. Services
单个宿主机只追加（append-only）SQLite Service 暴露三个极简原语：
- **`publish`：** 存入一条不可变发现（可附带前置 `citations` 引用与产物），并由宿主机打上不可伪造的 `caller.agentId`。
- **`search`：** 允许任意 Peer 检索已有共享知识。
- **`visit`：** 读取完整条目及其引用血缘，用于复核或继续延伸。

### 2. Profile 与权限
- 所有 Peer 共用同一套平等的 `peer` Profile，均可调用 `publish`、`search`、`visit`。
- 没有特权主节点，隔离性完全由各自独立的沙箱容器保障。

### 3. 编排与事件
- Harness 在同一个 `Runtime` 中并发拉起 `N` 个 Peer，共享全局时间或轮次预算。
- 由于引文库无锁且只追加，Peer 之间互不阻塞；Harness 监听 `runtime.onEvent()` 关注完成信号、可选领域检查器或预算耗尽，最后调用 `runtime.close()` 收尾。

## 运行内置示例

直接用内置 `substrate` 入口在任意项目目录运行：

```bash
anyswarm --harness substrate --cwd /path/to/project \
  --prompt '并行探索该问题，发布经过核验的阶段性发现并引用前序结论。' \
  --output-dir ./runs
anyswarm trace --root ./runs --port 8787
```

> **如何基于源码定制：** 当前 `anyswarm eject` 提供 `subagents`、`first-harness` 与 `autoresearch` 三个可导出模板。如需修改 `Substrate` 源码，可直接复制仓库中的 [`use-cases/substrate`](../../../use-cases/substrate/README.md) 目录，改完后用 `anyswarm run` 运行自己的入口文件。

**适合用于：** 数学/定理证明探索、开放式研究综合、多假设生成，以及无需加锁的并行知识发现。
