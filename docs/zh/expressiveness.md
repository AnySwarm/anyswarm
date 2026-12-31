---
title: 表达能力示例
description: 用公开 Program、Medium 和可配置的原生会话运行协作规则。
section: 开发指南
order: 8
---

通过这些示例，检查自己的协作规则能否放进 Program 和 Medium。确定性运行器涵盖单成员基线、被动 Board、Legion、Git 编译器协作、Agensh 交接、ScaleMAS、委派研究和 Agent Teams。[实现章节](../architecture/33-expressiveness-examples.md)说明具体行为和证据范围。

**从源码运行脚本。** 使用 Linux、Git 和 Node.js 22.19 或更新版本。进程适配器还需要 Python 3 与 Linux pidfd 支持。脚本示例不需要模型账户。

```sh
npm ci --ignore-scripts
npm run build
npm run examples:expressiveness
npm run test:focus -- 'test/cutover/expressiveness/*.test.ts'
```

**核对安装后的候选包。** 在已经构建的仓库中打包一次，保存归档摘要，再到空白消费目录运行相同示例。这些命令不会发布包。使用与待评审修订对应的归档，历史稳定包的接口可能不同。

```sh
(
  set -e
  archive_dir="$(mktemp -d)"
  npm run pack:release -- "$archive_dir" --skip-build
  sha256sum "$archive_dir"/*.tgz
  consumer="$(mktemp -d)"
  cd "$consumer"
  npm install --prefix "$PWD" --offline --omit=dev --ignore-scripts --no-audit --no-fund "$archive_dir"/*.tgz
  node node_modules/@anyswarm/core/dist/examples/swarm-program/expressiveness/index.js
)
```

每份摘要分别给出执行状态、资源释放、Run 结果和记录核验。Board 在检查业务结果后主动停止，所以结果是 `cancelled`。记录一致只核对记录中的约束，代码正确性和有效协作还需要各自的证据。

**在负责规则的位置修改。** Program 决定初始成员、授权、续轮和换人。Medium 或已有外部系统决定领域状态如何变化。Agent 指令说明目标和可用操作，部署配置提供 Profile 与资源限制。

| 示例 | 可以改写的规则 |
| --- | --- |
| Board | 成员自己决定何时读、发布什么，不需要订阅。 |
| Legion | 运行控制在成员结束一轮后给它续轮，最后只发一次 final。 |
| Git 编译器 | 成员用 Git 认领，保留同伴提交，集成并释放任务锁。 |
| Agensh | 保留重叠意向，由成员协商，新身份从公共成果接手。 |
| ScaleMAS | 发布、检索、访问、引用理由和排序都由知识 Medium 实现。 |
| Research | Lead 在限定委派模板内增员，等待时让出执行槽，再读取助手的发现。只有已绑定调查权限的成员才能接收资料。 |
| Agent Teams | 任务 Medium 检查依赖和所有权，邮箱支持成员直接通信。真实会话示例在状态变化后才给空闲队友续轮。 |

认领诊断在三个 Medium 定义下发送相同工作负载。允许重叠时首次认领成功四人，互斥时一人，前置条件未满足时零人。前置就绪后只能有一个所有人。Core 提供可信调用者、请求身份和提交检查，`claim` 的含义由作者定义。

**把两个自定义操作接入原生会话。** 在已安装待评审归档的空白消费目录中，将下列代码保存为 `native-board.mjs`。通过 `ANYSWARM_CODEX_BINARY`、`ANYSWARM_MODEL`、`ANYSWARM_EFFORT`、`ANYSWARM_MODEL_BASE_URL` 和 `ANYSWARM_MODEL_API_KEY` 选择绝对路径的原生 Codex 可执行文件及自己的模型路由。不要使用重写状态目录的包装脚本。基础 URL 以 `/v1` 结尾。运行会使用该账户，可能产生费用。

宿主只投影已声明的两个 Board 操作。原生客户端还可能提供自带的辅助工具。仅工具模式要求 Codex 使用只读策略并关闭 shell。Host 提供作者身份，每次调用重新检查当前授权。Controller 等原生回合结束后检查业务状态，最后还要求在已提交写入之后确实收到一次成功的读取结果。

