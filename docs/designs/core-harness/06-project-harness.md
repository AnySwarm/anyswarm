# 项目 Harness 的共同入口

[#334](https://github.com/AnySwarm/anyswarm/issues/334) 以 [45775d7 设计修订](https://github.com/AnySwarm/anyswarm/tree/45775d7312e62a791ab8a097c5e7715dc3c9d548/docs/designs/core-harness) 为基线，替代 #280 的冲突条款。后续安装决策统一宿主入口为 `anyswarm`，由 npm 管理安装和更新。Worker 内部继续使用 `swarm`。[#351](https://github.com/AnySwarm/anyswarm/issues/351) 将宿主 CLI 收口到显式单次执行、JSONL RPC、源码导出及环境与记录管理。Run 拥有者可以控制任意已登记成员，动作以 Agent ID 和 requestId 标识，Harness 负责同步任务与生命周期。Service 显式提供独立的只读实时状态。作者以 TypeScript 源码和配置为入口，发行包继续使用构建产物，显式 JS/MJS 入口保持兼容。三应用用同一个源码导出机制，业务代码及导出清单分别由应用工单交付。成员控制、状态变化和导出后的修改验证沿用 #334，安装与升级门禁以 #351 为准。

本页记录随 [#257](https://github.com/AnySwarm/anyswarm/issues/257) 实施 PR 一起评审的共同入口合同；当前实现见 [Project Harness](../../architecture/23-project-harness.md)，验收状态由原 Issue/PR 跟踪。Core 文件、事件和停止合同以 [#255](https://github.com/AnySwarm/anyswarm/issues/255) 的最终实现版本为准。仓库的 [Architecture](../../architecture/INDEX.md) 说明已实现的行为。

## #281 作者合同与可恢复的交互

[#281](https://github.com/AnySwarm/anyswarm/issues/281) 依据 [f36055f2 设计修订](https://github.com/AnySwarm/anyswarm/tree/f36055f286687e7658b2818e7c065a1d5588f1b2/docs/designs/core-harness) 收敛作者入口。`Harness.run(HarnessContext)` 定义协作，`HarnessSession` 提供一次前台 Run 的控制和观察，Core Runtime 管理其 Agent 资源。SDK、显式前台和 JSONL RPC 使用同一个定义。Session 管理受理、回执核对、提问、观察和最终报告。Harness 继续管理业务、调度、产物核验及自有设施。原类型名以弃用别名兼容。新的终端界面由 [#280](https://github.com/AnySwarm/anyswarm/issues/280) 在此合同上消费。

- 已接纳 Run 的结束顺序为封闭新工作、结算提问、记录当时的回执和持久报告。迟到物理回执沿原身份核对。Run 保存失败和客户端传输失败各有独立结果。
- 原生 context disposition 带真实持久条目和消息 ID。实时逐消息增量和查询投影共享身份。已丢弃输入不可由下一轮重新注入。
- 全部待答问题占用实际恢复及最大合法答案预算。展示字段在 256 KiB 默认快照预算内裁剪。进程内 completion、最终事件和前台协议共享有界结果和可信 Host 报告引用。
- 只读查询按在途寿命释放身份和响应。变更继续保留原请求身份。慢订阅者超限时失效，通过独立错误回调请求重新订阅。运行结果和原始事件源缺口仍沿原合同处理。

当前实现、预算和失败语义见 [Harness 生命周期](../../architecture/23-project-harness.md)。两种 Pi 及包外候选的验收归 #281。

## #337 AutoResearch

[#337](https://github.com/AnySwarm/anyswarm/issues/337) 采用 [45775d7 的 Core 和 Harness 合同](https://github.com/AnySwarm/anyswarm/tree/45775d7312e62a791ab8a097c5e7715dc3c9d548/docs/designs/core-harness)。正式案例可配置四个平级成员，并提供同一任务的两成员配置。用户选择受支持的模型，Kimi K3 是可选配置。成员自行认领方向、交流、复核与采用候选。宿主负责共享预算、可信评测和收尾。[#351](https://github.com/AnySwarm/anyswarm/issues/351) 为 demo 保留单次任务入口和 Trace，成员控制由 SDK/RPC 提供。自定义 evaluator 配置与正式 benchmark 适配复用同一 Harness。包外、正式评测和资源验收沿用 #337，其中模型验收使用获准的真实模型。[AutoResearch 实现](../../architecture/28-autoresearch.md)

## 模块与路径

```ts
type HarnessInput = { cwd: string; prompt: string };
```

普通命令从启动目录解析相对 `--cwd`、模块路径和包名。省略 `--cwd` 时使用启动目录。解析得到的绝对项目路径和 prompt 原文构成此次任务。模型、Sandbox、Service、并发、期限和输出位置由运行配置提供。

模块默认导出包含 `apiVersion: 1`、`id` 和 `run(context)` 的对象。加载器先解析内置名、显式本地 TypeScript 或 ESM 文件，或从启动目录解析已安装包入口，再校验模块形状和版本。模块使用自身的 `import.meta.url` 解析附带资源，导入时保持无运行分配、无终端 I/O。安装后的 CLI 运行编译产物，显式作者入口支持本地多文件 TypeScript。

应用层宿主为 `run` 提供任务、固定初始树及其摘要、运行配置、Run ID、输出目录、AbortSignal 和状态及事件上报函数。Harness 选择用户任务的接收者和文件版本，创建 Runtime 与协作设施，并返回业务、产物和资源回执。Host 保存公共结果和报告。二者通过 AbortSignal 请求停止，资源由创建它的一方收尾。

模块可以声明运行中输入能力，并在实际路由就绪后注册处理函数。未声明时返回 `OPERATION_UNSUPPORTED`。已声明且暂未就绪时报告当前状态。就绪后回复实际接纳结果，保留已排队或未知状态。输入重试沿用原请求身份。

## 捕获与安装

1. Host 校验项目目录，选择 Run 输出目录。默认位置在项目外。显式置于项目内的 Run 目录从本次捕获范围排除。
2. Git 项目枚举选定目录内实际存在的已跟踪文件和未被忽略的未跟踪文件，读取当前工作树字节。非 Git 项目枚举普通文件。Git 管理路径排除，普通隐藏文件参与相同的选择。
3. 按 Core FileTree 校验归一化路径、对象类型、模式、原始字节与配额。使用根目录约束和文件打开前后检查抵御路径替换，在检测到源发生变化时有界重试或明确失败。选定范围内的 Gitlink 报出路径并拒绝。已加载且满足配额的 Git LFS 文件按当前字节读取，尚未加载的 LFS 指针报出路径并拒绝。空目录按 FileTree 规则没有条目。捕获设总时限、路径深度和遍历条目上限。捕获记录包括选择规则、文件数量、字节量和总摘要，并保存每个文件的相对路径、字节量、模式和摘要。目录遍历可以检测到具体变化，整个工作树在遍历期间仍可能发生并发修改。
4. Harness 每次创建项目 Agent 时显式传入选择的树及版本来源。Core 安装到 Sandbox 的 `/workspace/project` 后才允许首轮任务。初始树捕获一次。后续成员使用它或明确选定的固定业务版本。运行中的成员写入留在私有工作目录。结果保存至 Run 输出目录。Code 可按同一规则重新捕获用户目录，用于后续轮次及候选合并。

Team Git 使用同一树初始化固定提交，以单次提交保存字节和模式。Agent 在首轮执行前已有该版本的项目文件。Git 初始化在已填充的目录中建立与固定版本一致的 Git 索引、远端和成员分支，保留现有项目字节。Role 脚本及控制状态存放在运行设施路径。

## 生命周期与 RPC

同一宿主运行入口接受直接 CLI 调用或 stdio RPC。RPC 进程先发 `ready`，接纳一条带 ID 的 `run`，立即回 `starting` 与 Run ID。捕获、创建和执行异步推进。进入 `running` 的依据是 Harness 上报的实际就绪状态。Core 订阅先于 spawn/send，以 `onEvent` 提示串行刷新 `get/list/state`，领域状态由 Harness 另行提供。

| 控制 | 行为 |
| --- | --- |
| Code | [#336](https://github.com/AnySwarm/anyswarm/issues/336) 默认由可写 Root 在隔离项目副本中直接编辑。用户用自然语言要求委派时，Root 可在本轮最多启动两个独立子 Agent，并收取结果。宿主合并、验证并把授权改动写回当前项目。入口、状态及失败行为见 [Code Architecture](../../architecture/26-code.md)。 |
| `run` | RPC 从请求取得任务。复用相同 ID 与参数返回原接纳回执。改参冲突，另一启动请求被拒绝。 |
| `status` | 查询当前宿主、已知 Agent 和业务状态。启动前、启动中、运行、停止中与终态分别记录。 |
| `input` | 根据 Harness 声明和运行状态路由，串行接纳，保留原请求身份和实际回执。 |
| `stop` | 优先关闭 run/input 接纳并发出停止请求，立即回复实际状态。尚未启动时确认无活动 Run 并退出。已排队的未执行请求获得取消回执，已提交请求保留实际接纳或未知状态。 |
| `event` 和 `result` | 事件与结果带 Run ID。收尾包括必需导出、资源清理和报告保存。最终结果在正常管道上完成输出后退出。 |

Host 沿用有界 JSONL 行和命令队列。协议记录独占 stdout，诊断写 stderr。请求 ID 与规范化操作参数绑定，同 ID 改参返回冲突。普通命令使用有界队列，状态查询与停止独立于普通输入队列处理，在启动、模型等待和停止期间保持可用。单条无效命令返回 error。EOF、进程信号及管道错误触发有界停止。普通前台运行不监听 RPC EOF。退出码与 [#257 第 5 节](https://github.com/AnySwarm/anyswarm/issues/257) 一致。

Harness 在异步捕获、设施或 Agent 创建返回后复核停止状态。关闭后到达的创建结果进入清理或记录为 pending。公共结果保留业务结局、结束原因、产物、必需导出与清理回执、报告保存结果，列明 pending 和仍由外部拥有的设施。

## 各 Harness 的接线

| Harness | 初始任务与后续版本 |
| --- | --- |
| Subagents | Root 收到用户 prompt。Root 与 child 从选定树启动，保留委派、上下文 fork 和回传。 |
| TaskPool | Prompt 成为 Mission 目标。首个 Mission Workspace 版本和每次私有安装均保留所选树的字节、路径与模式。Workspace Service 继续对公共发布执行领域路径与授权校验。Discovery 先获得真实的私有只读项目目录。领取时按权限和原 fence 安装任务版本并开放写入。Replacement 记录所选版本来源。 |
| PeerMesh | Prompt 成为项目 issue 内容。团队 Git 从初始树建立，每个 peer 取得相应树、固定 Git 基线及成员分支。保留同伴协调与 Git 交付。 |
| Substrate | 用 prompt 开启问题，各 peer 在初始树上检索、发布和引用。FATE 保留明确的 benchmark 入口。 |
| Lead–Worker | 静态和动态入口使用同一个项目与目标。静态路径保留反馈和交付的 owner、commit、path、长度及摘要校验。普通任务可以在同一个方向上完成，不要求 supplement 或在产物写入方向全文。动态路径复用成员、管理和反馈调度。Orders 的专属提示、checker 和最终验收保留在专用适配器。 |
| Notes | Writer 根据项目和任务写入 Notes Service，reader 取回并形成可检查产物。 |
| Messages handoff | 生产者根据本次项目和任务生成交接内容，消费者通过 Service 取得后写出产物。探针的固定载荷留在测试中。 |

## 验证方式

CLI、RPC、Worker 和安装后的调用路径执行 [#257 的 A1–A12](https://github.com/AnySwarm/anyswarm/issues/257)。以两组不同的目录内容和 prompt 验证任务确实改变，并在 Sandbox 核对实际 cwd、字节和模式。失败测试覆盖安装前后、等待中与停止后的创建和输入竞态。以同一个候选 tarball 在 checkout 外测试内置、显式 ESM 文件和已安装包入口。五个主要 Harness 各验证一次有界真实模型协作及其产物和收尾，Notes 与 Messages 验证真实 Service 交接。结果记录绑定候选提交、包摘要和 Worker 版本。

## Personal 后台应用（历史决议，现已退役）

[#338](https://github.com/AnySwarm/anyswarm/issues/338) 和 [#340 的 owner 决定](https://github.com/AnySwarm/anyswarm/pull/340#issuecomment-7346879555) 曾在 [45775d7 版入口设计](https://github.com/AnySwarm/anyswarm/blob/45775d7312e62a791ab8a097c5e7715dc3c9d548/docs/designs/core-harness/06-project-harness.md) 基础上批准应用拥有的后台生命周期。按 #351，Personal 曾提供启动、查询和单笔审批的源码入口。应用拥有 Router、Worker、Reviewer、来源授权、持久化、工作队列、按任务发布和外部回复。原设计与验收要求见 [8aa851b 版 Personal 实现手册](https://github.com/AnySwarm/anyswarm/blob/8aa851b147978e0a4ff610a7623cfbedaed471e1/docs/architecture/27-personal.md)及[源码说明](https://github.com/AnySwarm/anyswarm/blob/8aa851b147978e0a4ff610a7623cfbedaed471e1/examples/super/README.md)。这些链接记录历史设计，不表示当前包仍提供该入口。

后续 owner 决议与 [#395](https://github.com/AnySwarm/anyswarm/issues/395) 退役 Personal，删除主仓中的应用源码、导出模板和专属实现文档。已导出项目保留其原有 SDK，不做自动迁移。新建 Harness 使用 `anyswarm eject example --dir ./my-harness`。本次清理不删除用户已有状态，也不终止运行中的旧进程。
