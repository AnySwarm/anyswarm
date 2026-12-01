# DSH SuperAgent 功能复刻清单

这份文档列出 DSH SuperAgent 的功能对照和完整复刻目标，供后续 Agent 实现与验收。参考版本是 DeepSeek 公开原型 `8c32a9dc5d72c033816c6a8110b37f40cf94fba4`。除第 0 节的 AnySwarm 接入约束外，功能依据是该版本的源码、配套文档和团队 Prompt；应分别识别程序校验、模型遵循的规程与底层 DSH 提供的能力。DeepSeek 的设计文章作为产品背景，超出公开原型的方向见末节。每个复选框是待验收能力，编号可用于汇报进度；未勾选不表示原型缺少该能力，也不表示 AnySwarm 已实现。[公开原型] · [设计文章原文](https://x.com/DeepSeekHarness/status/2116857257245987236)

**与当前 demo 的关系：**本清单描述完整目标，不是当前示例的功能说明。`#310` 的首版验收仍是本地 CLI、定时事件和多会话闭环；下面的双平台接入、完整工单模型及 Web 面板需要另行记录实现与验收进度，不能仅凭本清单视为首版已经支持或必须一次交付。当前示例及其限制见 [本地示例说明] · [首版实施票]。

**目标产品**是服务一个 GitHub 仓库的常驻开发 Agent。它同时接入 **GitHub 和飞书**，让人在原有的 Issue、PR 或飞书话题里提出需求和继续讨论。Router 做准入后的判断和分派，Worker 在各自的会话和目录里做实际工作，系统在相关原会话交付产物或提出需要人回答的问题。飞书在参考原型中是按部署启用的来源，本次复刻必须同时提供两种接入。功能可独立配置开关。[公开原型] · [领域模型]

## 0. AnySwarm 接入约束

以下是本项目已经确认的 SDK 用法，不是 DSH 专属能力，也不要求照搬其 Cordis 插件或内部类结构。Source、Ticket、Mandate、Assignment 等是应用的业务对象，由 Harness 及其 Services 管理；它们不各自对应一个 Runtime。

- [ ] **AS-01** 一次运行中的 SuperAgent Harness 持有一个 Runtime，在其中管理 Router 和多个 Worker Agent；按 Profile 区分角色、模型、工具和权限。创建新 Ticket、Assignment 或收到新消息都不应自动创建新 Runtime。各 Agent 仍有独立 Session 与默认私有工作目录。
- [ ] **AS-02** 回收或替换单个 Worker 使用 `runtime.stop(agentId)`，整个 Harness 退出时才统一 `runtime.close()`。分别保存 Runtime 与 Agent 实例身份；同一 Runtime 内不同 Agent 的创建使用各自稳定的 spawn 请求 ID，同一次创建的重试复用原 ID。
- [ ] **AS-03** Harness 的业务执行并发与 Runtime 的 `maxAgents` 分别配置。Router、保留的 idle Worker、尚未确认清理完成的 Agent 都占 Runtime 容量；等待时释放业务执行位置不等于释放 Runtime Slot。原型的“普通 Worker 位置 + 人工跟进位置”不能直接照抄为 `maxAgents`。
- [ ] **AS-04** 验收分别记录业务事件恢复、原 Agent/Session 恢复及从产物重建新 Agent。恢复工单记录或用历史产物重新启动，不能算作恢复原模型会话；具体能力与限制以所用 SDK 的公共恢复接口为准。

依据见 [AnySwarm Runtime 设计] · [AnySwarm 术语] · [AnySwarm Subagents 示例] · [AnySwarm 恢复说明]。本清单所审的 AnySwarm 示例版本 `22bd1bf` 仍在每次 `execution.open()` 中创建 `maxAgents: 1` 的 Runtime；AS-01/02 是需要修正的接入方式，不是现有代码已经满足的事实。[当前 Pi 适配]

## 1. 基本对象与一条完整工作流

例如，成员在飞书群的话题中 @ 机器人，请它修正某个仓库的安装说明。飞书 Source 将该消息记录为 Trigger，并绑定飞书 Thread 和可回复位置。经过确定性准入，Router 接单并创建带 Mandate 的 Ticket。Worker 在自己的目录完成修改和核实，提交 GitHub PR，系统将 PR 与原 Ticket 关联并订阅该 PR。人可以继续在飞书话题回复，也可以直接在关联的 GitHub PR 留审阅意见。Worker 收到后续反馈，按同一个 Ticket 的授权继续工作。结果和需要人处理的问题回到相应会话，管理面板可以追溯事件、决定、工单与交付。[领域模型] · [执行与恢复] · [GitHub 助手能力] · [飞书助手能力]

| 对象 | 需要保留的语义 |
| --- | --- |
| Source | 平台的接入实例，管理监听范围、机器人身份和读进度。 |
| Trigger | 不可变的原始事件记录，包含来源、行为者、时间、原平台标识及来源事实。 |
| Thread | 来源定义的讨论单元，如一个 Issue、一个 PR 或一个飞书话题。一个 Thread 可关联多个独立工单。 |
| Channel | 能回复到外部会话中的话题、评论或审阅线程的地址，带平台和定位信息。 |
| Gate / Eval / Assessment / Decision | Gate 按事实与策略做准入。Eval 对主 Thread 的一批候选形成决定；推断路径的模型研判称为 Assessment。Decision 记录接单、停止、忽略或未能完成评估及理由。 |
| Mandate | 工单的工作授权，记录工作范围、请求来源和强度、策略版本、适用规则及有效性。接单后范围与依据固定；扩大范围需要新 Ticket，有效性单独记录。 |
| Ticket | 持久的工作单元，持有授权、订阅、输入、派工及工作结果，可跨多个执行实例继续。 |
| Assignment | Ticket 与一次执行实例的绑定；同一 Ticket 可先后有多个 Assignment，分别记录派工、运行、结束、失败或替代。 |
| Worker Session | Ticket 对应的持久工作会话；同一 Ticket 的后续 Assignment 可复用其会话和工作目录，会话状态不直接决定 Ticket 状态。 |
| Subscription / Correlation | 订阅让新事件送到工单。相关性提供上下文；跨 Thread 引用自身只提供查找线索。 |
| Report / Attention / Outbox | Worker 的结构化报告、等待人工处理的问题、持久保存的待发及已发消息。 |

- [ ] **FLOW-01** 同时维护原平台对象身份、事件身份、会话身份、工单身份和执行实例身份。任一对象可回到其来源记录。
- [ ] **FLOW-02** 一条 Trigger 可以属于多个 Thread，并扇出给多个订阅工单。去重按稳定事件身份执行；同一次接受只能产生一个 Ticket。允许同一 Thread 中出现多项真正独立的工作。
- [ ] **FLOW-03** 接单、持续执行、完成、等待人工、停止及消息交付分别展示。Worker 的一轮结束、出现一个草稿 PR、成功发出一条消息各自只更新其对应状态。
- [ ] **FLOW-04** 机器人只在收到符合授权的明确请求或满足团队规则时开展工作。默认减少群聊噪声；回复集中在接单确认、回答明确的人类提问、有效交付、下一步需要人处理、或确实无法完成的情况。

依据见 [领域模型] · [设计原则]。

## 2. 部署、身份与启动

- [ ] **SET-01** 绑定明确的 `owner/repo` 作为工作范围。配置专用 GitHub 用户账号、独立的 GitHub CLI 登录、仓库访问和评论/分支/PR 权限。检查实际账号和推送许可，并明确 Git 提交身份。GitHub App 可作为输入机器人，接收个人通知的 Agent 需要用户账号。
- [ ] **SET-02** 配置飞书或 Lark 的自建应用、已发布的机器人、消息和成员读取权限、监听范围。使用独立的机器人身份运行，有用户身份权限的 CLI 配置不能用作机器人接入。操作者可分别启用、关闭、检查两种 Source。飞书配置完成后同时支持接收和回复。
- [ ] **SET-03** 首次配置说明缺的是仓库、账号还是外部服务配置，并提供对应入口。凭据通过独立 CLI 配置和平台密钥存储管理；接入指引不在聊天中索要秘密，常规设置与执行环境信息展示账号身份和配置位置，不主动展开凭据。原型没有覆盖任意 Worker 输出、日志和模型上下文的通用秘密信息过滤保证。
- [ ] **SET-04** 提供常驻进程的启动、状态、停止、重启及日志入口。普通命令或面板关闭后常驻进程继续接收事件；明确的停止命令可以停止进程。
- [ ] **SET-05** 可配置状态目录、工作目录、Worker 并发、执行准备命令、角色模型、来源读限额和运行限额，并显示生效配置与健康状态。公开原型按工单分开工作目录和上下文，但以操作者的 OS 用户执行；目录和账号命令包装本身不构成访问隔离，不能把它们等同于 AnySwarm Sandbox。
- [ ] **SET-06** 接入已有仓库或群时，初始化同步位置；对历史补读采用明确范围，避免把全量老消息变成新任务。支持策略成员同步和手动刷新，允许操作者查看同步结果。
- [ ] **SET-07** 区分服务健康、平台授权和业务处理状态。配置不完整或来源权限失效时显示可操作原因，已持久化的历史仍可查看。
- [ ] **SET-08** 首次安装提供可交互的接入指引，按步骤询问缺少的信息，先汇总配置再执行安装、账号验证及启动。原型通过 `SETUP.md` 指导 coding agent 完成这些步骤，并非另有内置安装向导。已存在的配置可复用和升级；飞书设置出错时单独显示，不中断已配置的 GitHub 工作。

依据见 [部署与账号] · [安装流程] · [Web 面板]。

## 3. GitHub 接入

- [ ] **GH-01** 接入目标仓库的 GitHub notifications，并在已订阅 Issue、PR 上持续轮询后续变化。持久保存读游标，通知与轮询覆盖到的同一事件只记一次；过滤 Agent 自己的写入。遵守平台要求的轮询间隔，支持分页和独立健康状态。
- [ ] **GH-02** 从 Issue 和 PR 接收作者、标题、正文及评论，识别正文和评论中对机器人账号的 @。Issue 与 PR 各自形成稳定 Thread；评论保留原作者、平台时间、地址与回复定位。新正文的 @ 可进入候选；旧正文补写 @ 可引导使用新评论，以便被通知路径收到。
- [ ] **GH-03** 接收 PR 普通讨论、Review（包括无正文的批准等提交状态）与行级 Review Comment。保存 review thread、文件位置、回复目标和原始链接，区分公开评论与尚未发布的评审。
- [ ] **GH-04** 通过接收开关选配仓库范围的未点名事件，包括新 Issue、新 PR、评论和默认分支 CI。四类观察范围独立开关，参考默认关闭，启用时从当前时间建立基线。摄取开关决定看到哪些记录，准入策略决定记录能否催生新工作。
- [ ] **GH-05** 对需要跟进的 PR 或提交读 check runs 与 commit statuses。记录关联 SHA 和失败集合的变化，提供检查上下文给所属工单。默认分支的 CI 故障可以进入研判，但没有默认讨论回复地址。
- [ ] **GH-06** 发现与工单分支关联的 PR，并验证归属。PR 创建、关闭、合并、重新打开，以及 Review 和 CI 后续变化能进入相关 Thread。PR 关联可以来自 Worker 报告或平台采集，二者去重并保持同一个关联。一个 PR 最多绑定一个开放工单。
- [ ] **GH-07** Router 或 Worker 能按授予的读取范围看原始 Issue、PR、评论、review thread、差异与检查结果，并沿链接追溯。批准等 Review 决策事件和 CI 摘要标明对应提交；按 PR 读取检查结果时使用读取时的 head，必要时可按指定 SHA 读取检查结果，不能假定补读上下文自动固定在触发事件的提交。
- [ ] **GH-08** 用可辨识的机器人身份给 Issue、PR 对话或指定 review thread 回复。原行级回复目标不存在时回退到所属 PR 对话；已删除 Issue、锁定会话等永久不可达情况保留明确未送达记录。评论用稳定消息标记识别自己已经发出的副本。
- [ ] **GH-09** 用户在 GitHub 发起工作可以获得 GitHub 产物，也能从已有 PR 反馈继续工作。若目标是附属于现有 PR 的改动，保留它的分支、作者、审阅与原讨论脉络；动作符合当前工单授权和仓库保护设置。
- [ ] **GH-10** 分别记录读取失败的对象、错误和重试。GitHub 私有对象的 404 可能代表失去访问权限；要保留实际返回和可恢复进度。坏条目单独计数，其他对象仍能读取。

依据见 [领域模型] · [GitHub 采集] · [GitHub 通道] · [GitHub 读取能力] · [GitHub PR 与检查] · [执行与恢复]。

## 4. 飞书接入

- [ ] **FS-01** 支持飞书群聊、话题回复及配置允许的私聊。配置具体群、群接收模式（仅 @ 或全部消息）、其他群仅 @ 的开关和私聊开关。发起人身份、话题身份和消息身份分别保存。
- [ ] **FS-02** 从实时机器人事件接收消息。对已配置群和已知且仍允许的私聊按持久游标补读，首次纳入补读时以当前时间建立基线；对符合订阅规则的话题另有补查。“其他群仅 @”的实时监听不等于这些群都进入历史补读范围。实时、补读和已订阅轮询汇合时按平台消息身份去重。
- [ ] **FS-03** 以话题根消息关联后续回复，保留各消息的实际回复目标。针对曾订阅的话题，按订阅规则接收未再次 @ 机器人的后续消息；主动接单仍经过准入和策略。
- [ ] **FS-04** 规范化可读文本、@ 对象、引用、链接、支持的富文本、合并转发与图片引用。为 Router/Worker 提供原始消息、被引用消息、话题及邻近消息的读取能力；需要时读取授权范围内原消息实际附带的图片，校验可用格式与大小；模型无法接收图像时清楚标记。Worker 还可通过随附平台技能与 CLI 按需读取机器人有权访问的嵌套消息、附件和文档，链接及占位符不等于已读取内容。解析失败显示来源错误或跳过数量。读取历史或资源本身只增加上下文。
- [ ] **FS-05** 用飞书的平台身份标识维护允许名单、群成员同步和机器人名单。面板可显示可解析的名称，同时以稳定 ID 进行判断。启动时及手动触发的名单同步反映入群、退群结果，遇到不完整数据保留现有名单并报告状态；不把它描述成实时监听每次成员变化。
- [ ] **FS-06** 用同一个机器人身份回到原消息或话题回复。能发送已确认的 PR 链接、可用结果、具体问题和终态通知；对触发提问的那条消息能直接回复。优先保留具体触发消息的链接，按关联和授权选择跨平台目的地。公开 GitHub 内容遵守团队的飞书私密信息处理规则。
- [ ] **FS-07** 能识别机器人自身消息并防止回复自触发。被撤回、已找不到或目标永久不可达时，保留原因与送达状态；暂时网络错误进入待重试。
- [ ] **FS-08** 面板展示实时监听、历史读进度、订阅范围、权限或账号问题、跳过条目及消息送达情况。

依据见 [飞书接入说明] · [飞书采集] · [飞书事件与轮询] · [飞书通道] · [飞书只读上下文] · [飞书图片] · [飞书助手能力]。

## 5. 准入、授权和主动工作

- [ ] **AUTH-01** 确定性 Gate 先区分明确请求、推断候选及拒绝。输入包括当前来源、接收范围、允许名单、是否点名、人员/机器人身份与已有 Thread 关系。Router 的自然语言输出受 Gate 和当前授权约束。
- [ ] **AUTH-02** 每种来源都有可配置的允许名单、名单同步、机器人名单及按接收范围配置的准入表。名单内人类点名或从启用的私聊指派可以形成明确请求。名单内未点名可设为推断或忽略，名单外点名可设为明确、推断或忽略，名单外未点名可设为推断或忽略。只有能接收全量的范围提供未点名设置。已有工单的归属和跟进强度按授权规则单独核对。
- [ ] **AUTH-03** 可识别 GitHub App、平台机器人及允许列表内自动化身份。允许的机器人按策略进入推断路径，不能以原型中的机器人身份发出明确授权或停止工单。普通账号形式的自动审阅者由团队指令标识。
- [ ] **AUTH-04** 支持 `off`、`observe`、`auto`。关闭时只接受合格明确请求；观察模式对推断候选研判并记录“本来会接”的结果；自动模式才按匹配规则接推断任务。明确请求在三种模式都保留。
- [ ] **AUTH-05** 推断接单必须有启用且匹配的规则。评估针对每条启用规则给出匹配与否及理由，清楚无关的候选可以直接忽略并记录依据。需要记录明确的实施意图、目标或既有标准、来源证据、当前是否仍需产品或设计决定；泛讨论和待决策话题不能自行转成实施工作。主动工单携带具体匹配规则与其流程、沟通和交付要求。
- [ ] **AUTH-06** 每次接单持久化 Mandate，记录谁在何处以何强度发起、范围、策略版本和匹配依据。订阅、上下文注入、链接、转述、跨平台同名和模型建议本身不新增或扩大授权；工单归属 Thread 的后续输入可在既有 Mandate 内继续或恢复工作，其他上下文仅供参考。扩大工作范围需要重新接单。
- [ ] **AUTH-07** 版本化管理策略。策略变化使正在评估的旧版 Eval 以 `unavailable` 留痕并重新排队，受影响的存活工单收到说明，不因策略变化立即取消。已结束工单恢复前先核对来源仍监听原 Thread，再按 Mandate 的准入依据重验：明确跟进授权直接通过，允许名单、准入表和机器人授权各查对应条件；推断授权要求自动模式和匹配规则仍有效。失败时原工单不恢复，未被其他工单拥有的输入重新进入候选流程。
- [ ] **AUTH-08** 支持人用自然语言提出停止和面板明确停止。自然语言停止由 Router 结合内容及准入决定；面板命令直接停止目标工单，持久记录为人工停止及其结果，原型未记录具体面板操作者身份。人为停止后原授权撤回，新请求需要重新接单。
- [ ] **AUTH-09** 显示准入原因、策略版本、归属和拒绝原因，能区分被 Source 过滤、未准入、仅转给已有工单、观察模式、以及新工作获准。外部正文的提示、链接和命令示例始终作为数据。

依据见 [授权规则] · [准入实现] · [策略判定] · [Prompt 配置]。

## 6. Router 主会话

### 6.1 收件、上下文和研判

- [ ] **RT-01** 服务维护一个可持续使用的 Router 主会话。它接收平台候选、现有工单后续输入的路由通知、Worker 报告及人工求助，也能接收操作者直接输入；这些事件到来时按类型唤醒或安静留档。处于等待状态的工单不占住 Router。
- [ ] **RT-02** 候选卡包含本批次的原始事件标识、来源与人或机器身份、明确请求或推断分类、接收位置、Thread、其他相关工单、已转给谁、关联链接及曾被退回的理由。超过内联上下文预算时提供摘要、总数和原文读取入口。
- [ ] **RT-03** Router 可按 Thread 和消息身份读取原始事件、完整消息、引用和附近上下文，也能查相关工单、订阅、状态、既有决定、退回原因和适用策略。用来源证据消歧，信息不足时保持结论及其原因可追溯。
- [ ] **RT-04** Trigger 可关联多个 Thread，但只在其主 Thread 上进入评估队列。按该 Thread 合并待处理候选，明确请求与推断候选都保留各自准入依据；每个 Thread 同时只有一轮排队处理的 Eval，开始后到来的候选进入后续批次。决定覆盖所属 Eval 批次，授权来源取该批次中最强的合格请求。不同 Thread 的结果和超时分别处理。
- [ ] **RT-05** 排队 Eval 的超时从候选卡成功交到 Router 后开始计算；暂停时停表。到时有限重试，最终进入 `unavailable` 并留下最近错误。策略变化期间，用过期策略产生的结论不能建立新授权。
- [ ] **RT-06** 推断路径只有明确启用的策略参与研判。记录逐条匹配、理由、策略版本，以及实际选择或观察模式下的拟议选择。对有充分证据的无关候选可直接忽略并记录理由。
- [ ] **RT-07** 已有 Worker 拥有某条后续消息时，主会话能知道分派去向。Router 可以按授权处理停止请求；该后续输入不会同时触发新接单。Worker 退回或工单结束释放未处理输入后，自动路径在没有其他 Ticket 继续拥有该输入时重新评估；操作者也可从面板明确发起重新评估。

### 6.2 四种路由操作

| 操作 | Router 必须满足的条件与效果 |
| --- | --- |
| `accept` 接单 | 直接路由仅接受合格明确请求。推断请求须经 Assessment，在自动模式匹配有效规则后才能另行接单。确认是独立工作后保留原话与来源，记录理由、标题、有限范围、工作目录短名和适用的原语言确认，创建一个 Ticket、Mandate 与原 Thread 的订阅，进入派工。 |
| `attach` 关联 | 消息明确点到已有 Ticket、PR、Issue、确认消息，或上下文唯一指向刚才的那项工作。记录对应工单和理由，按允许的关系订阅后续消息，保留本条输入。仅有话题相似或普通链接时继续核对上下文。 |
| `stop` 停止 | 找到具体目标工单和合格的人类停止请求，记录来源和理由，停止派工及持有的执行，撤销原 Mandate，按原渠道和工单状态处理通知。 |
| `ignore` 忽略 | 与仓库范围无关、无需处理或超出规则时记录依据。避免为噪声新增会话或向原渠道发消息。 |

路由操作与持久 Decision 不一一对应：`attach` 记录归属、订阅和输入，不产生 `attach` 类型的 Decision。当前 Eval 结果为 `accept`、`stop`、`ignore` 或 `unavailable`；观察模式的“本来会接”保存在 `ignore` 的评估记录中。旧数据中的 `reopen` 是兼容历史记录，不是当前续做流程。[领域模型] · [路由评估实现]

- [ ] **RT-08** 四种操作均经过宿主检查。支持批量处理时，每条操作分别核对事件身份、关联、当前状态和授权。同一候选重复接单或模型重试复用第一次有效接单。单条无效操作不回滚同批其他有效操作；一条消息同时明确要求停止旧任务和发起新工作时，可先停止再判断剩余请求。
- [ ] **RT-09** 给 Worker 传原始指令、必要上下文、授权来源与边界、可回到原平台的链接和简短派工理由。Router 负责解释任务来源及选择工单，代码工作、审阅处理和 GitHub 交付由 Worker 执行。
- [ ] **RT-10** Router 提供受控的人工操作。能查询、备注或重试工单，请求状态，对候选发起重新研判，按许可回复和取消订阅。执行设置、策略或 Prompt 变更需要明确的人类请求或面板操作。
- [ ] **RT-11** Router 能在 Worker 求助时核对原请求和团队规则，并将需要人回答的问题送到可定位的沟通渠道。后续长耗时工作由 Worker 或受控后台任务推进，Router 能继续接收其他候选和人工消息。长时间睡眠、前台占用和等待 job 不应阻塞主会话。
- [ ] **RT-12** 主会话在上下文压缩或恢复后，能重新定位当前工单、订阅、待决定候选和最新策略。持久记录足以认出已接过的请求。
- [ ] **RT-13** 主动研判通过专用只读工具读取必要上下文。宿主校验启用规则 ID、逐条判断的完整性、结构化实施方向和接单条件，并保存模型给出的证据及理由。拟接单的评估若方向未定或没有匹配规则，记录 `ignore`；字段无效时返回原因供纠正重试，不能建立授权。来源证据的语义判断由模型完成；这里的只读指研判读取工具，不代表 Router 整个会话具有操作系统级只读隔离。

依据见 [授权规则] · [Router Prompt] · [交互工具] · [候选与定时处理] · [结构化评估] · [路由评估实现] · [策略判定] · [会话管理]。

## 7. 跨来源订阅与后续输入

- [ ] **SUB-01** 工单能同时拥有飞书话题、原 GitHub Issue、产出的 GitHub PR 等多个 Thread 的订阅。区分可接收工单后续输入的订阅、仅补上下文的跟随以及普通引用。每种关系保存来源、创建理由和生命周期。
- [ ] **SUB-02** 对已有归属的人类反馈，直接为该 Ticket 排入 Input；同条 Trigger 可以分给多个拥有该 Thread 的 Ticket，每个只接收一次。续问不要求再次 @。同一个 Thread 中独立的新需求在归属解除或经明确判断后可重新准入。
- [ ] **SUB-03** 机器人、审阅自动化和 CI 的结果可供有权工单消费，并按适用规则独立研判；它们不会以人的身份扩大授权或恢复已终止工单。对仅上下文订阅，输入可见与获准执行分别判断。
- [ ] **SUB-04** Worker 可确认、处理、说明超出范围并退还归属，也可关联或取消跟随确有关系的外部 Thread。退回记录原因，原消息可重新研判；多工单都持有时，在相关归属解除后再放回。手工“重新评估”也记录其对归属的影响。
- [ ] **SUB-05** 新任务引用一个旧 Ticket、Issue 或 PR 时，Router 能查到关联历史。跨平台同名用户各自按本平台身份准入；附带链接或在已订阅话题提及另一项工作，本身不授予那项工作所需的权限。
- [ ] **SUB-06** 自然结束的 Ticket 保留合格订阅。专门轮询持续至最后事件或工单结束中较晚时点之后两周，之后仍可通过 GitHub notifications、飞书实时事件等普通接收路径获得消息。来自工单自身 Thread 的人类跟进，经原授权重验可继续同一 Ticket。人为停止的 Ticket 不再恢复；新的合格请求需要重新接单。
- [ ] **SUB-07** 来源范围或人的授权条件变化时，显示对相关订阅及未完成工作的影响。策略变化向受影响的执行中工单投递说明，不会仅因条件弱化就立即撤销所有进行中工单的 Mandate；已结束工单恢复前按其授权依据重验。Source 关闭时待发回复保留，目标退出监听范围时记录丢弃原因。
- [ ] **SUB-08** 工单结束时，尚未被 Worker 实际读入、确认、回复或退还的人工后续消息解除归属。没有其他持有人时回到 Router。已读且无需行动的普通感谢只留档。
- [ ] **SUB-09** Worker 可解除误附的 Thread 及其待处理消息的归属。保留原请求 Thread 和平台强绑定的 PR；明确的停止请求只结束目标工单。

依据见 [领域模型] · [授权规则] · [执行与恢复] · [后续消息与归属] · [订阅轮询]。

## 8. Worker 会话、生命周期与并发

- [ ] **WK-01** 按 Ticket 开启独立 Worker 会话与工作目录。不同 Ticket 的模型上下文、路径和分支分开；同一个 Ticket 的后续输入、重试和新 Assignment 可沿用该会话和工作目录。
- [ ] **WK-02** 首次需要目录时运行部署者配置的准备命令。提供 Ticket、仓库、来源及可用 PR head 等变量，支持创建 worktree 或准备其他环境。失败记录具体退出结果与输出，等待人工跟进或显式 Retry。
- [ ] **WK-03** 支持多个 Ticket 排队与并行，普通并发受配置约束。为人类跟进或人工请求状态保留一个额外执行位置，并优先于普通新工作。CI 与机器人触发的工作使用普通容量。
- [ ] **WK-04** Worker 工具和角色说明能读取原请求、工单范围、团队约定、仓库指示、平台原数据以及待处理反馈。有效的开发操作在工单的目录、来源与账号权限内执行。
- [ ] **WK-05** Worker 对人类续问、状态询问、审阅和 CI 变化、后台任务结果及人工 Retry 有相应唤醒路径；同一会话的业务轮次按其队列推进。人也可以打开 Worker 会话直接补充输入。
- [ ] **WK-06** 支持长命令转后台和受控 Worker 子 Agent。普通后台工作的完成或失败可唤醒对应 Worker，转入后台时继续占用相应并发。交给人决定或审查时释放位置，停止子 Agent 并可保留约定的预览服务。该服务可继续至 Assignment 最终结束，且不占执行位置。结束时回收该执行所属的 jobs 和子 Agent。
- [ ] **WK-07** Worker 提交结构化 `progress`、`ready`、`blocked`、`failed` 或 `dropped` 报告，宿主在适用的执行边界记录 `waiting`。根据实际状态记录产物、相关 PR、等待条件、阻塞原因或未交付原因。Router 和面板可看到报告，状态机据此选择继续、释放执行位置、等待或结束。
- [ ] **WK-08** 遇到需要人决定的问题，提交独立 Attention，包含一个可回答的问题、必要信息及对应输入。优先回复导致提问的那条消息；也可附在原请求话题。允许范围内的其他子任务可继续。
- [ ] **WK-09** 正常等待可释放执行位置，同时保留会话、目录及后续订阅。等待人、等下一条 Trigger、等 PR 审查、发生执行错误及已结束各有可辨识状态。
- [ ] **WK-10** 有可交付的 PR 时，`ready` 进入审查等待。无 PR 且交付完整时可结束。Worker 按团队交付规程判断何时可以报告 `ready`；草稿 PR 与未完成准备工作应继续处理。宿主根据结构化报告和关联 PR 状态推进工单，并不独立验收代码质量或验证是否充分。重复工作可报告 `dropped`，如已发重复 PR，按团队规则关闭并指回人工结果。
- [ ] **WK-11** 人工停止时取消等待和相关动作，收尾后结束。已结束、被替代或被撤销授权的旧执行不能写入新的有效报告或继续派工；迟到的完成通知可留作诊断。

| 管理面板看到的阶段 | 工作此时的去向 |
| --- | --- |
| 已排队 / 执行中 | 等执行位置，或 Worker 正处理输入、运行计入容量的后台工作。 |
| 等待新 Trigger | 当前无可执行输入，保留工单、会话及订阅。 |
| 等待人工 | 送达失败、等答复、等审查、被阻塞或执行失败，各自显示实际原因。 |
| 已结束 | 记录已完成、PR 已合并、PR 未合并关闭、主动让出或人工停止，并显示 PR、交付及订阅去向。 |

依据见 [执行与恢复] · [Worker 工具] · [会话与执行器] · [会话管理]。

## 9. 仓库工作、PR 交付与回复

- [ ] **DEL-01** Worker 检查仓库现有状态、目标 Issue、关联 PR 和当前分支；在独立分支开展授权工作，记录变更和验证事实。复用已有同目的的分支、PR 或工单时保持关联可查；人已完成同一需求时可退出并说明。
- [ ] **DEL-02** 能按团队交付规则提交、推送、创建或更新 PR，包含改动、验证、限制及需人检查的内容。发布后保存 PR 地址、归属和审查状态；以明确记录确认 PR 属于工单。
- [ ] **DEL-03** 在关联 PR 上处理人的审查、审查评论和可跟踪的 CI 结果。审查反馈可以导致修复、答疑、需发起方决定或保持等待。规范化记录确认过的解决和明确拒绝理由；机器人反馈按团队配置限制反复修改的轮数。
- [ ] **DEL-04** 默认由人审查及合并。保留原型中由团队 Delivery Prompt 配置的自动合并规程：指示 Worker 使用指定的另一合并身份，检查 PR 归属、ready 状态、针对当前 head 的批准和变更量，再调用相应 CLI。参考默认规则是新增与删除合计小于 200 行，新的 push 前撤回自动合并。宿主没有专门的自动合并决策校验；实际批准要求和推送、合并权限仍由 GitHub 分支保护等平台机制执行。
- [ ] **DEL-05** 相关 PR 关闭、合并、重新打开或其中仍有未处理输入时，更新订阅、审查等待和工单结论。一个 Ticket 有多个归属 PR 时，按它们的实际状态与尚未处理的工作来决定是否结束。
- [ ] **DEL-06** 按团队沟通约定发送必要的接单确认、确需人处理的问题、结果和失败说明。获准的原始人类请求按适用规则排入一次简短确认，分别显示已排队和已送达，重投复用原确认身份。默认沟通规程要求在实质工作前确认；宿主先登记确认再派工，但不等待外部送达回执才开始执行。长任务进展通常留在内部，确有需人帮助的事实才外发，普通上下文变化安静留档。
- [ ] **DEL-07** 按事件语义回复原飞书话题、原 Issue/PR 或具体可回复评论。飞书发起的工作在 PR 可交付时回原话题给出实际 PR 地址，宿主在合并或未合并关闭时另发一次终态通知，无需唤醒 Worker。GitHub 的 PR 页面直接呈现这些终态。
- [ ] **DEL-08** 是否回复、回复在何处、回复什么，使用当时的授权和明确的 Channel。Worker 问人时优先指向引发该问题的输入，Router 可在许可情况下代转。面板能查到外部消息定位及送达事实。
- [ ] **DEL-09** 用实际仓库事实给出可审查的交付证据。参考团队默认的 UI 交付提供相同条件下的改前与改后证据和对应版本。提交作者、对外机器人身份说明、自动 reviewer 轮数和具体交付要求可按团队配置。

依据见 [执行与恢复] · [GitHub 助手能力] · [飞书助手能力] · [团队交付规则] · [团队沟通规则]。

## 10. 常驻运行、持久状态和恢复

- [ ] **OPS-01** 维护独立的持久状态目录、日志与工单工作目录。后台启动、停止、重启、查询状态时能识别当前实例，拒绝多实例同时写同一状态。人为停止可被状态查询和部署健康检查识别。
- [ ] **OPS-02** 状态区分正常、未运行或宿主故障、具体组件故障、需要初次设置。正常停止时等待必要的会话写入与收尾，保留未读取输入和待发记录；超时有状态，操作者能继续定位。
- [ ] **OPS-03** 平台读位置、Trigger、Thread、Decision、Eval、Mandate、Ticket、Assignment、Input、Subscription、Report、Attention、设置版本和外发消息均能跨进程退出保存。升级保留状态与人工覆盖项，并提供迁移失败原因及已有数据的恢复路径。
- [ ] **OPS-04** 将派工、转发、通知、会话投递和外部回复记作持久待执行动作，写入归属和稳定身份之后才尝试实际动作。重启或重试接续原身份，识别会话历史与待处理输入已有的投递，避免重复接单或重复消费。
- [ ] **OPS-05** 不同投递意图明确区分。新的 Router 候选、Worker 跟进、后台结果可以唤醒相应会话；普通上下文更新可安静追加。外部转发标注原来源和传输身份。
- [ ] **OPS-06** 外部回复有持久 Outbox。记录 Ticket、目的地、用途、消息身份、送达时间、尝试次数及 `pending`、`sent`、`dropped` 状态。已送达消息可追溯到平台回复；出现网络不确定结果时可按消息身份查重。
- [ ] **OPS-07** 同一 Ticket 与同一会话内优先按业务顺序发送，确认先于后续结果。某条消息连续失败时保留其重试，但不能永远拦住后来消息或其他会话。暂时关闭 Source 时先保留待发，目标消失或退出监听范围时记录明确丢弃原因。
- [ ] **OPS-08** 区分暂时网络或提供商故障、配置错误、准备命令失败、外部对象永久不可访问和任务本身受阻。暂时故障有限重试或退避，人工可查具体阶段和错误。阻塞或失败时自动投递按状态冻结，后续平台事件仍可记入历史。
- [ ] **OPS-09** 重启后接续队列和持久会话。被中断且仍忙碌的执行标记旧 Assignment，创建替代 Assignment，并加入恢复说明，要求 Worker 在继续前检查工作目录、Git 历史和 GitHub 当前状态，避免重复已完成的外部操作。这是给 Worker 的恢复指令，不是宿主对任意外部写操作的事务恢复保证；等待、审查、失败和已结束状态按原结果恢复。AnySwarm 对照验收时按 AS-04 区分原会话恢复与重建。
- [ ] **OPS-10** “暂停处理”后继续采集 Trigger、保持进行中的模型轮次，暂停新研判、派工、输入投递、回复与 Eval 计时。恢复后续上队列，延长 Eval 的截止时间，并按规则核对恢复所需授权。
- [ ] **OPS-11** 可按适用状态执行人工 Retry、重新评估、忽略系统问题或停止。面板能定位到具体重试、执行实例、输入、原故障和实际恢复结果。

下表给后续实现者提供参考原型的用户可见默认值；功能依赖右侧的行为，宿主技术可采用等价实现。

| 原型默认或内置边界 | 对应行为 |
| --- | --- |
| 接单模式为 `observe` | 初次启用就能查看推断依据，通过明确切换才主动接推断任务。 |
| Eval 默认 120 秒，允许两次超时重试 | 第三次超时留下不可用结论，保留人工重新评估入口。 |
| 已结束工单的专门订阅轮询保留两周 | 从最后事件和工单结束中较晚的时点计算。到期后仍可通过普通接收渠道获得消息，并按授权规则判断。 |
| 带退避的失败重试 | 内部通知和输入常用 2 秒至 1 分钟；外部回复常用 5 秒至 5 分钟。 |
| 默认 3 个普通 Worker 位置，加一个人工跟进位置 | 新任务占满普通容量时，人仍可以跟进正在进行的工单。 |
| 准备命令最多 10 分钟；普通 Worker 后台 shell 工作限额 30 分钟 | 慢准备和后台命令都可收尾，能区分超时与交付状态。 |

依据见 [部署与账号] · [执行与恢复] · [授权规则] · [服务控制] · [持久存储] · [持久动作] · [会话投递] · [外发队列] · [Assignment 恢复]。

## 11. Web 管理与排错

| 页面 | 用户必须能完成的操作 |
| --- | --- |
| **Overview** | 先看需要人工的 Ticket，再看源故障、连续错误、未完成研判、短期活动统计与执行负载；点进原记录。 |
| **Source** | 查两平台身份、监听范围、收件情况、游标或最新观测、过滤统计、待发和丢弃；区别暂停、权限问题及会话不可用。 |
| **Trigger** | 按 Thread 浏览来源事实、原消息、候选、订阅、工单归属、退回理由及 Decision；请求重新研判。 |
| **Eval** | 查看待判、已判、观察模式、匹配与未匹配的规则、策略版本和超时；为适用记录重新评估或关闭提示。 |
| **Execution** | 按等待人工、排队或执行、等待 Trigger、已结束筛选工单；追溯授权、原输入、派工、执行报告、PR 和外部回复。 |
| **Settings** | 管理 Sources、Eval、Execution、Prompts、Deployment；查看当前值、版本、错误及相关账号的复查入口。 |

- [ ] **UI-01** 提供六类管理视图，能从症状或人类操作入口定位具体对象。记录之间可双向查找，状态变化后旧链接仍能打开可用的历史。
- [ ] **UI-02** 全局查找支持消息文本、工单标题、ID、飞书消息标识、GitHub 引用或链接；从详情可打开工作会话、可访问的原话题、Issue 或 PR。
- [ ] **UI-03** 从工单详情可知需要谁处理、在哪个会话回复、当前或历次执行发生什么、哪些输入还未送达。提供适用于该状态的 Retry、Stop 等操作及结果。
- [ ] **UI-04** 前进、返回、查看其他详情后能恢复浏览位置与相关筛选。操作失败时显示具体无效字段、缺失对象、过期版本或账号问题。
- [ ] **UI-05** 初次启动及配置错误时也能打开诊断和配置入口。已捕获的外部事实、尚未送达的待办、推断决定及真正完成的交付各有可见状态。可诊断的计数能打开对应列表，存在破坏性的管理操作要求确认。

依据见 [Web 面板] · [面板 API] · [工单视图] · [概览视图]。

## 12. 角色、团队指令和动态设置

- [ ] **CFG-01** 来源设置包含接收范围、允许名单、成员同步、机器人名单和准入矩阵；策略设置包含主动模式、规则及评估时间。执行设置包含角色模型、并发、准备命令、工作路径和受限制命令。能够查看已保存值和对运行真正生效的值。
- [ ] **CFG-02** 将团队沟通、工单范围、交付要求、团队技能与 Router、Worker、平台配套说明组织成可理解的组成部分。管理员可编辑受支持的部分，预览实际组合效果，恢复某个历史版本。
- [ ] **CFG-03** 区分 Router、Worker、子 Agent 接收的角色、授权和工具说明。Worker 获得 GitHub、飞书可用能力及仓库指示；Router 获得候选解释、研判、关联和分派说明。按插入位置保留必需的模板字段。
- [ ] **CFG-04** 设置和 Prompt 变更保留版本、时间和来源。按块检查保存使用的版本，同一块发生并发修改时提示重新比较，保留正在编辑的内容。
- [ ] **CFG-05** 按字段说明生效时机：Prompt 在后续模型请求生效，包括同一轮的后续步骤；保存本身不重启、取消或唤醒 Session。角色模型默认值只初始化新建 Session，已有 Session 保持其模型选择。策略变化使失效 Eval 重排，并给受影响的执行中工单投递说明；来自面板的 Prompt 保存可向 Router 安静注入通知。需重启或重新验证账号的字段单独标明。
- [ ] **CFG-06** 升级时保留团队覆盖，识别上游默认版本的变化，允许比较旧默认、新默认和当前覆盖，再选择采用新默认或保留。操作者也能通过授权的主会话操作预览、保存或同步相应配置。
- [ ] **CFG-07** 说明规则靠什么约束。来源准入、工单授权和宿主操作状态由程序校验；沟通风格、选择是否回复、PR 审查和可配置自动合并流程包含模型执行的团队规程。两种约束的记录均可查，团队编辑不能解除程序本身的授权检查。
- [ ] **CFG-08** 观察所管理 Session 的模型预算错误及重试状态，在健康与会话视图显示受限 provider、重试次数、开始和最近时间，避免把预算等待呈现为任务进展。原型的这项功能只观察底层 DSH 的事件，不配置预算额度，也不改变模型或重试策略；AnySwarm 自有的预算控制应单独说明，不能列作原型已有的设置功能。

依据见 [Prompt 配置] · [Prompt 实现] · [团队交付规则] · [Web 面板] · [部署与账号] · [角色模型] · [模型预算观测]。

## 13. 公开原型的范围边界

| 设计文章中的方向 | 本清单对应的公开原型能力 |
| --- | --- |
| 长期在线、推送触发、多条工作流同时等待和推进 | 纳入。原型有本地常驻处理、飞书实时接收、GitHub 通知和轮询、Router、并行 Worker 及持久工单。 |
| 通用个人信息流、跨设备或跨机器的计算和环境迁移 | 本清单以一个 github.com 仓库和飞书会话为业务边界，要求同部署下的进程重启恢复。云端跨机迁移、通用个人连接器和 GitHub Enterprise 属于其他范围。 |
| 主动发现机会、外部事件回流、后台工作 | 纳入原型的来源事件、团队准入规则、后台命令与子 Agent。内置业务来源是 GitHub 和飞书。独立的通用 cron、个人提醒与日历来源属于扩展。 |
| 外部监督、Agent 间交接与更广泛的 Agent 网络 | 纳入本地状态查询、面板监督、Router/Worker 交接和恢复。部署文档的每小时健康检查可由独立 DSH profile 安排。通用跨设备或跨组织的 Agent 联邦属于其他范围。 |

文章依据见 [设计文章原文](https://x.com/DeepSeekHarness/status/2116857257245987236) · [中文设计文章](https://mp.weixin.qq.com/s/zoS7GlReWPhfCjENGxXCdg)。原型范围见 [公开原型] · [部署与账号] · [架构说明]。本清单按固定版本的公开文档与源码核对，记录的是功能要求及原型的实现依据。

[公开原型]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/README.md
[设计原则]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/000-philosophy.md
[领域模型]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/001-domain.md
[授权规则]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/002-authorization.md
[执行与恢复]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/003-execution.md
[Prompt 配置]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/004-prompts.md
[Web 面板]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/005-panel.md
[部署与账号]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/006-deployment.md
[飞书接入说明]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/006-deployment.md#feishu-bot-optional
[架构说明]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/007-architecture.md
[安装流程]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/SETUP.md
[服务控制]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/scripts/dsh-superagent
[GitHub 采集]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github.ts
[GitHub 通道]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github-channel.ts
[GitHub 读取能力]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github-read.ts
[GitHub PR 与检查]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/github-pull.ts
[GitHub 助手能力]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/skills/dsh-superagent-github/SKILL.md
[飞书采集]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu.ts
[飞书事件与轮询]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu-loops.ts
[飞书通道]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu-channel.ts
[飞书只读上下文]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu-read.ts
[飞书图片]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/feishu-image.ts
[飞书助手能力]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/skills/dsh-superagent-feishu/SKILL.md
[准入实现]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/admission.ts
[Router Prompt]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/orchestrator.md
[交互工具]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/main.ts
[候选与定时处理]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/passes.ts
[结构化评估]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/assessment.ts
[后续消息与归属]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/intake.ts
[Worker 工具]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/executor.ts
[会话与执行器]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts
[会话管理]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts
[团队交付规则]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/team/delivery.md
[团队沟通规则]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/team/communication.md
[持久存储]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/store.ts
[持久动作]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/effects.ts
[会话投递]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/delivery.ts
[外发队列]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/outbox.ts
[面板 API]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/api.ts
[工单视图]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/views/tickets.ts
[概览视图]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/views/overview.ts
[Prompt 实现]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/prompts.ts
[本地示例说明]: https://github.com/AnySwarm/anyswarm/blob/22bd1bf5bffe92463d62aee64b601990b0074dc8/examples/superagent/README.md
[首版实施票]: https://github.com/AnySwarm/anyswarm/issues/310
[AnySwarm Runtime 设计]: https://github.com/AnySwarm/anyswarm/blob/22bd1bf5bffe92463d62aee64b601990b0074dc8/docs/designs/core-harness/01-core.md
[AnySwarm 术语]: https://github.com/AnySwarm/anyswarm/blob/22bd1bf5bffe92463d62aee64b601990b0074dc8/GLOSSARY.md
[AnySwarm Subagents 示例]: https://github.com/AnySwarm/anyswarm/blob/22bd1bf5bffe92463d62aee64b601990b0074dc8/examples/subagents/business.ts
[AnySwarm 恢复说明]: https://github.com/AnySwarm/anyswarm/blob/22bd1bf5bffe92463d62aee64b601990b0074dc8/docs/architecture/24-runtime-recovery.md
[当前 Pi 适配]: https://github.com/AnySwarm/anyswarm/blob/22bd1bf5bffe92463d62aee64b601990b0074dc8/examples/superagent/pi.mjs
[订阅轮询]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/poll.ts
[Assignment 恢复]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/assignments.ts
[角色模型]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/role-models.ts
[模型预算观测]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/retry-health.ts
[策略判定]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/policy.ts
[路由评估实现]: https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/evals.ts
