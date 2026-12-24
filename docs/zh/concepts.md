---
title: 核心概念
description: 当前隔离 SDK 的概念，以及一次多智能体运行的生命周期。
section: GET STARTED
order: 2
---

本页描述当前已实现的隔离 SDK，其公开应用入口仍名为 **Harness**。本地成员 CLI 使用独立执行路径，见 [CLI 参考](reference/cli.md#在当前会话里调用-freeswarm)。

## 当前 SDK 概念

| 构件 | 一句话定位 | 深入阅读 |
| --- | --- | --- |
| **Runtime** | 单次运行的实时控制面（`createRuntime()`）：负责管理 Agent、同步文件、推送事件流并安全收尾。 | [Runtime](runtime.md) |
| **Services** | 宿主机侧的共享能力（任务板、租约队列、评测器、Git 门禁等）：Agent A 通过 Service 写入、Agent B 读取，实现跨沙箱可控协作。 | [Services](services.md) |
| **Sandbox** | 为每个 Agent 启动独立 OpenSandbox 容器，提供私有工作区与资源上限隔离。 | [Sandbox 隔离沙箱](sandbox.md) |
| **Agent 与 Profile** | **Profile** 定义启动配置。**Agent** 是 Runtime 管理的运行实例，持有身份、状态、权限、工作目录，以及跨轮次保留的执行器 Session。 | [Agent 与 Profile](agents.md) |
| **Host Gateway** | 宿主机上的模型和 Service 调用入口，持有配置的上游凭据，并验证实际调用者、当前权限和 Schema。 | [Host Gateway](gateway.md) |
| **Trace Viewer** | 展示已有模型、工具、Service 和产物记录。执行 `anyswarm trace` 查看时间轴与原始依据，缺失记录保持未知。 | [Trace Viewer](trace-viewer.md) |

你的 **Harness** 本质上就是运行在宿主机的一段 TypeScript 代码：它声明共享 Services、配置各角色的 Profile 与权限、编排 Agent 何时行动，并独立判定任务是否完成。

## 一次典型运行会发生什么

1. **搭好舞台：** Harness 注册共享 Services（如交接存储或研究看板），定义角色 Profile 与 Sandbox 资源限制，然后调用 `createRuntime()`。
2. **拉起 Agent 并派发任务：** 调用 `runtime.spawn()` 启动隔离沙箱，再用 `runtime.send()`（或 `runInput()`）发送任务。Agent 启动后默认空闲，在收到输入前不会消耗任何 Token。
3. **跨沙箱受控协作：** 每个 Agent 在独立容器内使用文件和终端工具工作；已授权的 Service 可以通过原生工具、代码代理或 `swarm` CLI 使用。Bridge 认证 `ServiceCaller`，检查当前权限与 Schema，调用 Adapter 并记录结果。Adapter 自己实现业务规则。文件和网络访问还受实际沙箱策略约束。
4. **观测、验收与安全清理：** Harness 监听 `runtime.onEvent()`，必要时实时介入（`steer` / `interrupt`），在宿主机独立验收结果，最后调用 `runtime.close()`。Runtime 确认执行停止，归档会话和指定产物，再删除自有容器。回执会区分证据缺失、导出失败和待处理的清理。

---

**下一步：** 直接动手写代码——阅读 **[搭建第一个 SDK Harness](first-harness.md)**，随后从 **[Runtime](runtime.md)** 开始逐一深入每个核心构件。
