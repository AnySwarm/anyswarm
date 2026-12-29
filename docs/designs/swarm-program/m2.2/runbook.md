# 从零请求开始的运行手册

[主规格](../M2.2.md) · [计划参数](plan.json) · [采集合同](measurement.md) · [验收单](acceptance.md) · [实验工作流](../../../workflows/experiment.md)

## A. 先确定能回答什么

明确分开三个问题。现存记录能告诉我们历史上发生过什么，受控试验能验证某个机制，修订后的真实运行才能说明当前行为。禁止把受控成功补到真实失败的样本里，禁止将工程预演当作自然采样。

第一步只读公开登记。第二步由操作者显式提供本地只读清单，可为空。每个条目给出 `expId, cohort, program, commit, archiveSha256, planSha256, privateRoot, fileAllowlist, expectedDigests, checkerRevision`。未知字段为 null 并写明原因。只接受指定根目录下的相对普通文件，拒绝路径越界、链接逃逸、重复 ID、被替换的归档。不要扫描任意 home 目录，不自动解引用记录里的路径，不打开模型配置，不执行旧目录里的代码。

| 来源 | 读取顺序 | 可用性约束 |
| --- | --- | --- |
| #414 公共记录 | [注册表](https://github.com/AnySwarm/anyswarm/issues/414#issuecomment-8141905356)、[结果表](https://github.com/AnySwarm/anyswarm/issues/414#issuecomment-8147290467)、[历史启动器](https://github.com/AnySwarm/anyswarm/blob/06cb7e9bf921a33ea805f80b3ec9c46e01602866/scripts/fidelity-live.ts) | 默认 SUMMARY_ONLY。可抄录已披露的分母和个案，不能恢复事件分布 |
| #414 私有目录 | `admission.json` 核注册与计划，`receipt.json` 核 `delivery.json`。先验主对象，再校验明细 | delivery 的摘要没有覆盖所有旁文件。每个文件单列 externally_pinned / local_digest_only / missing / mismatch。后两类不能支持相应结论 |
| B/G/S/R/T | `delivery.run` 中的 events、resources、receipts、files 与顶层 requests。对 `JSON.parse(delivery.run.record)` 读取 facts 和已脱敏的 report。`run.json`、`provider.jsonl`、`native.jsonl` 用于交叉检查或恢复前缀。G 另取 clones、Git 事件和最终树。T 另取 contract 与任务状态 | 同一事件的多个镜像只计一次。失败时只有前缀也列入目录。serialized Map 缺项不可推断为空 |
| L | delivery 的 start、report、record、requests、history、native，补 `operations.jsonl`、`clock.jsonl`、`native.jsonl` | 事件可能用相对时钟。没有校准锚点时只比较同源差值和因果顺序 |
| A | `delivery.run` 或 `deployment-result.json` 的 run 对象，也可核 `run/live-result.json` 顶层的 ledger、events、frozen、report、record。核 `provider-receipts.jsonl` 和 cleanup-errors | receiptFile 仅是路径。逻辑时钟、主机时间、服务时间分别记录。不要由服务关闭推断 DM 已交付 |
| #412 旧样本 | 按原版本 `benchmarks/expressiveness/seal.ts` 对照登记、seal 与 sample、run、trace | 分版本保留首轮和补测，标记同一产物的二次评分，不能增加独立样本数 |

各行输出 `public-only / partial / verified-artifacts / mismatch`（SUMMARY_ONLY 对应 public-only） 和每项指标独立的覆盖表。摘要中的 0 与文件缺失不同。原件丢失时不为补齐历史数据重跑旧故障版本。记录 `artifact_available, valid_ids, observed, unknown, censored, excluded_reason`。对同一事实来源冲突标记 ambiguous 并保留两边摘要，不能自动取较完整一边。

## B. 七个 Program 的最小取证路径

