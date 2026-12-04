---
title: 核心概念
description: 2 分钟了解 AnySwarm 的六大核心构件，以及一次多智能体运行从启动到收尾的完整流程。
section: GET STARTED
order: 2
---

基于 `@anyswarm/core` 构建的每一个多智能体系统，都是围绕你自己的 **Harness** 应用，组合以下 **六个核心构件**。

## 六大核心构件

| 构件 | 一句话定位 | 深入阅读 |
| --- | --- | --- |
| **Runtime** | 单次运行的实时控制面（`createRuntime()`）：负责管理 Agent、同步文件、推送事件流并安全收尾。 | [Runtime](runtime.md) |
| **Services** | 宿主机侧的共享能力（任务板、租约队列、评测器、Git 门禁等）：Agent A 通过 Service 写入、Agent B 读取，实现跨沙箱可控协作。 | [Services](services.md) |
| **Sandbox** | 为每个 Agent 启动独立 OpenSandbox 容器，提供私有工作区与资源上限隔离。 | [Sandbox 隔离沙箱](sandbox.md) |
| **Agent 与 Profile** | **Profile** 定义角色（系统提示、模型、镜像、权限）；**Agent** 是按 Profile 创建的持久化会话，可跨轮次保留上下文。 | [Agent 与 Profile](agents.md) |
| **Host Gateway** | 沙箱之外的唯一可信边界：将模型 API Key 严留在宿主机，并在每次 Service 调用时校验不可伪造的身份、权限与 Schema。 | [Host Gateway](gateway.md) |
| **Trace Viewer** | 记录所有模型请求、工具执行、Service 交接与导出产物；执行 `anyswarm trace` 即可在浏览器中缩放排查时间轴。 | [Trace Viewer](trace-viewer.md) |

你的 **Harness** 本质上就是运行在宿主机的一段 TypeScript 代码：它声明共享 Services、配置各角色的 Profile 与权限、编排 Agent 何时行动，并独立判定任务是否完成。

## 一次典型运行会发生什么

1. **搭好舞台：** Harness 注册共享 Services（如交接存储或研究看板），定义角色 Profile 与 Sandbox 资源限制，然后调用 `createRuntime()`。
2. **拉起 Agent 并派发任务：** 调用 `runtime.spawn()` 启动隔离沙箱，再用 `runtime.send()`（或 `runInput()`）发送任务。Agent 启动后默认空闲，在收到输入前不会消耗任何 Token。
3. **跨沙箱受控协作：** 每个 Agent 在独立容器内使用文件和终端工具工作；需要共享发现、领取任务或提交候选 Patch 时，通过 `swarm` CLI 调用宿主机 Service——Host Gateway 校验其不可伪造的 `ServiceCaller` 身份与权限后执行并返回结果。
4. **观测、验收与安全清理：** Harness 监听 `runtime.onEvent()`，必要时实时介入（`steer` / `interrupt`），在宿主机独立验收结果，最后调用 `runtime.close()`。Runtime 按 `Stop → Export → Delete` 顺序先归档全部轨迹与产物，再删除容器。

---

**下一步：** 直接动手写代码——阅读 **[搭建第一个 SDK Harness](first-harness.md)**，随后从 **[Runtime](runtime.md)** 开始逐一深入每个核心构件。
