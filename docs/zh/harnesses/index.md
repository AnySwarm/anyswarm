---
title: 选择示例
description: 按任务选择 CLI 首跑、SDK 教学、应用、协作参考或进阶集成，并在运行前了解设施要求。
section: EXAMPLES
order: 10
---

**Harness** 定义团队如何分工、共享信息、检查结果与结束。先按工作目标选择示例，再了解它的协作机制。[示例目录](../../../examples/README.md) 维护完整源码、依赖与状态清单。

## 三层入口

| 层级 | 用途 | 示例 |
| --- | --- | --- |
| **1 · 使用与教学** | 完成一项有用任务，再分两步学习 SDK。 | [Subagents 仓库交接](../quickstart.md)；[第一个 Harness](../first-harness.md) → [并行 Swarm](../build-your-harness.md)。SDK 教程使用 0.6.0 或匹配的源码构建包。 |
| **2 · 应用与参考拓扑** | 了解应用，或定制协作机制。 | [AutoResearch](../autoresearch.md)，使用当前 FrontierCS-2 准备路径；[Subagents](subagents.md)、[TaskPool](taskpool.md)、[Substrate](substrate.md)。 |
| **3 · 进阶源码与集成** | 学习协议、守护进程或外部服务集成。 | `super`、`code`、`harness-session` 和单点 Service 示例；[PeerMesh](peermesh.md)、[Lead-Worker](lead-worker.md)。Code 开发暂时暂停。 |

## 选择前先看设施要求

实际运行 Agent 的示例都需要 OpenSandbox、兼容 Worker/执行器和模型访问。`anyswarm setup` 准备共同 Runtime 环境，不会为各应用部署额外业务设施。

| 示例 | 额外设施 |
| --- | --- |
| First Harness、Parallel Swarm、Subagents、TaskPool、普通 Substrate | 入口创建进程内 Services 和本地存储，无需额外业务服务部署。 |
| AutoResearch / FrontierCS-2 | Linux x86-64、Git LFS、Python、本地 Docker、准备好的 benchmark/checker 镜像与 K3 路由，见[当前要求](../autoresearch.md)。 |
| PeerMesh | Gitea、Mattermost、MySQL 与上游 Board 进程。 |
| Lead-Worker | Gitea；可选动态模式还需检查 Service 与候选验证镜像。 |
| 可选 Lean 工作负载 | 对应 checker/toolchain，部分配置还需 [Mathlib Search](../../../examples/services/mathlib-search/README.md)。 |

PeerMesh 和 Lead-Worker 要求 OpenSandbox 通过 `dns+nft` 执行 Git 网络 allowlist。见[部署职责](../../../deploy/README.md)。

## 运行或定制 Harness

按[快速上手](../quickstart.md)，用已有 `subagents` 入口从自己的仓库生成 `report.md`。其他内置名称包括 `autoresearch`、`taskpool`、`peermesh`、`substrate`、`lead-worker`、`notes` 和 `messages`；每个名称加载对应的标准 Harness 模块，仍需相应配置与设施。

共享 CLI 负责加载、初始目录捕获、会话生命周期和 RPC 封装。角色、Services 和验收由示例负责。Sandbox 私有副本不会持续同步原目录，导出结果也不会自动覆盖它。

需要定制时，按 [SDK 教学与作者 Prompt](../build-your-harness.md) 操作，并遵守页面明确的版本边界。普通团队共享一个 Runtime，任务完成、独立业务验收、导出和清理分别记录。

## 五种协作模式一眼看懂

