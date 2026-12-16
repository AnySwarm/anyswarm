---
title: 文档总览
description: 使用 AnySwarm TypeScript SDK 与 CLI，在隔离沙箱中运行多智能体协作、通过宿主机服务强约束状态，并在浏览器中完整回放每次运行。
section: GET STARTED
order: 0
---

在现有项目中使用 Codex 或 Pi 时，可直接启动 [FreeSwarm](reference/cli.md#在当前会话里调用-freeswarm)，无需 Docker。需要隔离执行和回放时，请使用下方的 OpenSandbox 工作流。

AnySwarm 是一套面向多智能体系统的 TypeScript SDK 与 CLI（`@anyswarm/core`），核心解决三件事：**独立容器沙箱隔离**、**宿主机强管控的共享 Services**、以及**零依赖本地可观测 Trace**。

- **Harness（编排层）**：你编写的 TypeScript 程序，负责定义共享 Services、Agent 角色 Profile 与权限、任务编排循环以及宿主机验收规则。
- **Runtime（运行时）**：执行 Harness 的控制面，负责拉起独立 OpenSandbox 容器、将模型 API Key 严留在宿主机网关、校验每次 Service 调用的身份与 Schema，并在清理容器前完整归档轨迹与产物。

## 零安装先看效果

无需配置 Docker 或 API Key，直接在浏览器打开 [在线 Trace 演示](https://anyswarm.github.io/anyswarm/trace-demo/)，即可交互式缩放查看真实的多智能体并行泳道、鉴权 Service 调用与导出产物。

## 推荐阅读路径

1. **[快速上手](quickstart.md)** — 安装 `@anyswarm/core`，初始化本地 OpenSandbox，跑通第一个多沙箱任务并用 `anyswarm trace` 查看结果。（使用 Claude Code / Codex？直接把纯 Markdown 的 [Agent 安装指南](../../SETUP.zh.md) 交给它。）
2. **[核心概念](concepts.md)** — 2 分钟建立对六大核心构件与一次完整运行流程的心智模型。
3. **[搭建第一个 SDK Harness](first-harness.md)** — 用几十行 TypeScript 写出一个包含宿主 Service、读写权限隔离与字节级验收的最小双 Agent 系统。
4. **核心 SDK 与插件接口** — 按需深入阅读 [Runtime](runtime.md)、[Services](services.md)、[Sandboxes](sandbox.md)、[Agent 与 Profile](agents.md)、[Host Gateway](gateway.md) 与 [Trace Viewer](trace-viewer.md)。
5. **[旗舰案例拆解：AutoResearch](autoresearch.md)** — 看上述六大构件如何串联成一个完整的多 Peer 自主研究与宿主机权威评测闭环。
6. **[如何设计 Harness](harnesses/index.md)** — 一套实用的设计框架：先设计 Services，再定 Profile 与权限，最后用事件与编排把它们串起来；并配三种典型范式（[Subagents](harnesses/subagents.md)、[TaskPool](harnesses/taskpool.md)、[Substrate](harnesses/substrate.md)）。

## 一个包同时提供 SDK 与 CLI

`@anyswarm/core` 同时包含宿主机 CLI 与 TypeScript SDK：

| 使用界面 | 覆盖能力 | 参考文档 |
| --- | --- | --- |
| **CLI** | `anyswarm setup`、`doctor`、`update`、`run`、`eject`、`trace` 以及内置 `--harness` 运行入口 | [CLI 参考](reference/cli.md) |
| **Core SDK** | `createRuntime`、`createSandbox`、`ServiceRegistry`、`runInput`、`runWithReport`、`createHarnessSession` | [SDK 与 API 参考](reference/api.md) |
| **类型定义** | Runtime、Service、Profile、事件流与验收回执的公开 TypeScript 契约 | [类型定义与源码映射](reference/types.md) |