入口以 [#418 live 场景](https://github.com/AnySwarm/anyswarm/blob/7ab7ea6df24e5b5986621d04c54100b83461830e/benchmarks/fidelity/live/short.ts)、[时钟](https://github.com/AnySwarm/anyswarm/blob/7ab7ea6df24e5b5986621d04c54100b83461830e/benchmarks/fidelity/live/types.ts)、[启动约束](https://github.com/AnySwarm/anyswarm/blob/7ab7ea6df24e5b5986621d04c54100b83461830e/scripts/fidelity-live.ts)为准。先从同一版本的私有记录归一化。再用独立校验器做已知结果的受控正反例。不要将旧 expressiveness campaign 的其他样本混入同名程序。

| 路径与不变条件 | 从收据到独立结果 | 关键分母与负控 | 何时值得新增真实请求 |
| --- | --- | --- | --- |
| B，`exchangeTrial('board')`，4 片段，无订阅 | 同回合私有片段写入 → 读到带另一作者和 operationId 的原文 → 正确组合。分别核对 final 与操作员停止 | 4 个成员均保留。拿掉他人读证据，组合见证必须失效。区分预期手停和执行失败 | 仅为量化现行真实会话的读重试或 final 缺失。提示本身要求交换，不能外推自发轮询 |
| T，`teamsLiveTrial`，Lead 与三名队员，三项任务 | 从任务所有权还原角色。resources 实际认领人在 brief 取得三个私有字段 → 私信到 summary 实际作者 → 复原交付版本 → 独立运行命令，检查原输入、修改和缺失字段 | 每个目标字段和协作机会，另记未认领、重复展示、无变更回合。删除 DM 证据后不得声称跨人采用。使用最终交付，禁止代写结果 | **默认第一选择**。旧记录缺少真实工具到达、收件、任务依赖解锁或现行改动的可比证据 |
| S，`scaleMASTrial`，4 名同权作者、固定三份资料 | 发布地址 → 异人检索 → 实际访问 → 下游有效引用。核对地址、作者、消耗及回滚 | 所有发布、独立作者及可引用对象。删除访问或改成自引必须失效。search/visit 即使记账写入也单列逻辑读取 | **低成本单组或第二选择**。验证主动检索型路径是否也遇到已观测问题 |
| R，`researchLiveTrial`，同一观测站问题，Lead、两调查者、审稿者 | 实际派单 → 请求到达 → 原文段落 → 草稿版本 → 独立审核 → 同版本最终交付 | 按存在多名合格调查者的窗口计可重叠机会。旧稿审核不能完成新稿。分开未派发、串行发起、排队与服务串行 | 仍无法区分无并发需求与被串行处理时才提请补采。S 和 R 的任务规则不同，不比较总分 |
| G，`compilerTrial`，3 席各两代、独立 clone | 仓库初始 SHA、锁、旧作者停机、新一代检出可见 SHA、贡献落地、从全新 clone 构建与原检查器 | 3 次预期换代逐项核验。已停未继任也保留。移走必要模块，测试见证失效。记录遗留锁、保护路径和同一锁竞争三类 | 怀疑工作区交接真的限制有效进度，且缺少自然换代间隔时再申请。空 Session 工具列表不代表没有 shell/Git 工作 |
| A，`deployAgensh`，Pandoc 5caad90，四席 1×，第 900 s 关闭新准入 | claim、群帖与 DM 的 ID → 收件人 prompt 或回复 → 使用证据。记录退役、准入、换代和 Git。分别核对 cutoff、captureStartedAt、shaRespondedAt、archiveReadyAt、固定 SHA | 统计每批真实大小、跨过 32 的机会、重投、晚到、未知。无换代机会不可判慢。旧确认和跨代确认须失效 | 短程序无法回答且历史出现真实跨阈值或交接机会才另申请完整窗口。不人为发送 33 条，不把短前缀当长程证据 |
| L，`deployLegion`，Pastel b60e899，四席 Pi，含最后构建期 | 普通轮、有效提及、去抖和额度 → 到期 → 接纳或拒绝 → 后续可见动作。校验 Git 与固定测试名册 | 有效触发是分母。无效 parent、频道错误和主动静默另列。注入明确拒绝不应消费额度 | 仅在 Pi 路径与 Git/通知成为关键缺口时另申请。若需同客户端七组，新增 L-Codex 变体，独立配置、验证和授权，不修改原 L 或继承其结果 |

已有校验代码见 `benchmarks/expressiveness/checks`、`benchmarks/fidelity/candidate` 和 `benchmarks/expressiveness/evaluation`。围绕实际 live 产物复用或补独立见证，不把旧 campaign 的角色数和终态假设硬套过来。外部判题器单独标记版本、构建失败、未运行项和费用。未做完整任务评分时只陈述中间见证。不把评测器运行耗时并入 Agent 工作窗口。

## C. 预算优先，按缺口买样本

先把每个问题登记为 `已有证据 / 可离线回答 / 需要真实行为 / 需要长窗口 / 无法识别`。只有第三类进入本轮选样。记录预期改变的决策和若没有出现机会时的停止条件，再锁定 tier。每个 tier 互斥，未用额度不可跨组转移。以下是建议上限，不构成调用授权。

| tier | 已知历史尝试，仅用于排序 | 建议新增物理尝试硬上限 | 团队工作窗口与同时活跃席位 | 产出上限 |
| --- | ---: | ---: | --- | --- |
| offline | 0 | 0 | 0 个付费席位 | 七行历史目录、受控验证和缺口图 |
| s-only | 20 | 32 | ≤15 分钟，4 席 | 单次主动检索路径 |
| t-only | 66 | 96 | ≤15 分钟，4 席 | 单次交付路径 |
| t-then-s | 86 | T 96、S 32，总计 128 | 串行，≤30 分钟，各 4 席 | 两个案例的对照描述 |

32 和 96 为便于执行的试点截断线，依据各一次旧观察向上留出余量，不能保证完成。若真实批准额更小，取更低者。没有可信的费用上界时，即使有请求额度也停在 offline。整个阶段禁止自动重复、静默换模型、同时跑两组和默认启动 source 端。T 先跑的双组方案在 T 完成并通过身份、用量、回收与观测自检后才允许 S。若 T 已足以改变决策且不需要跨结构验证则省下 S。该停止规则必须事先登记。如 T 没出现待验证机制，不许为了获得正例反复续跑。短时截断样本只报告可见前缀。

### 不可绕过的预检

- [ ] 按[实验工作流](../../../workflows/experiment.md)核对人工授权的 Issue、批准版本和操作者。每次正式运行登记唯一 UTC EXP、候选包、干净提交、镜像摘要、任务与独立 checker、工具链、模型/供应商/effort、客户端、种子承诺、Prompt/工具/Medium 清单摘要、窗口和停止规则。当前启动器预览用 preview，真正启动时才生成随机种子。新增计划阶段私下生成每臂的一份种子，对外登记其承诺摘要，启动时核对同一份种子。保留原有随机分布，不能复用公开片段。无承诺的历史样本明确标记。记录所用真实凭据的配置别名，禁止保存值。旧登记不得复用。
- [ ] 操作者明确填写 campaign 和单臂的货币或供应商硬配额、单位、最高输入/输出/其他收费、物理请求预算、部署资源、最长准备/工作/清理时限。计划、Issue URL、余额提示或历史平均 token 均不具备限额能力。专用供应商额度必须能强制拒绝，包含并发在途超额风险。走独立硬限额时，活动账本启动前一次性预占整臂费用上限，各请求仍占尝试数，由该臂专用供应商硬限额执行金额上限，未对账前不复用余额。否则只能使用已核实且能被执行的单次最坏计费上界。模型或费用规则不可核实时禁用付费路径。
- [ ] 复用 `benchmarks/expressiveness/route.ts` 的 `trialRoute`。在每次实际 fetch 前经过同一个持久化准入点，包含重试、并行成员和最终轮。锁内检查运行未结束、剩余时限、单臂及活动总额度，按 campaign、臂、exchange、attempt 预占一次请求并持久化，使用本地计费时同步预占最坏费用，然后才放行。使用整数最小单位。发出后请求次数不退还。回执按同一个四元组唯一结算，拒绝重复结算。已发但价格未知保留预占并停止新增调用，等待只读核对。进程崩溃后不能重置额度或重放写入。并发时不能让四人同时拿到最后一份额度。基础请求最多三次上游尝试，所有尝试均计数。
- [ ] 计费保护必须覆盖真实模型出口，记录意外出口为失败。本轮不提供绕过保护的调用命令。尝试数用完仅拒绝后续请求及重试，最后一笔及已获准的并发请求可在已预占范围和原截止前完成。到时间或安全截止点，立即封路，停止新增操作，保留在途身份，按原协议核对停止、租约、票据、服务和网络。已发出的上游动作可能继续计费。用独立监视进程和外部限额兜底，不能只依赖事件循环定时器。清理失败为 BLOCKED，禁止启动下一组。
- [ ] 若观测器崩溃、证据链不完整、候选摘要不符、角色权限异常或费用无法核实，立即停止新请求并封存前缀。不得隐藏失败后另起同名实验。

## D. 操作顺序

**已经存在的命令**。使用已准备的 Linux 源码环境和 Node 24。下列计划命令只检查归档和既有窗口，不发起推理。`live-plan` 的默认结果含上游对照，不能拿它直接当 M2.2 执行矩阵。

```sh
node docs/designs/swarm-program/m2.2/check.mjs
npm run fidelity -- live-plan --archive "$ARCHIVE"
npm run fidelity -- live-plan --archive "$ARCHIVE" --program T,S
```

固定包准备遵循 [fidelity README](../../../../benchmarks/fidelity/README.md)。`scripts/fidelity-live.ts` 校验镜像、登记和计划摘要，`benchmarks/fidelity/live/launch.ts` 强制既有窗口。两者现状均不提供本提案的总费用控制。现有默认路径不能直接用于新增付费实验。

**实施 PR 应新增的接口**。命令名称是交付约定，评审本规格时尚不可用。所有阶段从不可变输入写到全新目录，CLI 打印计划与证据摘要，非零退出仍保留报告。必须支持空清单。

```sh
npm run workload -- inventory --catalog docs/designs/swarm-program/m2.2/plan.json --out "$INV"
npm run workload -- ingest --inventory "$INV" --manifest "$PRIVATE_MANIFEST" --out "$IMPORTED"
npm run workload -- verify --dataset "$IMPORTED" --out "$CHECKED"
npm run workload -- plan --dataset "$CHECKED" --tier offline --out "$PLAN"
npm run workload -- characterize --dataset "$CHECKED" --out "$REPORT"
npm run workload -- replay --selection "$FROZEN_SELECTION" --traffic controlled --out "$DIAG"
```

1. inventory 只用仓库内登记索引，七行均可输出。ingest 的空清单为 `{"schema":1,"runs":[]}`，输出摘要与每项缺口，不能假装导入成功。verify 分别检查来源、覆盖、业务见证和缺失原因。禁止向正式校验器补造回复。
2. 新鲜采样先调用 plan，使用已选 tier、已审核包和无密钥的本地预算文件。输出列明每臂计划、前置缺口、阻塞条件、能力证明与摘要。dry-run 和现有 live-plan 都不得读密钥、加载运行配置或连接供应商。
3. 仅新增显式的 `workload collect` 可进入模型模式。必须同时给出已锁定的计划及摘要、当前 EXP 和登记链接、授权记录、操作者本地 profile、预算账本、排他锁及新的输出目录。缺任何一项返回 BLOCKED 且 0 次上游请求。计划把一个 EXP 绑定一臂。使用原 stage 安装校验路径，确保临时项目也包含新增采集代码并可追溯其摘要。为新结果单独生成清单，再经 ingest、verify 和 characterize，禁止拼接不兼容版本。
4. replay 默认禁止连接真实上游。只重放允许的本地副本和隔离服务。基准包、参数、证据和回放器均有摘要。完成后按[验收单](acceptance.md)登记 Results、Analysis 和 Next steps。
