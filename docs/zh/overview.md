---
title: 文档总览
description: 使用 AnySwarm 运行有实际用途的多 Agent 工作流、检查证据，并用 TypeScript SDK 定制协作。
section: GET STARTED
order: 0
---

AnySwarm 是面向多 Agent 团队的 TypeScript SDK 与 CLI，提供独立工作区、共享状态和可检查的结果。**Harness** 定义角色、协作与结束条件；**Runtime** 运行团队、鉴权 Service 调用并收集记录与产物。

## 从一项工作开始

| 工作 | 成员如何协作 | 查看什么 |
| --- | --- | --- |
| [仓库工程交接](quickstart.md) | Root 将独立源码检查交给子 Agent，核对引用后编写 `report.md`。 | 子 Agent 的文件阅读、交接发现与导出报告；通用 Subagents 不独立认证内容结论。 |
| [AutoResearch](autoresearch.md) | Peer 探索并 Review Patch，宿主控制的 Evaluator 给冻结候选评分。 | 候选身份、Review、训练反馈与最终评测。可编辑的双 Peer FrontierCS-2 示例有单独的模型、评测器和资源要求。 |

无需安装即可打开[真实 p-limit 交接回放](https://anyswarm.github.io/anyswarm/trace-demo/index.html?run=p-limit-handoff)。在 **Files & Results** 中可以阅读原始报告。

## 三层示例路径

1. **Tier 1——运行任务或学习 SDK。** 用[快速上手](quickstart.md)检查自己的仓库；编写 Harness 时按[第一个 Harness](first-harness.md) → [并行 Swarm](build-your-harness.md)学习。SDK 教程使用 0.6.0 或匹配的源码构建包。
2. **Tier 2——应用与协作参考。** 了解 [AutoResearch](autoresearch.md)，再按需求研究 [Subagents](harnesses/subagents.md)、[TaskPool](harnesses/taskpool.md)、[Substrate](harnesses/substrate.md)。这三种拓扑在共同 Runtime 环境之上，由宿主创建本地业务 Services。
3. **Tier 3——进阶源码与集成。** `super`、`code`、`harness-session` 和各个 Service 示例供开发者查阅，Code 开发暂时暂停。[PeerMesh](harnesses/peermesh.md) 需要 Gitea、Mattermost、MySQL 与 Board 进程；[Lead-Worker](harnesses/lead-worker.md) 需要 Gitea。完整清单见[示例目录](../../examples/README.md)。

## 理解底座

先读[核心概念](concepts.md)，再按需查阅 [Sandbox](sandbox.md)、[Runtime](runtime.md)、[Agent 与 Profile](agents.md)、[Host Gateway](gateway.md)、[Services 与权限](services.md)、[Trace Viewer](trace-viewer.md)。普通多 Agent Harness 用一个 Runtime 管理整个团队，不需要为每位成员建立一个宿主应用。

本地输入在 Run 开始时捕获，再复制到各自独立的 Sandbox。协作 Service 显式管理共享状态。产物导出、清理回执与业务验收分别记录，输出不会自动覆盖输入目录。

## 交给你的 Coding Agent 定制

[可复制的作者 Prompt](build-your-harness.md#coding-agent-prompt) 会导出真正的 `parallel-swarm` 工程，读取其中面向使用者的 `AGENTS.md` 和已安装 SDK 类型，再根据业务需求修改。AnySwarm 仓库维护者指引不作为你的业务应用指南。

准确 API 与参数见 [SDK 与 API 参考](reference/api.md)、[CLI 参考](reference/cli.md)、[类型与源码映射](reference/types.md)。已发布行为见[发行版本](latest.md)，内部实现与边界见[架构手册](../architecture/INDEX.md)。
