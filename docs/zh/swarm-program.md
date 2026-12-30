---
title: 编写 Swarm Program
description: 通过 Medium 提交唤醒 Agent，限制并发，并在没有常驻 Controller 时检查运行结果。
section: 核心构件
order: 2
---

**Swarm Program** 定义初始成员、权限、唤醒条件和结束规则。`setup` 返回后，宿主接手调度，直至 Run 结束。宿主进程需要保持运行。如果需要额外的全局策略，可以提供 `controller`。关闭观察端不影响唤醒。

## 启动两个脚本成员

使用包含作者 API 的开发版。此例在可信本机运行，无需模型凭据。

```ts
import { startSwarm } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

const peer = {
  provider: localProvider(),
  executor: scriptExecutor(port => console.log(port.cause)),
};
const run = await startSwarm(
  { profiles: { peer }, timeout: '30s', until: 'initial-turns' },
  async swarm => {
    await swarm.spawn({ name: 'peer', count: 2, profile: 'peer', prompt: null });
  },
);
await run.ready();
console.log(await run.result());
```

指定 `count` 总会得到列表，即使数量为一。省略它会得到单个 Member。省略 `prompt` 时成员保持空闲，显式传入 `null` 会排入一次输入。固定结束规则要求每人恰好一个初始回合，所有回合成功结束后才完成。被动运行可以省略 `until`，由应用验收成果后调用 `run.stop()`。用相同参数调用 `planSwarm` 可以在准备资源前查看预算。部署配置决定执行器、工作区和授权上限。目前这条路径仅支持进程内策略。

## 试一次交接

请使用包含 M1 子路径的构建和 Node.js 22.19 或更新版本。下面的 TypeScript 示例使用受信任的进程内脚本和本地 SQLite Medium，无需模型凭据。多成员版本见 [Swarm Program 示例](../../examples/swarm-program/index.ts)。

```ts
import { defineSwarm } from '@anyswarm/core/build';
import { createHost } from '@anyswarm/core/run';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';
import { openRecord } from '@anyswarm/core/analysis';

const id = (requestId: string) => ({ requestId });

const program = defineSwarm<string>({
  name: 'handoff',
  async setup(env, input) {
    const board = await env.mount('board', {
      adapter: 'm1.stream', ownership: 'owned', config: { topics: ['work', 'done'] },
    }, id('board'));
    const reader = await env.spawn({ name: 'A', profile: 'reader' }, id('reader'));
    await env.bind(reader, board, [
      { topic: 'work', ops: ['read', 'subscribe'] },
      { topic: 'done', ops: ['append'] },
    ], { requestId: 'grant', ifVersion: 0 });
    await env.wakeOn(reader, { source: { medium: board, topic: 'work' }, after: 'now' }, id('wake'));
    await env.finishOn({ medium: board, topic: 'done' }, id('finish'));
    await env.invoke(board, 'append', { topic: 'work', data: input }, id('seed'));
  },
});

const executor = scriptExecutor(async port => {
  if (port.cause.kind !== 'change') throw Error('Unexpected input');
  const wake = port.cause.wake;
  const page = await port.changes(wake, { limit: 1 });
  const item = page.items[0];
  await port.invoke(wake.source.medium, 'append',
    { topic: 'done', data: { source: item.id } }, id('complete-' + item.id));
});

const host = createHost({ profiles: { reader: { provider: localProvider(), executor } } });
const handle = await host.start(program, 'Review this draft', {
  maxMembers: 1, maxConcurrent: 1, maxActivations: 4, maxQueue: 2,
  maxSubscriptions: 1, maxRedeliveries: 1, turnMs: 5_000, deadlineMs: 10_000,
}, id('run-1'));
const report = await handle.result();
const record = openRecord(await handle.exportRecord());
console.log(report.outcome, report.resources, record.verify().verdict);
```

初始输入在装配期间提交。宿主等到初始绑定、订阅和结束规则都就绪后才派发活动。读取者发布一条引用原始输入的结果。首笔 `done` 提交会结束 Run 并取消订阅，这个终止场景无需再确认消费。

## 等待时让出执行许可

1. 用 `wakeOn` 建立订阅，或让有权的 Agent 调用 `wakeOnSelf`。选择 `now` 可跟踪新提交，`beginning` 可读取完整历史，也可以用 `readTopic` 返回的游标从上次位置继续。所需历史已截断时会报告 `GAP`。
2. 结束本轮活动。Agent 保持驻留，下一名合格成员可以执行。若没有初始输入或任何变化，Run 可以保持空闲直到期限。
3. 收到变化时用 `changes` 读取本次窗口。持续消费时，处理完一整页再调用 `port.ack(wake.subscription, page.proof, id('ack-' + port.activation.id))` 并返回。一轮处理多页时，每页要使用独立的确认 ID。没有进展会触发有限重投，超过上限后订阅进入阻塞状态。重投期间，同一笔业务操作应复用原请求 ID。

