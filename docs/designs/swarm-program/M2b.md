# M2b · 在同一台机器上接管中断的自主 Run

[需求 #402](https://github.com/AnySwarm/anyswarm/issues/402) · [M2a 进程与目录所有权](M2a.md) · [公共契约](../../../src/contracts/sdk.ts) · [实现](../../../src/core/recovery/recover.ts)

## 1. 交付目标

进程死亡时可能同时留下已提交但未确认的工作、仍在运行的写入者和未返回的外部写入。接管者必须保留第一次业务终态，证明旧写入者已停止，并从最后确认的位置继续。证据不足时应返回可核对的未决项。应用提供业务去重键和外部凭证，Core 负责所有权、配额、消费位置与保守恢复。

本阶段限定单机、私有本地持久磁盘、固定拓扑和可信适配器。没有分布式共识、机器损坏恢复或任意 JavaScript 调用栈的还原。中断会触发有界重投，因此脚本可能执行多次。外部任意文件、子进程以外的服务和模型计费均无自动恰好一次保证。

## 2. 开发者如何使用

默认模式保留 M1 行为。仅设置 directory 可在新 Host 上调用 reopenForReview。只有显式提供 durable、私有目录和部署版本才启用接管。把 RunRef 保存在部署侧。第二段代码只在原进程退出后运行。

```ts
import { createHost, type RunRef } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

function deploy() {
  const profiles = {
    worker: {
      provider: localProvider(),
      executor: scriptExecutor(async p => {
        if (p.cause.kind !== 'change') return;
        const w = p.cause.wake;
        const page = await p.changes(w, { limit: 1 });
        for (const item of page.items) {
          await p.invoke(w.source.medium, 'append', { topic: 'log', data: item.data },
            { requestId: 'item-' + item.id });
        }
        await p.ack(w.subscription, page.proof, { requestId: 'ack-' + p.activation.id });
      }),
    },
  };
  return createHost({ directory: './private-runs', version: 'pipeline-v1', durable: true, profiles });
}

// The Program installs bindings and subscriptions in setup, then returns.
// Save handle.run from await deploy().start(program, input, limits, request).
async function resume(run: RunRef) {
  const outcome = await deploy().recover(run, { requestId: 'operator-1' });
  if (outcome.kind === 'pending') return outcome.unresolved;
  if (outcome.kind === 'terminal') return outcome.report;
  return outcome.handle; // new observation epoch, same Run
}
```

[完整的 setup、启动与故障夹具](../../../test/m2b/crash.ts) 包含初始投递、两次分页和 finishOn。不可重用活动 ID 作为跨活动去重键。应按成员、业务项和版本选取稳定的 requestId。相同成员重复 invoke 相同请求时，受管 Medium 核对原操作与内容。换内容复用键返回 CONFLICT。没有原始回复时只能查询 lookup，不凭空构造业务结果。

| 入口或结果 | 主机的行为 | 调用者的下一步 |
| --- | --- | --- |
| plan / start | 验证固定拓扑，拒绝 Controller。运行 setup 时验证 profile 和端口的限制 | 直接在 setup 安装 Agent、Medium、绑定、订阅、初始活动与 finishOn |
| recover 返回 resumed | 新 epoch 的句柄已创建。重新挂载和打开执行器仍可能失败 | 通过 handle.result() 和 watch 观察，按需 stop |
| pending | 未获停止证明、外部写入未决或过期后还需清理。无新派发 | 保留原目录和身份，核对 Provider 或端点后重试 recover |
| terminal | 不再启动 worker，保留首次业务结果，报告执行、资源、证据三项状态 | 核对 unresolved，必要时再次 recover。业务完成不保证一切资源都已释放 |
| CONFLICT / UNAVAILABLE | 其他持有者仍在，或部署、文件、版本不匹配 | 先检查旧 Host 和目录。不得删除锁文件、伪造回执或改用新 Run 绕过限制 |
| reopenForReview | 只读查询回执和脱敏摘要。原始归档不因后续核对被改写 | 需要接管或主动核对时使用 recover。旧进程的句柄只代表其自身观察 |

只有 setup 能确定拓扑。动态委派、自行新增订阅、单对象停止、运行中 operator input、制品发布和 Controller 不进入本阶段。允许整组停止。已取得外部副作用却无法核对的适配器应声明 nonRecoverable，例如 M2a 的 Codex CLI。普通脚本和自定义命令只能在部署者能保证外部副作用安全重放时使用。升级 Program、执行器、端点、权限、配置或语义时须更改 version。版本是部署者作出的兼容性声明。

## 3. 写入边界和故障顺序

1. [Journal](../../../src/core/recovery/journal.ts) 用 owner.sqlite 持有独立的 SQLite 写事务。写入检查点使用另一数据库。操作系统释放已退出进程的锁。活着但停止未确认的主机继续持锁，等待原句柄 reconcile 或进程退出。禁止在网络文件系统或复制目录上进行多主接管。
2. 分配资源前记录身份。完成时记录租约与部署 ID。检查点包含版本、绝对截止时刻、实际预算、绑定代次、原成员与订阅、已确认位置、重试数和未完成活动。文件是私有应用数据，可能含输入和配置。校验摘要用于发现损坏，不能代替可信存储。不要把凭据放入 Program 配置。
3. 开放派发前保存完整拓扑。派发前扣除额度并落盘。ack 成功返回前持久化连续前缀。进程中断后只重投未确认部分，重投仍占用活动数和重试预算。超出保留期报告缺口。中断 setup 只清理，不再次调用 setup。
4. 接管先验证 Run、版本、保留策略、原数据库身份与表。恢复逻辑优先采纳 M1 的 media_terminal，覆盖终态已提交而检查点尚未更新的时间窗。过期 Run 禁止新派发。相同进程内资源必须由 Provider 和 Executor 同时承诺 processLocal。其他资源必须用原 allocation ID 查找唯一现存租约，并由同一 deployment 的 stopWriters 明确返回 stopped。空记录不能证明活动 Run 可继续。
5. 受管写与回执仍在一个事务内。外部写发出前先把 operationId 和适配器身份一起入库。接管只请求原适配器的 resolve(operationId)。必须匹配操作、可选目标和非空 receiptRef，且只接受 confirmed + committed 或 rejected + not_committed。丢包、超期、无核对接口和模糊结果均留下未决记录。即使预算耗尽也发起断开。外部状态以受信任适配器提供的证据为界。
6. 恢复时建立新观察 epoch，旧游标不可跨期复用。证据中保留 gap，不能声称完整追溯。即使 record.json 遗失也不得重做已终结业务。整个检查点同步写入的成本随成员和订阅数上升，本阶段未承诺大规模吞吐。

## 4. 验收与真实故障实验

| 验收项 | 操作和独立判据 |
| --- | --- |
| D01 | 子进程写完第二项、确认前真实 SIGKILL。读序列为 1、2、2，第二项两次操作 ID 一致，setup 一次，业务结果两项，活动消耗三次，恢复期证据不完整 |
| D02 | 活主机和两个恢复者竞争。活主机阻止接管。原主机退出后仅一方获得派发权 |
| D03–D05 | 移除归档、耗尽活动、等待截止时间、换版本或损坏校验值。终态无重复打开，额度不恢复，错误部署被拒绝 |
| D06 | 真正的 Linux 子进程运行中杀死 Host。换部署必须 pending。原部署确认旧 PID 消失，复用同一目录后只有一次最终提交，租约已释放 |
| D07–D08 | 故意吞掉外部回复。分别核对提交与否定、错误操作、错误目标、缺失凭证和超时。次数与端点日志一致，超时仍断开且不打开后续端点 |
| D09–D12 | 检查可选开关、旧脚本忽略 abort、空库、挂载失败。未停止时拒绝接管，错误盘不得重建，失败后保留活动费用并收回所有目录 |
| D13 | 真实 SIGKILL 前做四笔外部写入，覆盖有无缓存与最终确认或否定的组合。恢复后外发次数仍为四，已否定的旧回复永远不能再返回 |
| D14–D15 | 注入 M1 终态已提交而新检查点未刷新的状态，必须零派发。不可核对的模型 CLI 在资源分配前拒绝 |

```sh
npm run build
npm run test:m2b
for i in 1 2 3 4 5; do
  node --test --test-concurrency=1 dist/test/m2b/*.test.js || exit 1
done
```

在 Linux 本地临时目录运行，测试夹具只终止自己创建的进程。保留 Node、Python、内核与文件系统版本及每次失败记录。CI 要求 D01–D15 全部真正执行并通过，继续执行 M1 与 M2a。服务器复验时优先观察 D06 的旧 PID、资源表与 D13 的外部请求数。这些结果覆盖主机进程死亡，不覆盖断电、磁盘损坏、真实模型账单或跨机器故障切换。

相关夹具见 [恢复](../../../test/m2b/recovery.test.ts)、[旧写入者与错误挂载](../../../test/m2b/fences.test.ts)、[外部核对](../../../test/m2b/effects.test.ts)、[回复重放](../../../test/m2b/replay.test.ts) 与[能力限制](../../../test/m2b/limits.test.ts)。
