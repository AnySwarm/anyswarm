# 从头搭一套 Agensh 要维护多少代码

[返回 M2.1](../../M2.1.md) · [基线 #415](https://github.com/AnySwarm/anyswarm/pull/415) · [本轮审查](https://github.com/AnySwarm/anyswarm/pull/415#issuecomment-8151151828) · [目标 Program](../programs/agensh.ts) · [完整接线](compose/system.ts) · [部署入口](launch.ts)

**设计实验，未发布。** 在同一份 6468b065 源码上，补完相同的收件和启动失败检查后，换用这份 SDK 原型，Agensh 应用减少 111 行，占 3.2%。计算所有纳入对照的依赖和 SDK 原型，代码增加 29 行。最重要的结果是明确了哪些错误可以由共同接口阻止。只凭 Program 长度判断开发负担会给出错误结论。

## 1. 从作者到运行者

我想让四个自主成员重写 Pandoc。每人有独立上下文、工作区、账号和 Git 操作权限。允许认领同一任务，各人自主决定读写 Board、私信、验证与提交。默认分支上已合入的结果计入最终交付。退出后可否补人取决于共同截止时间。

作为运行者，我需要准备已安装候选包的任务镜像、对应归档摘要、任务和角色模板、一个新的输出目录、获准的模型路由。作为作者，我还要定义成员能做什么、工具接到哪里、什么时候发下一条消息、谁有权换代，以及运行结束后保留什么。已经拿到一套完整实现的人只需要改配置。第一次搭建同类系统的人要为整条链负责。这两类工作量单列。

下面的 [launch.ts](launch.ts) 在三个目录完全相同，包含参数类型、五份模板读取、任务替换、时钟、启动和最终错误检查。其导出函数 `configure` 只读配置，`run` 才会启动部署。调用者提供 10 个字段，包括两个模板目录。使用真实模型仍需独立授权。示意调用只生成配置，不启动推理。

```ts
const options = await configure({
  directory, image, archiveSha256, model, effort,
  traffic: 'controlled', upstream, headers,
  templateDirectory, promptDirectory,
})
```

固定参考钟和 matched 模型钟不能混用。受控默认 3,600 秒、起步间隔 30 秒、最后 900 秒停止新准入。该版 [windows.A](https://github.com/AnySwarm/anyswarm/blob/6468b065/benchmarks/fidelity/live/types.ts) 与 [agenshTiming](compose/live.ts) 对 matched 模型强制 4 席、1 倍速、1,800 秒，后者新准入截止为第 900 秒。原部署 README 写成一小时，需同步修正。本文的短时故障测试单独设受控时钟，不冒充任一正式运行。

## 2. 三套可以展开的源码

[materialize.mjs](materialize.mjs) 从[固定源码](https://github.com/AnySwarm/anyswarm/tree/6468b065e54c80f31bc6d6a58240158038ffade2) 复制独立工作目录，核验 [28 个关键文件的 Git 对象](inputs.json)，再放入下表中的完整文件。原始 checkout 不会被修改。三套都编译到本地对应的 dist，使用同一真实 Host 和 Session。保留上游文件布局，便于直接 diff，无需手填回调、服务实现或伪造 SDK 包。只有测试会替换外部 I/O。

| 目录 | 编写路径 | 目的 |
| --- | --- | --- |
| before | 原始 [协作入口](https://github.com/AnySwarm/anyswarm/blob/6468b065/examples/swarm-program/expressiveness/reference/agensh/program.ts)、[自主控制器](https://github.com/AnySwarm/anyswarm/blob/6468b065/examples/swarm-program/expressiveness/reference/agensh/autonomous.ts)、[系统](https://github.com/AnySwarm/anyswarm/blob/6468b065/examples/swarm-program/expressiveness/reference/agensh/system.ts)、[部署](https://github.com/AnySwarm/anyswarm/tree/6468b065/benchmarks/fidelity/candidate/agensh)，外加统一入口 | 如实测量今天的实现，重现组合错误 |
| direct | 继续使用原 SDK，[手写 Controller](direct.ts) 持有回合与批次的对应关系。保留原工具声明和绑定，应用下述相同的投递修复 | 隔离修复成本，避免把修 bug 的收益算给新 API |
| after | [作者策略](../programs/agensh.ts)、[协作入口](program.ts)、[自主入口](autonomous.ts)、[角色与工具](tools.ts)、[SDK 原型](sdk.ts)，配同样的投递修复 | 检查新写法能否覆盖同一组行为。SDK 原型作为独立成本计一次 |

三个目录中未改的实现也会展开。[Agent 原生命令和提示模板、账号、Git、时钟、消息监听](https://github.com/AnySwarm/anyswarm/tree/6468b065/examples/swarm-program/expressiveness/reference/agensh) 以及 [Gitea、Mattermost、容器、网关和清理](https://github.com/AnySwarm/anyswarm/tree/6468b065/benchmarks/fidelity/candidate/agensh) 均保留。修订后的两组共用 [Board](compose/board.ts)、[Inbox](compose/delivery.ts)、[通知](compose/notices.ts)、[系统组合](compose/system.ts) 和 [会话部署](compose/live.ts)。direct 在组合文件内还原原有角色声明和投影。所有改动都落在展开的源码中，可逐行检查。用于构建对照的脚本不会在运行时加载。

## 3. 用户到底写了什么

### 3.1 Program

旧代码为每个新身份依次调用 spawn、bind 和 activate，维护挂载句柄、请求身份、版本、活跃回合和等待时钟。下面两段展示同一段接入动作，完整生命周期见上表。权限来源见 [tools.ts](tools.ts)。

```ts
// direct，节选
const member = await control.spawn(
  { name: identity.account, profile: identity.profile },
  { requestId: 'spawn-' + identity.slot + '-' + identity.generation },
)
options.onMember(member, identity)
await control.bind(member, context, grant, {
  requestId: 'bind-' + identity.slot + '-' + identity.generation, ifVersion: 0,
})
// 还要逐一绑定额外的 Medium，在到期时激活
```

```ts
// after，节选
const member = await s.spawn({ name: account, profile, use: [o.context, ...(o.media ?? [])] })
o.onMember(member, identity)
// 首轮按每席 due 触发，以后才从邮箱取下一批
seat.turn = item
  ? await s.input(member, item.value, { delivery: item.receipt })
  : await s.input(member, id.kickoff)
```

受控协作只有 Board 和初始输入，setup 尚未放行时完成成员注册，外部调用者停止。自主模式另有消息、定时提醒、停写和换代。成功停止旧成员后调用一次领域 rotate。它会按请求和时刻判断准入，处理旧凭证和新账号。旧稿先 retire 再 rotate 会让已有实现直接返回退役账号，故已撤销该顺序。新身份必须同席、代次递增、不同账号且在窗口内获准。实际连入晚于准入截止可以接受，超过业务结束时间则关闭该身份。无接替者就关席。部署的到期回调独立封住路由并缓存一次捕获结果，控制器读取同一个结果，确认所有写者停止并撤销身份才交付。当前实现可在停写前下载该 SHA 的归档，生产验收仍需分清捕获、下载、交付时刻。

### 3.2 Agent 与 Medium

1. Agent 继续使用实际 Codex Worker，负责线程恢复、模型协议、工具往返及回复发出事件。每个成员得到自己的工作区、Git 和 Mattermost 账号。SDK 不能从 Board 内容推断哪些操作应授权。
2. [角色声明](tools.ts) 生成 12 个原生工具和两组绑定。保留两个写别名、不同参数名、额外可授权但不投影的 read。board_read 指向 render。平台仍要写服务端 manifest、校验和业务实现。新增操作时不能从工具名推断它是读、写或可重试。角色只能在部署许可范围内选择。
3. 群消息按批送到下一轮，私信和摘要还可随本轮工具结果返回。Board 的限长、TTL、折叠、个人读游标以及谁可以重认领是应用语义。超过 32 条群消息时只内联尾部，完整历史进入收件人的工作区。这个阈值属于 Agensh。
4. 新旧两种修订版都先冻结待送前缀。后到的消息独立留存。明确入口 FULL 或明确执行器拒绝释放预留，发送不确定则保留待核对。受理且该回合成功结束后才推进这次预留。通知另按真实回复发出事件与有效租约确认。分属几个 SQLite 文件的更新目前没有原子提交，重启对账仍是实现门槛。

### 3.3 部署和回收

镜像校验、仓库种子、Issue、分支保护、私网、服务、成员账号、模型票据、资源限制和强制回收核验都在。部署没有因为 spawn 变短而消失。每项资源必须标明拥有者。已有服务只断开受控连接。运行创建的服务需要停止并核对清理结果。仅凭 Host 停止不能推出远端账号已经撤销。

```mermaid
sequenceDiagram
  participant P as Program
  participant I as Inbox
  participant H as Host 和 Session
  participant E as 执行环境
  participant W as Worker
  P->>I: 预留当前前缀
  I-->>P: 输入和收件凭证
  P->>H: 发送给指定成员
  H->>E: 原始成员和回合身份
  E->>E: 先识别路由和通知，再封装历史
  E->>W: 启动并交付批次
  alt 已接纳且成功结束
    W-->>H: 回合完成
    H->>I: 确认对应前缀
  else 确定拒绝
    H->>I: 解除预留
  else 已发出但结果不明
    H->>I: 保留未决
  end
```

## 4. 同口径代码量

[统计器](count.mjs) 对所有 TS 使用 Prettier 3.6.2、110 列和单引号，再过滤空行、整行注释。表中数字是格式统一后的近似有效行数。类型、导入、模板、括号和真实接线都算。共享的 JS、Python 和 Dockerfile 保持原排版。输出同时给出原始物理行和去空白字符量，逐文件明细可在 counts.json 查看。

| 责任 | #415 原版 | 原 SDK 加修复 | 新 SDK 原型 | 解释 |
| --- | ---: | ---: | ---: | --- |
| 两条 Program，含类型和入口 | 277 | 303 | 224 | 免手写挂载、绑定、请求 ID、通用等待和收据索引 |
| 业务时钟与提醒 | 126 | 126 | 126 | 准入、提醒和预算规则不变 |
| Agent、环境注入、工具和提示 | 433 | 433 | 406 | 工具投影和授权选项同源，原生命令不变 |
| Medium、通知、收件、历史与消息 | 952 | 990 | 990 | 两组修订都要预留、核对、释放和处理未知 |
| 外部账号与 Git | 320 | 320 | 320 | 账号轮换、权限回收和仓库规则不变 |
| 系统组合 | 301 | 316 | 311 | 身份表、监听和收尾仍需写 |
| 部署、回收、报告 | 988 | 991 | 991 | 增加未决状态检查，仍要配容器和网络 |
| 同一启动入口 | 37 | 37 | 37 | 本次补写，三组完全相同 |
| **应用合计** | **3,434** | **3,516** | **3,405** | 原始物理行分别为 3,402 / 3,503 / 3,408 |
| 共享路由、网络、类型与通用函数 | 573 | 573 | 573 | 模块整份计入 |
| 共享 turns | 65 | 65 | 0 | 新路径不依赖，R、T 仍使用它 |
| 镜像构建和任务目录 | 326 | 326 | 326 | 整份计入，包含其他任务的构建逻辑 |
| 本次 SDK 实现 | 0 | 0 | 205 | 原有 Core 共用，未重复计算 |
| **本例涉及代码合计** | **4,398** | **4,480** | **4,509** | 此口径按依赖路径。不能推算仓库净删行数 |

- 对当前代码，应用少 29 行（0.84%），物理行反而多 6 行。按已测保障对比 direct，应用少 111 行（3.16%）。移出应用的 111 行可拆成 Program 79、Agent 27、组合 5。两种修订的 Medium 与部署一样长。两个对照都能修复同一故障，不能把修复效果算成 SDK 独有收益。
- 新原型用了 205 行实现通用动作，还替换了该例对 65 行共享 turns 的依赖。就这一个案例而言，205 − 111 − 65 = 29。只要 R、T 还在使用 turns，仓库里仍需保留这 65 行。计入它时，相对 direct 的维护范围增加 94 行。原型未实现生产级对账，不能用该数字预估最终 SDK 成本。
- 应用范围是原 12 个 Agensh 作者模块（含受控入口和 GitWorkspace），三个部署模块，新增统一入口和改造引入的文件。system.ts 按方法切分。attached 计入 Medium，environment 和 tools 计入 Agent，剩余部分归组合。live.ts 整体归部署。已有项目复用这些模块时，无需手抄 3,405 行。单改任务的人三组都面对同一份 37 行入口和相同配置。
- 不计未改的 SDK 本体、外部服务源码、上游模板内容、模型、任务数据、无运行时引用的类型依赖树、通用评测分发器、打分器和测试。统一入口替代评测分发器选择 A 的分支。模板读取和替换、实验所用的路由、回收证据和构建脚本均保留。此范围衡量代码维护面积，不能推出开发工时或用户偏好。

## 5. 复跑方法和实测

使用 Linux、Node 24.24.0、TypeScript 7.0.2、@types/node 26.6.5。将 #415 的可信源码和 #416 分开放置。若当前是 #416 checkout，可以用下列命令取得固定源码副本。脚本只在新目录装构建工具。已有依赖时可传 `M21_TOOLS`，其值为包含 node_modules 的绝对目录。

```bash
set -euo pipefail
spec="$PWD/docs/designs/swarm-program/m2.1"
work=$(mktemp -d)
pin=6468b065e54c80f31bc6d6a58240158038ffade2
git fetch origin pull/415/head
mkdir "$work/ref"
git archive "$pin" | tar -x -C "$work/ref"
bash "$spec/agensh/verify.sh" "$work/ref" "$work/comparison"
M21_REFERENCE_ROOT="$work/ref" node --test "$spec"/tests/*.test.mjs
```

看完整源码时，将三个工作目录中的 `examples/swarm-program/expressiveness/reference/agensh` 和 `benchmarks/fidelity/candidate/agensh` 分别对照。清单中没有列出的作者 TS 文件会触发统计错误。不要直接在 docs 内对单个 TS 文件运行 tsc，类型导入在展开后的相对路径解析。

| 检查 | 本次结果 | 边界 |
| --- | --- | --- |
| [严格编译](slice.json)和定向测试 | 三组均编译成功，各 30/30 | 包括 4 席共同截止、提前换代、GAP、停止失败、同任务认领、收件、工具和事务。两组改造将四处旧版无操作 dispatch 测试夹具换成空邮箱，保留原断言。排除依赖完整评测栈的 agensh-witness.test.ts |
| [跨组比较](compare.mjs) | 11/11 | 包含刻意要求 before 复现故障的负控。核对 12 个工具定义、两组权限、任务配置、两个时钟、旧租约、32/33 条群消息和启动故障 |
| [七个策略草案](../tests) | 固定源码 35/35，单独运行 26 通过、9 跳过 | 只覆盖设计调用和选定业务类 |
| [合并前审查脚本](../review/check.mjs) | 6468b065 上 1 个对照通过、7 个新增断言失败 | 独立于上述比较，涵盖 L11、A04、A05 和自定义 Executor。只在原始基线上复现。修复后应将断言接入实际新组合层 |

在 [compare.mjs](compare.mjs) 中运行原 runAgenshLive、真实 Host、sessionProfile、AgenshSystem 和 SQLite。使用本地进程读真正的输入行和历史文件。替身提供外部账号、消息来源、模型路由、归档、租约环境和模型客户端。测试不访问网络。对照只设一个活跃收件席，1.5 秒窗口，禁用外部发布提醒。不同于四席策略测试，此处专门核对层间交付。

| 输入 | before | direct 和 after |
| --- | --- | --- |
| 32 条，期间又到一条 | 三次启动成功，但发送端先于客户端处理记 sent | 首轮、群消息、下一条分开送达，冻结前缀完成才记 sent |
| 33 条，期间又到一条 | 第二条输入未到达底层。签发两张票，仅一次逐回合撤销，33 条被记 sent，运行失败 | 三轮票据分别撤销。第二轮内联 2–33，进程读回 1–33，文件权限 0600。第三轮只含新消息。通知回执正常 |
| 第二轮启动失败 | 原始 33 条已在更早的封装处失败 | 未将这批记为已送达，33 条均为 unknown，单独记录未决错误并核对资源释放 |

本地源码选择覆盖了本页所需依赖。未对新方案运行完整已安装包、真实 Docker、OpenSandbox、Gitea、Mattermost、Codex、付费模型或完整 74 项验收。测试中的原版失败是命中负控。它不会使 #415 或原型自动通过验收。票据逐回合撤销缺失不等于证明服务关闭后仍可使用。

## 6. 交付给执行 Agent

下列条目是主规格对应阶段的 Agensh 检查项，顺序以主规格为准。先验证跨应用的责任划分，再决定能否公布接口。

- **P0 保住反例。** 先按[复核意见](https://github.com/AnySwarm/anyswarm/pull/415#issuecomment-8151151828)修复源分支。保留本实验 6468b065 负控。重新固定通过验收的上游 SHA、包指纹和实测接口，重建同保障对照。不能把尚有已知缺陷的输出设成目标。不得把修订组的本地测试当成已合并修复。
- **P1–P2 收掉控制接线。** [sdk.ts](sdk.ts) 只是把这个例子接到底层 API 的实验实现。仍使用 watch、GAP 快照、进程内编号和单一输入源。生产版由 Host 发出权威事件，串行执行策略，覆盖外部输入、停机、已确认身份、重复调用与迟到回执。业务代码可保留退役和时钟，无需持有通用 active 表、原始游标或自行推导哪次发送已接纳。不能按应用名写分支。
- **P2–P4 统一工具和调用上下文。** 用一种来源生成权限与原生工具，校验绑定与实际 manifest 的交集。服务仍要验证访问者与写入规则。再加一个只读操作时，作者只改业务实现和对应可见性声明，已有角色不能自动得到权限。保持 board_read 和底层 read 的差别。成员与回合身份通过受信字段传递，与 stdin 具体编码分开，最后一道边界才封装文件。更换传输不修改路由和通知。
- **P3 让发送可核对。** 把收件凭证绑定到运行、成员、代次、批次、回合和内容。生产实现不能接受可拼接的身份字符串或任意伪造的确认回调。单次确认成功要可重复查询。注入取批次后崩溃、客户端写入后中断、推进 Board 后确认失败、重开数据库、旧回执晚到。每批可恢复为已确认、未发或待核对之一，保留未决原始关联，不能静默消费或自动重发。另测私信已在工具回复中租出时被下一轮选入批次。原型尚未消除这两条通道之间的所有竞态。无持久性能力时明确限制。保持 Teams 的前缀规则与 Agensh 的两条投递路径独立。
- **P1 和 P4 管好运行资源。** 在两种无关 Program 上共用配额、工作区、临时票据、启动失败回收与未决清单。测试初始化第 k 项失败、外部服务失联、归档慢和关闭超时。业务侧只声明资源归属和特定清理动作。工作区可由用户提供，SDK 不得擅删。保留原有 MCP Judge 计划，作为外部服务路径验收，不引入第二个 Host。
- **P5 从用户操作验收。** 固定同一任务，让未参与实现者完成加一个只读 Board 工具、替换一位 Agent 的执行器、接已有服务并中途停止一个成员、定位一批未决消息。登记哪些文件、重复声明、底层概念和测试必须改。换后端时若相关客户端不支持回复事件，必须显式拒绝或声明可观察能力下降。不得悄悄退化为投递成功。最终把同样的三组清单用于七个程序，公开每个未实现的边界。

**退出原则。** 对不同 Program 重复出现的错误，只有当普通写法由 SDK 统一预防、用户能从报告定位失败、第二个应用能沿用同一实现时，才记为系统消化。把代码放入独占的工具包、移动到示例目录或在文档中省略配置，一律计入应用。新原型已减少部分接线，尚未满足这条生产验收。