短时间的大量提交只推进各订阅的待处理位置。宿主在合格成员之间轮转，再轮转同一成员的触发来源，显式输入保持顺序。单个成员同一时间只有一轮活动。`maxMembers` 限制驻留容量，包含申请中的资源。`maxConcurrent` 限制执行中的活动。`maxQueue` 限制就绪容量，超额显式输入返回 `FULL`。`maxActivations` 统计实际派发，包含重投。供应商的 token 和费用预算需要单独控制。

## 委派和检查

- 每次绑定会完整替换某个 Agent 在一个 Medium 上的授权。首个版本使用 `ifVersion: 0`，后续更新使用上次返回的版本。撤权会使旧订阅失效，恢复时要重新订阅。
- 若允许 Agent 创建助手，在助手 Profile 上启用 `delegable`，再于装配时通过 `env.delegate` 注册命名规则。获权者可以调用 `port.spawn`，通过 `port.bind` 应用指定模板，并在获准后用 `port.startChild` 完成首次启动。宿主检查直接子成员范围与累计创建次数。
- 从 `@anyswarm/core/run` 导入 `readOnly`，执行 `const view = readOnly(handle)`，只把 `view` 交给观察者。这个视图只提供 `snapshot` 和 `watch`。观察者先通过 `const snap = await view.snapshot()` 读取快照，再通过 `view.watch(snap.target, { after: snap.cursor })` 跟踪后续变化。观察游标与 Medium 位置分开使用。离线检查时，如果证据不足，`openRecord` 的核验结果可能是 `inconclusive`。
- 分别核对报告中的执行、资源、成果和证据状态。停止未确认时会保留许可。清理仍未决时，用新的请求 ID 调用 `handle.reconcile`。写入响应丢失时，通过 `lookup` 核对原操作。托管写入同时保存回执和变化，外接端点的实际效果可能始终未知。
- 为宿主设置私有 `directory`，将回执和核对记录保存到磁盘。重启后可用 `reopenForReview` 检查原记录。M1 不会自动恢复运行中的 Worker。内置适配器不提供操作系统隔离。

## 核对已保存的 Run

保存 `handle.run`，重启后使用同一个私有目录调用 `host.reopenForReview(savedRun)`。通过 `lookup({ operationId })` 核对已提交写入对应的 Medium、回执和版本。即使旧变化已被截断，原操作身份仍可查询。SQLite 文件含有私有数据。对外只分享脱敏导出，并选用可公开的主题名和版本标识。

如果归档文件丢失，`reconcile` 仍能从数据库中找回已记录的终态、选中的变化引用和待核对的资源身份。执行状态保持未知，证据标为部分覆盖。归档与数据库中的终止决定冲突时会返回 `CONFLICT`。离线检查可查看 `record.verify().gaps`。关键因果引用缺失会得到 `inconclusive`，把明确待核对的资源报告为已释放会得到 `violated`。导出的能力列表汇总了各成员和挂载的检查结果，判断某个对象是否具备能力时请查看该对象的事实记录。

## 迁移现有程序

把旧 Harness 的初始化移入 `setup`，把可选的全局策略移入 `controller`。用 Medium 订阅和显式消费确认替换长轮询。在 `createHost` 中逐个为 Profile 指定 Provider 和 Executor。请从 `@anyswarm/core/run` 导入 Swarm Program 的 `Profile` 和 `StopReceipt` 类型。包根入口的同名类型用于沙箱 Runtime。外部控制使用 Handle，分析使用独立 Reader。已有服务需要实现托管事务处理器，或接入具备明确副作用语义的外接适配器。

## 用本地进程执行一轮任务

Linux 机器需具备 pidfd 支持和位于 `/usr/bin/python3` 的 Python 3.9 或更高版本。从 `@anyswarm/core/process` 导入 `directoryProvider` 和 `processExecutor`，给两者配置同一私有目录。子进程必须可信。首行 JSON 提供活动、触发原因和授权信息，之后通过逐行请求调用受限工具。停机后分别核对执行状态和租约状态。无法证明写者已停止时，租约保留为未决。

```ts
const root = '/srv/anyswarm/private';
const worker = {
  provider: directoryProvider({ root }),
  executor: processExecutor({ root, command: '/opt/swarm/worker' }),
};
```

[进程规格](../designs/swarm-program/M2a.md) 包含通信协议、Codex 实验和部署边界。

### 在同一台机器上恢复自主运行