```js
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineSwarm, createHost, openRecord } from '@anyswarm/core';
import { localWorktree, sessionProfile } from '@anyswarm/core/sessions';

const required = name => {
  if (!process.env[name]) throw Error('Set ' + name);
  return process.env[name];
};
const directory = await mkdtemp(join(tmpdir(), 'anyswarm-board-'));
const events = [];
const profile = sessionProfile({
  environment: localWorktree({ root: join(directory, 'leases') }),
  settings: {
    backend: 'codex', binary: required('ANYSWARM_CODEX_BINARY'),
    model: required('ANYSWARM_MODEL'), effort: required('ANYSWARM_EFFORT'),
    baseUrl: required('ANYSWARM_MODEL_BASE_URL'), apiKey: required('ANYSWARM_MODEL_API_KEY'),
    workspace: 'tools-only', instructions: 'Call board_write with text hello. Then call board_read. End after reading your entry.',
  },
  tools: [
    { name: 'board_write', description: 'Publish text as the current member.',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
      target: { medium: 'board', topic: 'state', op: 'write' } },
    { name: 'board_read', description: 'Read current board entries.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      target: { medium: 'board', topic: 'state', op: 'read' } },
  ],
  observe: event => events.push(event),
});
const board = {
  manifest: { write: { topic: 'state', effect: 'write' }, read: { topic: 'state', effect: 'read' } },
  run(tx, action) {
    const entries = tx.get('entries') ?? [];
    if (action.op === 'read') return entries;
    if (typeof action.input?.text !== 'string' || !action.input.text || action.input.text.length > 4096)
      throw Error('INVALID');
    const entry = { author: action.subject, text: action.input.text };
    tx.put('entries', [...entries, entry]);
    return entry;
  },
};
const id = requestId => ({ requestId });
let member, medium;
const program = defineSwarm({
  name: 'native-board',
  async setup(s) {
    medium = await s.mount('board', { adapter: 'board', ownership: 'owned', config: {} }, id('board'));
    member = await s.spawn({ name: 'reader-writer', profile: 'peer' }, id('member'));
    await s.bind(member, medium, [{ topic: 'state', ops: ['read', 'write'] }], { requestId: 'rights', ifVersion: 0 });
    await s.activate(member, 'Publish hello, then read it before finishing.', id('start'));
  },
  async controller(c) {
    const { cursor } = await c.snapshot();
    for await (const fact of c.watch(c.run, { after: cursor, signal: c.signal })) {
      if (fact.kind === 'activation.failed') throw Error('Native turn failed');
      if (fact.kind !== 'activation.settled') continue;
      const { value } = await c.invoke(medium, 'read', {}, id('check'));
      if (value.length !== 1 || value[0].author !== member.id || value[0].text !== 'hello') throw Error('Wrong board result');
      await c.finish({ published: 1 }, id('done'));
      return;
    }
  },
});
const host = createHost({ managed: { board }, profiles: { peer: profile } });
const handle = await host.start(program, null, {
  maxMembers: 1, maxConcurrent: 1, maxActivations: 1, maxQueue: 1,
  maxSubscriptions: 0, maxRedeliveries: 0, turnMs: 120000, deadlineMs: 180000,
}, id('run'));
try {
  const report = await handle.result();
  const bytes = await handle.exportRecord();
  await writeFile('native-record.json', bytes, { flag: 'wx', mode: 0o600 });
  const write = events.findIndex(e => e.type === 'result' && e.ok && e.effect === 'committed');
  const read = events.findIndex((e, i) => i > write && e.type === 'call' && e.name === 'board_read');
  const delivered = events.some((e, i) => i > read && e.type === 'result' && e.ok &&
    e.id === events[read]?.id && Array.isArray(e.value) && e.value.some(entry => entry.author === member.id && entry.text === 'hello'));
  if (report.outcome !== 'completed' || write < 0 || read < 0 || !delivered) throw Error('Missing native read-after-write');
  console.log({ outcome: report.outcome, execution: report.execution, resources: report.resources,
    verification: openRecord(bytes).verify().verdict });
} finally {
  await handle.stop(id('close'));
  const report = await handle.result();
  if (report.execution === 'stopped' && report.resources === 'released') await rm(directory, { recursive: true });
}

```

执行 `node native-board.mjs`，再运行 `./node_modules/.bin/anyswarm verify native-record.json`。记录保留在私有位置。再次运行时使用新的输出文件名或空白目录。代码只在执行停止且资源释放后删除私有租约目录，未决状态需要保留并核对。

