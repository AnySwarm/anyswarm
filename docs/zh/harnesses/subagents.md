---
title: Subagents（层级委派）
description: 层级委派范式：由主 Agent 按需拉起子沙箱，通过邮箱 Service 协作，并由主节点汇总经过核验的成果。
section: DESIGNING HARNESSES
order: 11
---

**Subagents** 是典型的**层级委派**范式。当你需要一个主协调者（`/root`）把复杂目标拆分成若干独立子任务、按需拉起隔离的子 Agent、必要时纠偏或中断子任务并最终汇总产物时，选择这个范式。

## 设计拆解

### 1. Services
单个宿主机 `collaboration` Service 负责：
- **成员树管理：** 按宿主机设定的深度与并发上限，支持创建、查看与停止子 Agent（`spawn_child`、`list_children`、`stop_child`）。
- **非唤醒邮箱：** 在父子节点之间传递结构化消息（`send_message`、`read_messages`），并由宿主机写入不可伪造的发送者身份。

### 2. Profile 与权限
- **`root` Profile：** 拥有创建/停止子 Agent、收发消息以及写出最终汇总产物（如 `report.md`）的权限。
- **`child` Profile：** 获得独立的工作区副本，只负责被分配的局部任务，并通过邮箱返回具体发现；调研类任务可保持只读，修改类任务可按需开启写入。

### 3. 编排与事件
- Harness 启动 `/root` 并订阅 `runtime.onEvent()`。
- 当子 Agent 完成回合或发来邮箱消息时，Harness 按需唤醒 `/root`（若 `/root` 正在忙则暂存投递），方便主节点交叉核验引用、继续派发或及时 `steer` / `interrupt` 跑偏的子节点。
- 配合单轮与全局超时控制，最后由 `runtime.close()` 归档整棵成员树并导出必需文件。

## 试用与导出

```bash
anyswarm eject subagents --dir ./my-subagents
cd ./my-subagents
npm install
npm start -- --config ./handoff-config.ts --cwd /path/to/repo \
  --prompt '将仓库调研拆给两个子 Agent 并行完成，核验引用后写入 report.md。' \
  --output-dir ./runs
anyswarm trace --root ./runs --port 8787
```

**适合用于：** 代码库审计、多模块 Code Review、分治调研报告，以及具备清晰父子层级结构的任务。