固定拓扑可使用 `createHost({ profiles, directory, version: 'pipeline-v1', durable: true })`。保存 Run 引用。新 Host 使用相同私有目录、版本、资源与适配器，调用 `await replacement.recover(run, { requestId: 'takeover-1' })`。返回 `resumed` 时继续使用句柄，`terminal` 时读取终态，`pending` 时先核对未决项。原 Host 仍持有锁会返回 `CONFLICT`。该模式不支持 Controller、动态委派、运行中外部输入、制品发布及 Codex 计费请求重放。重复写入使用稳定业务键。详见[恢复规范与 SIGKILL 实验](../designs/swarm-program/M2b.md)。

### 多个 Host 共用模型额度

从 `@anyswarm/core/gateway` 导入 `createModelGateway`，按共享预算创建一个池。每个参与的 Profile 使用该池的 `pool.executor(script, { aliases })`。观察者只持有 `pool.view`。未决操作须向原供应商核对。独立进程、直连 HTTP 或绕开池的 CLI 均不受这份额度控制。网关账本在内存中，不能加入自动恢复。详见[配置、故障用例和服务器探针](../designs/swarm-program/M3.md)。

### 验证故障下的协作

检出仓库后执行 `npm run build` 和 `npm run test:m4`。如需保存报告，创建 `experiments/`，运行 `npm run --silent eval:infra -- --readers 4 --changes 100 --permits 1 > experiments/infra.json`，再用 `npm run --silent eval:infra -- --verify experiments/infra.json` 离线复核。对照同一任务中由应用手写和由 Core 提供的重试、去重和授权检查，分开查看漏读、重复、撤权后写入、资源清单和耗时。详见[评测规程与 Linux 实验](../designs/swarm-program/M4.md)。

受管写入提交后只即时查询同一 Medium、同一主题的订阅位置。定期核对仍会补查遗漏的通知，派发前继续检查权限。消费确认与重试契约不变。详见[优化前后的对照方法](../designs/swarm-program/M4b.md)。

## 观察指定回合和提交内存状态

保留 `activate` 返回的 Activation。从 `@anyswarm/core/build` 导入
`activationStatus` 可用 `activationStatus(controller, turn)` 查看状态。
用 `await waitForAny(controller, [turn], { signal: controller.signal })`
等待指定回合，观察窗口丢失后会重新核对状态。请分别处理失败、取消和未知。
分派尝试消耗回合预算。执行器接受请求仍不足以证明客户端收到了输入或完成了任务。

需要内存视图时，从 `@anyswarm/core/adapters` 导入 `managedState`，每个存储实例
创建一次。受管写操作中先复制 `cell.value`，修改副本，用 `tx.put` 写入有界记录，
再调用 `cell.stage(tx, copy)`。最后暂存的引用在事务提交后才可见。不要直接修改
已发布的对象。应用如需重启恢复，应从持久记录重建视图。只有已确认回滚的受管
写入遇到 FULL 或 UNAVAILABLE 时，显式重试才能沿用被拒请求的操作身份。
详见[执行语义](../architecture/30-swarm-program.md)。

## 继续运行

需要持续决策时传入包含 `name`、`setup` 和 `onEvent` 的 Policy。用 `tickMs` 声明共享时钟，用 `changes: [board]` 订阅明确发布变化的媒介。只更新状态不会产生提示。回合结束后重新检查领域状态。Host 串行调用策略，独立于诊断观察流。

调用 `await s.input(member, value, { ifIdle: true, key: version })` 可以让忙碌成员暂缓接受新版本，返回 null。对在途或最近成功的同一版本提交相同内容会取回原 Turn。新工作使用新版本。可信邮箱适配器可通过 `s.delivery(receipt)` 获得投递句柄。预留时必须复核收件者、游标和内容，失败后可能需要对账。见 [Teams 策略](../../examples/swarm-program/expressiveness/reference/teams/delivery.ts)和[宿主执行说明](../architecture/30-swarm-program.md)。

即使策略时钟暂停，或本地脚本连续等待工具调用，Run 和回合预算也按 Host 实际经过的时间计算。到期后禁止新调用。已经发出的写入需要按原操作 ID 核对。迟到的成功回报无法完成固定批次。

`reserve` 必须同步返回。返回 Promise、预留结果不明或撤销失败都会保留原 Turn，列入待投递核对与未决清单。只有明确撤销后才能重试。外部关闭会让执行中和排队中的手动 tick 都以 `CLOSING` 结束。主动成功结束 Run 的 tick 正常返回。

相同 key 的并发输入共享准入结果。预留身份本身不能成为成功返回的 Turn。预留失败或撤销不确定时，重复输入按原身份返回失败。若状态查询已经确认外部写入，原工具调用的迟到回复不能再把该证明降为未知。


`anyswarm swarm` 的内置交互式 Program 复用同一个 Host、动态 Policy 和 Handle，不另设调度器。settlement 后按新证据继续，遇到 blocker 或两轮无新证据则暂停，不付费轮询。[后台指南](live-swarm.md)。
