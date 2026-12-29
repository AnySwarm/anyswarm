# M2.1 · 作者接口与执行契约

[执行规格](../M2.1.md) · [程序草案](programs) · [逐项验收](acceptance.md)

**提议，尚未发布。** 本文规定从调用者能观测到的行为。类型节选用于约束实现，可以调整命名，不能让程序重新依赖诊断流，不能按架构特判。使用 [#415 源码](https://github.com/AnySwarm/anyswarm/tree/6468b065e54c80f31bc6d6a58240158038ffade2/examples/swarm-program/expressiveness)时请固定 6468b065e54c80f31bc6d6a58240158038ffade2。

## 1. 三个对象，两个可选能力

- Swarm 是一次运行中受信任的操作入口。普通 Program 在 setup 中建立成员关系后可以返回，无需常驻 Controller。
- Agent 是带身份与代次的执行者。一个成员可以跨多个 Turn 复用其工作区和会话。停止后重建的是新身份。
- Medium 是进行跨成员读写或接入外部服务的声明。应用也可以仅使用真实 Git，没有任何 SDK 工具。纯检查工具只给调用者返回结果，不自动发布到共享状态。
- 可选的 `onEvent` 负责连续决策。它使用 Host 的可靠控制状态。需要周期才声明时钟，需要业务变化才订阅。调试日志另走 Handle。
- 可选的进阶接口保留手动绑定、委托、唤醒、业务级幂等与对账。使用默认写法无需懂游标、代次、申请凭证和重试协议。

### 1.1 公共入口

建议在根导出 `startSwarm` 和最小声明构造器。保留 build、run、analysis 的独立导入边界。下面的类型省去现有 Json、Profile、Report 等定义。单成员是基本操作，批次只在同构场景提供便利。

```ts
type MemberSpec = {
  name: string
  profile: string
  use?: readonly Access[]
  workspace?: WorkspaceSpec
  prompt?: Json
}
type Turn = { readonly id: string, readonly initial: boolean }
type Member = Agent & { readonly name: string }
type InputOptions = { ifIdle?: boolean, key?: string, delivery?: DeliveryReceipt }
interface Assembly {
  spawn(spec: MemberSpec & { count: number }): Promise<readonly Member[]>
  spawn(spec: MemberSpec & { count?: never }): Promise<Member>
  input(a: Member, value: Json): Promise<Turn>
  input(a: Member, value: Json, opts: InputOptions & { ifIdle?: false }): Promise<Turn>
  input(a: Member, value: Json, opts: InputOptions): Promise<Turn | null>
}
interface Swarm extends Assembly {
  idle(a: Member): boolean
  stop(a: Member): Promise<void>
  finish(result: Json): Promise<void>
}
type ControlEvent =
  | { kind: 'open' | 'tick', at: number }
  | { kind: 'changed', source: string, at: number }
  | { kind: 'accepted' | 'refused' | 'unknown' | 'settled' | 'failed' | 'cancelled',
      turn: Turn, agent: Member, at: number }
type Policy = {
  name: string
  setup(s: Assembly): Promise<void>
  onEvent?(s: Swarm, event: ControlEvent): Promise<void>
  changes?: readonly MediumDescriptor[]
  tickMs?: number
  failures?: 'fail' | 'handle'
  until?: 'initial-turns'
  result?(): Json
}
declare function startSwarm(
  options: { profiles: Record<string, Profile>, timeout: Duration, maxConcurrent?: number,
             until?: 'initial-turns', limits?: Partial<SafetyEnvelope> },
  program: Policy | Policy['setup']
): Promise<Handle>
```

- 单成员与批次的重载须用判别式分开，例如单成员增加 `count?: never`，批次重载排在前面。正整数 count 将同一配置展开为稳定且不重名的 `name-0 … name-(n-1)`，有私有输入时用 B 的普通循环。保留 `null` 作为有效输入。省略 prompt 只准备，不偷偷给空字符串。一个空数组或 0 人的固定批次在 plan 阶段或 setup 收口时拒绝。
- `startSwarm` 为已有 Host.start 的作者入口。显式传入的 Profile 持有模型、Executor、环境和权限上限。Program 可缩小权限。工作区覆盖由部署者校验，不允许借路径跨出获准范围。结构化错误包含阶段、成员、工具与安全建议，不泄露原始凭据。区分“已拿到 Handle”和“setup 已开闸”。运行开始后即使准备失败也能拿到失败报告和未决资源。
- 普通调用者只需选 profile、设置时限及可选并发上限。给出一组版本化、有界、可查询的默认 limits，作为实现起点建议成员 64、并发 8、总回合 1,024、排队 128、订阅 64、重投 0、单轮上限 min(30min, timeout)。部署上限更小则从严，显式请求超过上限要报错，不静默扩权。plan 返回实际预算。#415 迁移原样传入各场景既有配置，不让新默认值改变可比性。不能让系统默认对所有 Agent 开满资源。
- `startSwarm` 的函数简写允许 options.until。完整 Policy 在自身声明 until，重复配置拒绝。可复用的是 Program 工厂。每次 Run 重新构建可变领域状态和闭包，不共享上一轮的 Map、观察者、timer 或账号引用。
- 保留现有外部句柄的状态查询、显式 input、interrupt、stopAgent、stop、result、lookup、reconcile 和 exportRecord。为普通操作补自动生成请求身份的便捷调用。复杂 SLA 和恢复依旧走显式参数。旧的低层 Program 当作同一 Host 的进阶接口，禁止保留另一个执行栈。此次不恢复更早的 Runtime。

### 1.2 媒介接入只声明一次

一个 descriptor 绑定稳定名字、拥有关系、实现与工具定义。选择整个声明、`only(...ops)` 或 `forRole(profile)` 都是从同一份操作表选取。权限缺失或请求无效应在准备期报出，调用时仍复核。descriptor 分别可承载 managed、attached 和外部 MCP 的白名单。在同一 Run 内相同声明只 mount 一次，重名不同路由、同名工具、未知角色、不支持的 schema 或隐含覆盖都拒绝。动态换人复用既有挂载，不能因为旧成员的停机删除外部服务。最后一次由用户明确管理的共享服务只断开客户端连接。

```ts
import { startSwarm, mcp } from '@anyswarm/core'

const judge = mcp(judgeURL, { check: 'read' })
const run = await startSwarm({
  profiles: { prover }, until: 'initial-turns', timeout: '1h', maxConcurrent: 8
}, async swarm => {
  await swarm.spawn({ name: 'prover', count: 32, profile: 'prover',
    use: [judge], prompt: problem })
})
const report = await run.result()
```

该例只有检查。若还希望其他人看到结论，额外传入自己的 Proof State，并明确由谁发布、谁可读、是否唤醒。小候选传内容，大候选传现有的不可变引用与摘要，另校验基础版本和检查器版本。平台不能根据一个活动工作区路径证明远端看到哪一版。

**MCP 范围**　沿用 AttachedMedium，先支持外部 Streamable HTTP 的 tools/list 和 tools/call，用维护中的客户端库协商版本。默认只允许明确选中的工具。分页、schema 失败、冲突、超时、取消、工具错误与非 JSON 内容要显式处理。工具级失败不能显示成检查通过。保留现有自定义 JSON 的 httpMedium 和给原生客户端提供工具的 MCP 服务端，两者不能充当外部 MCP 客户端。服务鉴权归部署者，密钥不进入模型可见配置和归档。直接配置原生客户端绕过平台时，报告不承诺逐调用审计或配额。无需实现全部 MCP 扩展或一个 Python SDK。

**Judge 验收**　使用本地、无付费推理的实际 Python MCP 服务和候选包。固定四名客户端、两个不同角色，校验发现列表、实际投影与未授权调用。服务收到四个不同的 v1 字节串后暂停，文件改写 v2 再放行。四份回执都指向 v1，第二角色不能越权。另开一次长作业写操作，模拟受理后丢回复。分有权威查询、首次回执未取得且无查询两种。前者按预存的提交身份查回，后者保留 UNKNOWN，两者均不得多发 POST。核对网络端实际的提交次数，排除握手、工具发现与状态查询。只取得远端生成的 task ID 时，不能承诺找回丢失第一次响应的任务。

## 2. Host 必须提供的语义

### 2.1 创建、输入和就绪

1. setup 仍是一次屏障。每个 spawn 分配成员、准备工作区、在身份可信后注册领域映射、挂载并授权、可选登记首次输入。输入可以在 setup 内排队，只有所有初始化成功后才开始业务执行。组内一项失败要补偿清理，禁止部分首发。运行中新增成员同样先准备再接受工作。成员名只用于展示与配置，所有状态按 Run、成员 ID、代次以及 turn ID 定位。
2. `input` 只等入队决定。不要在 setup 或串行事件处理器内等待整个回合。未加条件时成功返回稳定 Turn，明确拒绝抛带 code 的错误。容量不足且确定未入队才是 FULL。入队后仍可能在执行器处被拒绝。无法确认有无副作用时报告 UNKNOWN，不得转成 FULL。
3. `ifIdle` 在同一授权和入队决定中核对没有活动回合、排队工作或正在处理的投递。忙碌时返回 null，不消耗业务版本。只读 `idle` 不能替代这一步。可选 key 表示成员本轮协议的工作版本，作用域至少包含 Run、成员代次与绑定。相同 key 的在途请求和最后一个已确认版本不重复触发，语义不同的同键请求报 CONFLICT。拒绝前不推进已处理版本，未知版本隔离待查。后台业务版本回退需显式新版本。它不等于跨 Run 的持久幂等。
4. 初始批次在 setup 成功时固定成员与每人唯一初始 turn ID。设置 until 时要求每人恰一轮初始工作，拒绝与后续动态工作、业务唤醒、显式 finish 或其他终止条件混用。每个初始 Turn 成功结算，且相应的用户钩子全部成功，再计算 result 并结束。不可根据空队列或事件数量判断。空闲和用户验收成功是两个独立状态。非固定模式无自动完成，原有 finishOn、外部输入与人工停止仍可用。

### 2.2 控制事件和投递凭证

`onEvent` 是现有可选 Controller 的结构化写法。状态由 Host 保存，事件调用不依赖 Recorder.watch 的窗口、采样、关闭和导出。与 executor 的交互须区分下表中的节点。

| 状态 | 可信来源和时序 | 用户能做什么 |
| --- | --- | --- |
| queued | 入队成功得到 Turn | 保存待确认命令。不能据此移动邮箱游标 |
| dispatched | 当前核心尝试进入 Executor | 仅作诊断 |
| accepted | 对应 6468b065 的 activation.accepted。执行器正面接纳这一次 dispatch，Session 可能刚刚开始启动 | Legion 的业务时钟从这里推进。不能据此宣称输入已到原生客户端 |
| 客户端可见 | 由原生端口的可信证据或独立测试端实际收到的请求核对。不是另一个默认控制事件 | 验证具体内容已进入目标客户端。不能推断模型理解了内容 |
| refused | 权威地确定输入从未交付 | 回滚预留，允许策略选择重试 |
| unknown | 发出后无证据，或证据矛盾 | 停止自动推进，保留有关操作并对账。无对账能力就显式终止为不确定 |
| settled / failed / cancelled | 已确认的回合终态 | 串行交给策略处理，同一 Turn 不得出现多个终态 |

[main 的分发实现](https://github.com/AnySwarm/anyswarm/blob/f621ec6a/src/core/activations/index.ts#L409-L447) 先 record dispatched 再调 executor。[Session](https://github.com/AnySwarm/anyswarm/blob/f621ec6a/src/sessions/index.ts#L47-L72) 允许异步运行。6468b065 的 [activationStatus 和 waitForAny](https://github.com/AnySwarm/anyswarm/blob/6468b065e54c80f31bc6d6a58240158038ffade2/src/build/activations.ts) 已解决精确回合查询、丢窗口后对账。保留这条路径。新增可选受信任的收件回执端口，必须有能力声明、明确的确认层级和输入身份。要求强确认而执行器做不到时，plan 明确失败或按作者显式选择的弱语义运行，并在报告列出盲区。普通没有投递依赖的回合仍可按可信终态结束。禁止伪造 accepted。回合快速结束、回调早于 dispatch 返回、迟到的旧代回执均需有测试。

- 针对同一运行，先提交内部状态再交付策略回调。setup 成功后发 open。回调不重入，回调中申请的工作即使同步完成也要等当前回调退出后通知。承诺同一活跃 Host 内终态唯一，重复和陈旧事件在进入策略前丢弃或报告协议错误，不能承诺任意进程重启后用户副作用只执行一次。
- 有策略或固定批次默认 failures=fail。B 等无策略、未设置 until 的运行保留原有人工收尾，操作员须独立核对成员失败与关停清理事件。失败、取消、拒绝或未知均不可自然结算为成功。选择 handle 时由用户写出明确的预期失败分支，例如 Legion 恢复、Teams 同意退出后的失败。UNKNOWN 始终保留未决状态，不允许 handler 静默吞掉。操作员 stop 自身引起的取消不重启策略。处理器异常走现有关闭与补偿路径。
- `changes` 是显式订阅业务变化的意愿。托管事务只在提交后触发，外接媒介由适配器提供版本或显式变化通知。只通知有需要的策略，可以合并提示，处理时重查最新可见状态。无版本或唤醒能力的服务拒绝订阅。忙时的状态变化在空闲后仍须重查。通知本身不是队列内容。无变化的被动 Board 保持零通知。不能让所有读写增加一次广播。
- `tickMs` 只在声明时启用。按同一可注入的单调时钟发 tick，允许人工推进。时钟与 accepted 时间同源。相同时刻先处理已确认回执再计算到期动作。不能为每个 Agent 安装轮询。处理器不得阻塞停机与硬截止。控制队列有界，终态不能静默丢弃。超出可处理能力时背压或显式失败，不退回诊断日志推算。
- `delivery` 是由可信媒介准备的不可伪造的收件凭证，不是模型参数。包含接收者、代次、投递边界、批次范围与内容身份。读取不提交。SDK 按所声明的消费边界调用同一凭证的幂等确认。仅 accepted 不能消费邮箱。Teams 至少要求相应执行器已接纳且该回合成功 settled。实际客户可见性另有独立证据。若发送遭明确拒绝则解除预留，不移动游标。发出不明或确认提交失败则保留待核对，不能用新身份强行重发。busy 工具结果附带消息和 idle 输入走同一规则。实际证据包含来自外部测试端的独立核对。
- `s.stop(member)` 是严格简写。只有确认停止执行、完成约定清理且无剩余未决资源时 resolve。否则抛含可查询操作身份的错误，不能启动下一代。进阶 stop 保留原始 StopReceipt。关闭 Run 仍区分 outcome、execution、resources、artifacts、evidence 和 unresolved。业务结束不能掩盖清理失败。外部服务的任务是否取消取决于服务自己的凭证。

## 3. 把每份草案接回原有业务代码

这里的路径均相对于 [#415 的 expressiveness 目录](https://github.com/AnySwarm/anyswarm/tree/6468b065e54c80f31bc6d6a58240158038ffade2/examples/swarm-program/expressiveness)。保留原始 prompt、名称、原生客户端指令和 schema。只移动连接方式。已存在的领域类和接口按固定版本复用，新增字段的可信写入点与负控由实施者补齐，不能用测试手填值替代。

| 草案 | 注入来源、实际授权与生命周期 |
| --- | --- |
| B | `board.ts` 的 passiveBoard 与 `live/board.ts` 的 boardTools 合成单一 owned 描述。只向 tools-only peer 提供 read、write。可信作者、代次与 operationId 由宿主注入。对照驱动可在确认静默后 stop，verifyBoard 独立检查结果。不要在 Board 内加唤醒或排序屏障 |
| L | `reference/legion/{team,loop,board,repository}.ts`。TeamBoard 的 notice 驱动同一个 TeamLoop。挂载外接 message_board 的 post/read/wait 与可选 local_workspace 的 status/diff/commit/sync/publish。read/unread 的游标副作用需要明确处理。团队指令在 peer profile，first/ordinary/recovery/final 四种输入按原模板。保留人工推进与测试时钟 |
| G | `reference/compiler/program.ts`、repository 和 task。writable 的 peer 不暴露 SDK 应用工具。prepare 保留真实独立仓库和凭据准备。受信任部署确保旧写入权失效后再发下一代权限。不能跨代转存上一人的私有会话 |
| A | `reference/agensh/{program,autonomous,control,system}.ts`。外接 context 为 publish/read/snapshot/history/render/grep/unfold/retire。自主入口另有 private 主题的 messages，允许 send/directory/inbox/post。保留原 kickoff、注册、通知、截止和仓库导出策略。受控 register 在放行前登记 Board 身份。自主 onMember 在首次实际派发前将 member 与账号、Board 读者、公告基线、位置和策略时钟绑定 |
| S | `reference/scalemas/{program,store,history,evidence}.ts`。对称 peer 使用 knowledge 的 publish_message/search_datastore/visit_messages 与 resources 的 inspect_resource。四者都消耗同一份额度，都有写语义。受控驱动关闭 autoSteps，用原始显式步骤。业务校验拒绝计费，事务回滚不留下内存幽灵 |
| R | `reference/research/{program,live,workspace}.ts`。受控版本保留可选外接 retrieval.retrieve、初始全员输入和 autoFinish=false 时的人工续轮。live 只有 Lead 首发。保留已授权子身份和撤权校验，源码与模型都不能伪造调用者 |
| T | `reference/teams/{program,live,profiles,workspace}.ts`。受控入口全员首发，actual live 只有 Lead 首发。保留按角色的 workspace、原有 checkpoint 与私信、真实会话的 idle/error 通知和可执行最终产物。autoDelivery=false 仅禁空闲自动输入，不改变协议本身的权限 |

### 3.1 角色裁剪

`forRole` 是一次选择既有能力的声明，不能根据模型自报身份授予权限。控制测试中 AgentPort 能力与实际模型工具并不总是相同。应把两者分别快照并验证。不可把受控驱动专用操作意外暴露给实际模型。

| 路径 | 角色 | 可见操作 |
| --- | --- | --- |
| R live | lead | plan, memory, rotate, assign, findings, submit, finish |
| R live | researcher / citation | 前者 task, source, publish。后者 source, citation_task, audit |
| R controlled | lead | 模型为 plan, memory, rotate, assign, findings。测试端原有 grant 是 researchOperations 除 audit，额外操作不投影到模型 |
| R controlled | researcher / citation | 前者 task, source, publish。后者 source, audit。可选 retrieve 保留原驱动访问并校验文档范围 |
| T 两种 | 全部 | list, send, checkpoint |
| T 两种 | lead | 另有 create, assign。受控版加 shutdown_request，live 加 deliver |
| T 两种 | member | 另有 claim, complete。受控版加 shutdown_response，live 加 brief |

### 3.2 草案依赖的新增工作

[Agensh 完整接线](agensh/README.md) 采用面向测试的 SDK 子集。原型的收件对象是进程内回调，成员键可由受信应用拼接。正式版要由 Host 签发不透明的投递句柄，并在交付边界复核当前授权。业务的名字、时钟和是否要提醒仍归应用所有。

**原生执行边界。** 由 Session 在构造 NativeInput 时同时创建只读调用上下文，包含运行、成员、代次、回合、工作区租约和取消信号。路由凭据、回复通知、待送文件全部从这个身份引用取得。可信适配器只接收所需字段，业务参数不能覆盖。只有最后的启动层可以装帧。失败时仍可按原始回合撤销凭据。外部写入状态和回合结果分别上报。测试必须穿过实际安装的组合，不允许测试另拼一条绕过中间层的路径。


1. **L**　当前 TeamLoop 在 tick 时就清空 notices 并修改计时，deferred 只能部分恢复。把命令变成预留，保存对应的通知集合、上轮时刻、轮号、预算和 final 状态。明确拒绝时精确撤销这笔预留，同时保留后来到达的通知。用真实 accepted 时刻记成功时钟。发送后未知不能调用 deferred。补一组入队和接收相差 25 秒的案例。业务层只能拿到已关联到当前 Turn 的凭证。
2. **A**　复用 6468b065 的组历史相对路径、收件者隔离、授权与截止见证。refused 表示排队后执行器明确拒绝，沿用失败回调。入队前的 FULL 在参考模式直接抛出。单独设置应用选项 retryFull 才允许保留待发项到下一次时钟重试。此选项是区分策略和系统的负向对照，不计作参考模式。将 EventInbox 的取出、发送和确认拆开。peek 负责原 groupBatch 内容、最多 32 项内联与在实际容器可访问的历史引用。确认后才更新 sentInPrompt。确认旧写者停止后，replace 只调用一次领域 rotate，后者负责准入和撤权。若先调用 retire，现有 rotate 会见到退役标记并跳过新一代。单独的 closed 留给截止清理。受控协作必须在 setup 放行前完成 Board actor 注册。无继任者就关席。部署在业务截止时独立冻结不可变 SHA，freeze(end) 读取该结果，不能等到迟到的 tick 再采集实时 HEAD。撤权、归档与硬清场预算分离。不得让外部硬超时抢掉业务冻结。失败时登记待回收账号。
3. **S**　保留 6468b065 已有的分条存储、managedState 和事务回滚后同身份重试。提交、引用权重、计数和回执必须在一致的边界。不能让 JS 权威状态先变而事务后失败。缓存不得代替持久化事实。引文更新一半时注入异常，重试不产生重复。测试 59 条、336 次和不同规模的引文，验收表有具体输入。
4. **R**　保留 6468b065 已有的 managedState、draftVersion 和缺失来源校验。requiredSources 同源传给 Lead 和 Workspace，最终检查 missingSources。读失败没有 append 时在确切回合结算后检查业务记录 w.calls，零发现也要通知 Lead。每次有效新稿提交成功后，可信 Medium 原子递增 draftVersion、清空旧审定与最终稿。对同一逻辑请求重放不递增。审定绑定稿号，Lead 在原有 finish 校验成功时将 finalTurn 绑定到可信调用上下文的 turn.id。拒绝与回滚不留该字段。只在同稿同回合 settled 后交付。保留源文和无证据时的 UNVERIFIED 规则。controlled 的 autoFinish 不可冒充 live 的审核结束。
5. **T**　复用 6468b065 的 reserve、admitted、refused、resolveDelivery。预览后在 s.input 的原子准入步骤重新检查接收者、游标和前缀。相同版本忙碌或重复不得遗留预留。仅当明确 FULL 时释放预留并立即用新命令身份再试一次，重复拒绝则显式失败。受理后只在匹配的成功终态提交该前缀，停止、失败或不确定时保持 pending，禁止跨重启自动消费。以 peek(name) 返回 messages、through、receipt。只读空批次可省 receipt。收件、退役、重开需校验成员代次及起止游标。受控和 live 共享收件协议。checkpoint 也不能在工具结果进入客户端前消费。只有实际完成 deliver 的可信 Lead 回合写 deliveryTurn。shutdownSettlements 必须关联作出同意的特定回合，保留之后 settled 或 failed 都能确认停机的受控行为。脚本不能凭借同名成员代填。三名成员、三项任务及其依赖的 live 输入须验证数量、唯一性与角色不冲突。只在工作所有权允许时展示 private brief。

## 4. 诊断和兼容

- 一个 Run 报告继续分别显示执行状态、工作区与产物、证据覆盖、未决操作。按成员与操作可查真实发送尝试、声明的确认层级、远端受理与最终结果。保留原始业务文本的做法必须显式选择。未配置服务端 verdict 映射时不生成“通过数”。不把通知数量当成工具调用量。
- 在声明需要可追溯写入时，发出前记录操作身份及必要证据。已有持久化能力按原边界使用。只在内存运行时披露进程退出后的缺口。观测窗口可以滚动，必要的成员终态和待处理操作不依赖它。M2.1 不要求强制完整历史落盘。
- 保留现有明确允许的低层 API 场景，包括高阶 AgentPort 委托、权限变化、按 topic 唤醒与显式确认、外部操作者的输入和打断。若公开名称破坏性变更，提交迁移对照和类型反例，清理整个调用链，不能另起兼容执行栈。Host.plan 必须拒绝超出当前 durable recovery 能力的程序。覆盖有 Controller、外部写入、动态委托和不可恢复原生会话。
- 实现者需逐一登记每个 authored hook 的来源。不得让 `prepare`、`register`、`replace`、`inbox` 或助手包偷偷执行队列管理、操作系统回收、日志重建和最终评分。留在应用层的状态必须能说明改变它会改变哪条业务规则。
