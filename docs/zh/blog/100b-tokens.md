---
title: 烧掉 1000 亿 Token 后，我们在多智能体集群上踩过的坑与解法
description: 以固定版本为背景，回顾 AnySwarm 早期架构与长程多智能体运行经验。
section: 深度文章
order: 1
---

本文记录 [8aa851b 版本](https://github.com/AnySwarm/anyswarm/tree/8aa851b147978e0a4ff610a7623cfbedaed471e1)
的架构与作者经验。文中参考应用和隔离选择以该版本为背景。
100B Token 是作者回顾，本文未提供公开的逐次运行费用核对，不能据此判定某种协作策略的收益。
当前用法见 [SDK 指南](../concepts.md) 和[实现手册](../../architecture/INDEX.md)。
下一版 Core 资源模型仍在评审。


> **核心观点：** 让你的 Coding Agent 去写协作 **Harness**；永远不要让它从零手搓底层 **Runtime**。

## 1. 烧掉 1000 亿 Token 换来的教训

在费马大定理形式化验证完成后不久，我们团队尝试用大规模多智能体集群（Agent Swarms）去冲击更难的形式化数学与工程问题。当时的直觉很自然：单个编码和推理 Agent 已经足够强了，只要把几十个 Agent 并行堆上去，理应能突破单会话的能力上限。

结果我们一路撞墙。叫停时，已经烧掉了 **1000 亿（100B）Token**——依然失败。

击垮我们的并不是单个模型写不出证明策略或改不好模块，而是当一次运行拉长到 1 小时以上时，**发生在 Agent 之间的所有系统级失控**：三只 Agent 读着同一份共享状态，却各自独立花二十分钟提交了字节级一模一样的错误方案；一只 Agent 证伪了某个诱人假设，一小时后下游 Agent 仍在沿着过时上下文继续构建；容器在清理阶段超时，直接抹掉了几小时尚未落盘的成果。

更痛苦的是迭代成本。每当我们发现协作策略不对——比如想从平级抢单改成“拆解 + 集成”分工——就不得不把底层的容器胶水、会话生命周期、工具权限和状态同步整套推倒重写。而当多小时运行陷入停滞，面对几百 MB 混杂在一起的日志，不管是人还是 Coding Agent 都答不出最基本的问题：*集群卡死是因为任务拆分太粗，还是队列锁死了？海量跨 Agent 对话到底产出了有效进展，还是只是在原地空转烧 Token？*

回看过去一年的开源生态：单智能体架构已经高度收敛——像 **Pi**（极简 `read / write / edit / bash` 内核）与 **DeepSeek Harness** 证明了跑好一个 Agent 不需要臃肿框架。但只要迈入**多智能体集群**，整个生态瞬间碎裂，每个人都在为测试一个协作想法而从零重造一套脆弱的分布式运行时。

**AnySwarm** 正是从这些伤疤里长出来的。它不是又一个“大一统编排框架”，而是沿最清晰的边界切开两层：**怎么隔离与运行一群 Agent（Runtime）**，以及**怎么组织它们协作（Harness）**。

![图 1：Harness 定义协作策略，Runtime 统一管理隔离 Agent 会话与宿主管控 Services](../../../website/public/blog/anyswarm-system-architecture.png)

*图 1：Harness 定义协作策略，同一套 Runtime 管理隔离的 Agent 会话并管控共享 Services 访问。Agent 档案与 Service 状态各自独立可查，沙箱销毁严格发生在导出确认之后。*

---

## 2. 拆解开源多智能体系统：Runtime 与 Harness 的天然分界线

过去一年最受关注的三个多智能体系统——**SwarmChat**、**ScaleMAS** 与 **DeepSeek Super-agent**——表面上南辕北辙：

- **SwarmChat** 把协作建模成给 Agent 用的 Slack 频道、线程与角色策略；
- **ScaleMAS**（FAIR & Harvard）彻底抛弃群聊和中心协调者，让 128 个异步 Agent 只通过共享引文库（`Publish` / top-*k* `Search` / `Visit`）交互；
- **Super-agent** 面向持续的人机与 GitHub 协作，用常驻 Router 会话按需派发静默的后台 Worker。

这些系统有共同的执行需求，但实际的进程与隔离模型各有差异。所述版本的 SDK 为**拥有本地工具的有状态 Agent 会话**提供按需拉起（`spawn`）、空闲时不烧 Token 的长会话保持、执行中途纠偏或中断（`send` / `interrupt` / `stop`）、不泄露凭据的模型与工具网关，以及防丢产物的可靠导出清理。

它们的重要差异包括**共享状态如何建模**与**外层循环如何调度回合**。AnySwarm 正是沿着这条缝把系统切开：把同质化的基础设施沉入 **Runtime**，把富有表达力的协作契约留在用户空间的百行 **Harness** 里。从群聊协作切换到引文图谱，不再意味着重写一套分布式系统，可以由应用侧替换宿主控制代码。具体改动量取决于执行方式和状态契约。

---

## 3. 用宿主 Service 取代裸 A2A：未来的软件是写给 Agent 用的 App

很多人的第一直觉是给沙箱里的 Agent 一个 `send_message(peer_id)` 工具，让它们用自然语言自由协商（裸 A2A）。但在长程运行中，无结构 A2A 恰恰是集群失控的温床：并发一高，聊天记录迅速撑爆上下文，更致命的是**自然语言无法强制执行确定性不变量**。Agent A 说“我修好了并且测试通过”，靠自然语言既锁不住共享资源，也校验不了 Schema，更无法保证测试真的跑过。

这促使我们形成了一个核心判断：**未来我们编写的大多数软件，本质上都是写给 Agent 使用的微应用（Agent-Native Apps）。** 当几百个并发 Agent 成为软件的 24/7 主用户时，事务、独占租约、乐观并发、分页限流、权限隔离与客观验证门禁比人类时代更加重要。

该版本通过宿主侧的强类型 **Service** 暴露共享应用，可以实现任务池、排行榜、引文库、验证器和聊天。文件、Git 账户和允许的网络访问仍需按具体执行策略管理。沙箱内所有调用经过 **Service Bridge**，先验证容器 Token、校验输入输出 JSON Schema、按 Profile 执行 ACL 权限检查，并注入**不可伪造的 `caller` 身份（`agentId`、`profile`、`runtimeId`）**。该入口不接受调用参数替换认证身份。Service 授权约束其注册操作，文件与网络的其他访问路径由实际隔离策略约束。提交 Service 可以检查捕获的候选，并根据真实编译与测试结果作出判断。

---

## 4. 面向规模演进：为什么选择 OpenSandbox 与增量工作区

AnySwarm 的默认执行层使用 **OpenSandbox**。生命周期 API 管理沙箱，容器内的 **`execd`** 执行命令和文件操作。本地 setup 使用 Docker，也可连接已有的 OpenSandbox 部署。隔离与出口网络策略由所用部署决定。

在工作区与产物安全上，AnySwarm 在每个沙箱内配对特权轻量监管者（**Worker**）与非特权 **Agent** 进程：

- Profile 可使用只读工作区（`writable: false`）。宿主 Service 分配任务后，Harness 可通过 `runtime.files.replace` 安装私有文件树并允许写入，前提是完整原始摘要仍然匹配。该操作不用于替换共享挂载。
- 清理阶段严格执行 **Stop → Export → Delete**：先停 Agent、导出完整会话与指定产物并落盘核验，确认无误才删沙箱；必选导出失败时保留在 `cleanup: pending`，由原 Runtime 重试，或在已配置持久恢复且满足同机同次启动条件时使用 `anyswarm recover`。可选导出失败不一定阻止清理。

---

## 5. 为 Coding Agent 而生的双层可观测性

当今绝大多数可观测工具都默认“读日志的是人类”。但在高频迭代 Swarm 的真实日常里，排查失败、定位瓶颈、修改 Harness 的主力工程师其实是你手里的 **Coding Agent**。

把几十个 Agent 跑几小时产生的几百 MB 数据塞进一个扁平 `events.jsonl`，瞬间就会撑爆 Coding Agent 的上下文。因此所述版本分别保存应用结果与 Runtime 记录。Runtime 文件位于 `outputDir/<runtimeId>/`，可以从应用报告查到对应运行，包含两类记录：

1. **按 Agent 分区的执行档案**（`<runtimeId>/<agentId>/` + 脱敏模型轨迹 `model-trace/`）：Coding Agent 先看全局摘要，精准锁定异常成员后再按需钻取单只 Agent 的轨迹；
2. **独立的 Service 记录**（`service-calls.jsonl` 与可选状态导出）：Coding Agent 可核对调用、队列和租约。业务状态能否恢复取决于 Service 及其存储。

当人类需要直观复盘时，同一份目录用零依赖内置浏览器 **[Trace Viewer](../trace-viewer.md)**（`anyswarm trace`）可以查看已有的并行活动、Service 调用与导出文件。缺失或未保存的记录不能由 Viewer 补齐。

![图 2：按 Agent 分区的执行档案与独立 Service 记录提供互补的双层运行视角](../../../website/public/blog/anyswarm-run-observability.png)

*图 2：按 Agent 分区的执行档案与独立 Service 记录提供互补的双层视角，支持从运行总览精准钻取到单只 Agent 及其关联证据。*

---

## 6. 同一套未改动 Runtime 上的参考 Harness

本节记录 [8aa851b 版本的参考应用](https://github.com/AnySwarm/anyswarm/blob/8aa851b147978e0a4ff610a7623cfbedaed471e1/examples/README.md)。
Personal（`super`）随后按 [#395](https://github.com/AnySwarm/anyswarm/issues/395) 退役，已不是当前包的入口。
新建 Harness 可从 `anyswarm eject example --dir ./my-harness` 开始。

为了验证 Runtime 与 Harness 解耦的表达力，我们在同一套未改动的 `@anyswarm/core` Runtime 上构建了多组正交参考 Harness（通过确定性 CLI、TypeScript SDK 或 JSONL RPC 驱动，不绑定重型终端 UI）：

| 参考 Harness | 输入 | 协作拓扑 | 宿主职责 |
| --- | --- | --- | --- |
| **`autoresearch`**（代码优化应用） | 目标代码 + 评分器 | 无中心 Peer 集群围绕客观指标并行演化 | 候选归属、成员互评与评测 |
| **`code`** | 代码仓库 + 任务 Spec | 隔离委派 + 宿主机确定性测试门禁 | 工作区捕获、按配置执行检查和应用补丁 |
| **[历史 `super`](https://github.com/AnySwarm/anyswarm/blob/8aa851b147978e0a4ff610a7623cfbedaed471e1/examples/super/README.md)** | GitHub / 外部事件流 | 宿主机常驻 Router + 最小权限短生命周期沙箱 | 限定 GitHub 访问范围和批准 Draft PR |

该历史版本还包含 5 种参考拓扑——[Subagents](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/harnesses/subagents.md)、[TaskPool](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/harnesses/taskpool.md)、[PeerMesh](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/harnesses/peermesh.md)、[Substrate](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/harnesses/substrate.md) 与 [Lead-Worker](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/harnesses/lead-worker.md)——全部共用同一底座。

---

## 7. 开始上手

随着模型越来越强，让你的 Coding Agent 读取 `@anyswarm/core` 与内置 `AGENTS.md` 去编写和迭代上层 Harness 已经足够便宜；真正不该每次从零重写的，是底层的隔离运行与可观测底座。

- **快速上手：** [安装与首次运行指南](../quickstart.md)
- **免安装体验：** [在线交互式 Trace Viewer 演示](https://anyswarm.github.io/anyswarm/trace-demo/)
- **GitHub 仓库：** [https://github.com/AnySwarm/anyswarm](https://github.com/AnySwarm/anyswarm)