| Harness | 团队怎么协作 | 核心共享服务 | 最终产出 |
| --- | --- | --- | --- |
| **[Subagents](subagents.md)** | **层级分工**：主 Agent（`/root`）拆解任务并按需拉起子 Agent，通过邮箱收发消息、汇报结果 | 成员管理与邮箱服务（`collaboration`） | `/root` 整合后的答复与导出文件 |
| **[TaskPool](taskpool.md)** | **任务池抢单**：所有成员默认只读看任务，抢到独占任务后解锁写权限；做完或超时自动换新人补位 | 任务池（`task`）、资料库（`context`）、版本化工作区（`workspace`）与可选验证器（`judge`） | 发布的结论资料与合并到主干的代码修订 |
| **[PeerMesh](peermesh.md)** | **扁平研发小组**：没有管理员，大家在共享任务板上自由登记自己正在做的模块、在群里协商分工，各自开分支提 PR，由宿主核验合入 | 共享任务板、群聊/私信（Mattermost）与代码托管（Gitea） | 核验合入后的主干代码与每位成员的 Git 记录 |
| **[Substrate](substrate.md)** | **共享成果库**：没有任务表也不发私信，多名成员并行探索并把结论写进只增不改的数据库，通过引用彼此的成果持续迭代 | 不可变成果库（SQLite：`publish` / `search` / `visit`） | 全部研究条目、引用图谱与导出文件（支持 Lean 定理验证） |
| **[Lead-Worker](lead-worker.md)** | **主管-执行闭环**：一名主管定方向、多名成员认领子任务并交代码；系统强制主管读完一线反馈再发新方向，成员读完新方向再交代码 | 任务与反馈板（SQLite）+ 代码托管（Gitea） | 经核验的 Git 提交与每轮反馈记录 |

## 两个 Agent 同时想做同一件事时会怎样？

这个问题能立刻看清五种模式最本质的差异：

- **TaskPool**：**严格互斥**。同一任务只允许一人持有，抢到的人才能写代码并继续调用模型；没抢到的人保持只读，继续挑别的任务。
- **PeerMesh**：**登记不加锁，靠聊天商量**。多人可以同时在板上登记相近的关注区域，遇到重叠就在频道或私信里自行协调。
- **Lead-Worker**：**先到先得、认领即绑定**。通过数据库事务锁定唯一负责人，认领后不会自动过期或改派。
- **Substrate**：**自由探索、彼此引用**。没有“抢任务”的概念，大家各自推进并把有价值的结论发到库里，后面的人直接检索并引用。
- **Subagents**：**由上级统筹划分**。父节点负责拆活、用消息提醒下属或在必要时中断调整，不额外加文件锁。

## 从需求出发设计你自己的多智能体系统

如果内置模式不能完全贴合你的场景，可以按下面四个设计问题从需求反推出自己的 Harness：

| 设计问题 | 你的需求特征 | 推荐选择 |
| --- | --- | --- |
| **1. 共享状态与 Services** | 轻量实验、单机内存状态 / 需要持久查询与事务防冲突 / 已有 Python·Go·Git 验证后端 | 内存 TS 类（`createInProcessAdapter`） / 宿主机 SQLite Service / 外部 HTTP Service（`createHttpJsonAdapter`） |
| **2. 成员通信方式** | 开放探索、沉淀共享知识 / 明确上下游派活 / 长任务中途补充约束或提醒 | 共享黑板或引文库（主动读写） / 邮箱与定向消息 / `send({ mode: 'steer', wakeIfIdle: false })` 非唤醒转向 |
| **3. 分工与防冲突机制** | 写同一代码库需严格互斥 / 扁平团队协商开发 / 开放式并行研究 | 只读起步 + 独占租约 + `files.replace({ writable: true })` / 个人分支 + PR 核验 / 自由探索 + 显式引用汇聚 |
| **4. 控制循环与验收收尾** | 避免死等、避免空交付、避免容器泄漏 | 给每轮等待加超时并监听 `error` / 意外 `exit`；将 `settled.outcome === 'completed'`、**独立业务产物验收**与 **`receipt.cleanup === 'complete'`** 分开判定 |

> **动手演练**：想从最小双 Agent 模板上手，请先看 **[第一个 SDK Harness](../first-harness.md)**；想把上述四个设计选择落地成完整的多智能体研究团队，请阅读 **[实战：构建 Swarm Harness](../build-your-harness.md)**。