**分别选择后端和执行环境。** `sessionProfile` 提供 Executor，`environment` 提供 Provider 并执行原生命令。在部署配置里指定 `backend`、`model`、`effort` 以及对应客户端入口。不存在自动后端回退。

| 后端 | 部署依赖 | 会话模式 |
| --- | --- | --- |
| `codex` | `binary` 中的原生可执行文件绝对路径 | 仅工具或可写 |
| `pi` | `module` 中已安装的 Pi SDK 入口 | 仅工具或可写 |
| `dsh` | `binary` 中对应的 DSH 可执行文件 | 仅工具或可写 |
| `freehand` | `binary` 中对应的 FreeHand 可执行文件 | 可写，通过 ACP MCP 桥使用已声明操作 |

这些客户端是显式部署依赖，Core 不会安装它们。当前 FreeHand 适配器使用原生 shell 访问受限 MCP 桥，会拒绝仅工具模式。切换后端时同步选择匹配的可执行文件或模块，切到 DSH 或 FreeHand 时不能继续沿用 Codex 二进制配置。

Agensh 示例逐条保存记录。需要更早的公共信息时，把返回的 `older` 作为 `before` 传给 `context_inspect`。需要更早的私信时，将首条消息的 `id` 作为 `before` 传给 `context_inbox`，直到返回空数组。首页始终显示最近的交接记录。

`localWorktree({ root })` 给可信本地进程创建私有目录。提供 `repository` 和可选的 `revision` 后使用 Git worktree，它本身不提供操作系统隔离。更换执行位置时，可使用带有已准备不可变镜像与内部网络的 `dockerEnvironment`，或带有服务地址、镜像和出口限制的 `openSandboxEnvironment`。从同一 SDK 归档构建包含 Worker、Relay 和所选原生客户端的镜像。宿主在执行前检查 Relay 协议版本 2，并通过递增的序号拒绝迟到的执行和停止请求。每个远端成员拥有独立资源，工作区跨回合保留。先停止写者，收集产物，再确认释放。具体范围见[部署手册](../architecture/35-execution-environments.md)。

**按实际证据解读结果。** 默认运行器用脚本决定每一步，并主动安排部分冲突。断言通过支持的是给定规模下的机制。真实模型实验还需要原生会话、实际调用与回传、同伴成果的已接收版本、使用该成果的后续动作、独立业务检查及清理。没有发生的事件标为未观察到。原生会话不支持 Host 自动持久恢复后的计费请求重放。正式实验的资源与证据记录遵循[实验流程](../workflows/experiment.md)。

ProgramBench 长任务的[独立评测器](../architecture/36-expressiveness-verification.md)单独收集基准测试，排除成员自测。报告分别列出完整评分、业务检查和同伴成果采用证据。评测器修订后，保留原始判定，逐字节核对封存的源码归档，再单独报告离线复评结果。

## 核验参考架构的行为

在已构建的 Linux 仓库中使用 Node 24，按[参考对照指南](../../benchmarks/fidelity/README.md)复核。
前面的缩小版任务仍可独立运行。例如旧版独立 Board 循环在回合结束后立即续轮，
新增的 Legion 团队等计时器到期或出现符合规则的唤醒，四个私有工作区向同一条 main 分支发布。

```sh
npm run fidelity -- list --check-spec docs/designs/swarm-program/M1.5.md
npm run fidelity -- doctor --offline
npm run test:focus -- 'test/cutover/fidelity/*.test.ts'
```

以上检查无需模型凭据。[参考程序](../../examples/swarm-program/expressiveness/reference)把业务规则、
工具和角色配置与部署分开。可按[实现手册](../architecture/37-reference-fidelity.md)选择对照层次。
全量核验还需要指定版本的上游依赖和本机真实服务。真实实验计划另列，生成计划不会发起推理。

[参考检查](../architecture/37-reference-fidelity.md)也覆盖失败路径。补位前先核对
具体回合和旧成员停止回执。投递不确定时保留未确认的邮件，单独核对接收方请求。
对照审阅过的来源验收 Lead 实际交付的答案。ScaleMAS 和 Research 都在受管事务提交
后发布草稿。这些检查使用受控回复，不能据此推断模型表现。
