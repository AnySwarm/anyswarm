---
title: Agent、Profile 与 Codex
description: Agent、Profile 与 Codex · AnySwarm Program SDK
section: 开发指南
order: 7
---

每个角色对应一个 Provider 和 Executor。可信脚本可以直接调用本轮 AgentPort，受监督的进程用逐行 JSON 请求工具。[Codex 多轮适配](../../examples/swarm-program/codex.ts) 为各成员恢复独立只读线程，把答案写入预先授权的目标。它使用部署者配置的模型账户，可能产生费用。

隔离、产物与计费边界见[部署说明](../architecture/31-program-cutover.md)。

双审阅示例会分页汇总每位审阅者的回复。单页上限为 64 KiB。如果 `hasMore` 为真，把 `through` 作为下一页的 `after` 游标，并使用新的请求 ID。

[原生会话](expressiveness.md)允许成员在自己的回合中调用授权操作并使用返回值。可以独立选择 Codex、Pi、DSH 或 FreeHand、模型路由和执行环境。已有只读 Codex 适配器仍按约定写回最终输出。

## 限制成员工具

在开发版 [Swarm Program API](swarm-program.md) 中，调用 `spawn` 时可指定 `use: [board.only("read")]`。宿主会核对配置中的授权上限。工作区名称只能选择部署方准备的项目或环境与执行器组合，不能传入文件系统路径。

新的受管声明和 MCP 工具会校验对象、嵌套属性、必填键、布尔型 additionalProperties、带 items 的数组及基本类型。准备阶段拒绝未知的 schema 关键字。已有路由适配器保持自己的校验逻辑。Profile 可指定需要会话级或客户端级回执。原生会话能证明会话握手。需要客户端级回执时，执行器必须明确支持。

## 接入 Python Judge

在可信的 Node 24 项目中安装开发包和可选的 MCP 客户端。将示例保存为 `judge.mjs`，对已有的 Streamable HTTP 服务执行 `JUDGE_URL=http://127.0.0.1:8000/mcp node judge.mjs`。这里假设只读工具 `check` 接收字符串字段 `text`，返回结构化内容或一条 JSON 文本。请按自己服务的声明调整参数。

```sh
npm install @modelcontextprotocol/sdk@1.32.3
```

```js
import { mcp, startSwarm } from '@anyswarm/core';
import { localProvider, scriptExecutor } from '@anyswarm/core/adapters';

const judge = await mcp(process.env.JUDGE_URL, { check: 'read' });
const peer = {
  provider: localProvider(),
  externalControl: true,
  executor: scriptExecutor(async port => {
    const [{ medium }] = await port.bindings();
    const result = await port.invoke(medium, 'check', { text: port.self.id }, { requestId: 'check' });
    console.log(result.value);
  }),
};
let members;
const run = await startSwarm(
  { profiles: { peer }, timeout: '1m', until: 'initial-turns' },
  async s => {
    members = await s.spawn({ name: 'peer', count: 4, profile: 'peer', use: [judge], prompt: null });
  },
);
await run.ready();
const report = await run.result();
console.log(report.outcome, report.resources, report.operations);
```

若需要独立目录，在启动前从 `@anyswarm/core/process` 导入 `directoryProvider` 并设置 `peer.provider = directoryProvider({ root: absolutePrivateRoot })`。使用全新绝对路径，权限 0700。每人会得到独立租约，脚本仍在宿主进程内执行。若要在独立原生进程里操作 Git 工作副本，可从 `@anyswarm/core/sessions` 导入 `localWorktree({ root, repository, revision })`，作为 `sessionProfile` 的环境。Docker 和 OpenSandbox 见[执行环境](expressiveness.md)。

要让一人离开后其他人继续，请省略 `until`，准备成功后调用 `await run.stopAgent(members[0])` 并检查停止凭证。核对其余结果后调用 `await run.stop()`。Judge 服务保持在线。固定批次中途停人不能算全员成功。

写入服务使用 `await mcp(url, { submit: 'write' }, { status: 'status' })`，调用 `submit` 时使用稳定的请求 ID。服务必须持久化 MCP 元数据 `anyswarm/operationId`。操作员专用查询工具接收 `{ operationId }`，返回相同 ID、非空 `receiptRef` 和 `state: 'confirmed'`、`effect: 'committed'`，或 `rejected` 与 `not_committed` 的组合。服务不支持时省略 status。回收后在 `report.operations` 中按成员和回合定位，调用 `await run.lookup({ operationId })`。用 `await run.reconcile()` 复查未决操作。仍未知时保留身份，重发可能造成重复效果。策略和查询表保存在本进程内。

首次工具连接失败后，下一次独立调用可以重新建连。系统不会自动重发失败的写入。状态回复可省略 `target`。若提供该字段，Run、种类、Medium ID 和代次必须与原调用一致。本轮核对超时后，迟到的回复无法覆盖下一次核对的结论。处理未决操作前请查看最新报告。

## 在本地共享文件

租约目录、托管存储和源目录使用互不重叠的绝对路径。配置原生会话 settings，把 worker 注册到 profiles。逐个审核导入的相对文件名和内容，省略 seed 即可从空目录开始。

```ts
import { localWorktree, prepareWorkspace, sessionProfile } from '@anyswarm/core/sessions';

const project = await prepareWorkspace({
  kind: 'managed', root: dataRoot,
  seed: { directory: repoRoot, files: approvedFiles },
});
const worker = sessionProfile({
  environment: localWorktree({ root: leaseRoot }), settings, workspaces: { project },
});
// Inside the Program
await s.spawn({ profile: 'worker', name: 'peer', count: 4, workspace: 'project', prompt: goal });
```

保存 project.id，下次用 `prepareWorkspace({ kind: 'managed', root: dataRoot, id })` 重开。即使没有成员，Host 也可直接编辑 project.directory。若要直接改动可信工作树（含未提交文件），可选 `{ kind: 'borrowed', directory: repoRoot }`。写入立即影响用户文件。同一 UID 的独立 HOME 不构成安全隔离。省略 workspace 保留私有项目，原生工具权限独立配置。并发写入可能冲突，不会自动唤醒其他成员。检查 inventory.projects，先对 pending 资源执行 reconcile。释放计算资源后项目仍保留，停止单个成员不能证明整棵树稳定，也不会恢复已销毁的进程。

## 用 Docker 运行同一个 Program

[四成员示例与镜像构建步骤](../../examples/swarm-program/workspace/README.md)演示了共享项目和首名成员退场后的补员流程。托管项目可以保持 Program 不变。从 `@anyswarm/core/sessions` 导入 `dockerEnvironment`，改用 `environment: dockerEnvironment({ root: leaseRoot, managedRoot: dataRoot, image })`，并指定镜像内的会话命令。

仅支持同机 Linux Docker 默认 Unix 套接字，宿主和容器命令用户的 UID、GID 均为 1000。租约目录与托管根目录分开，使用带新版 relay 的镜像。每个容器仅将共享数据挂载到 /project，HOME、/tmp 和 /workspace 互相独立。不要把凭据、Git 管理目录放进共享树。并发写入可能冲突。成员全部退出后 Host 仍可读写 project.directory，数据保留不会恢复已销毁的进程。确认资源已释放且没有新 Run 后，再备份并按 ID 删除目标项目。借用目录仅支持本地进程，OpenSandbox 仍使用私有项目。

共享项目中的内置 Pi 会话会替换请求文本中的项目目录、私有 HOME、操作系统账户主目录和客户端安装目录前缀。Shell 工具仍可能主动读取其他信息。使用敏感工作树之前，还应检查其他原生客户端自行添加的上下文。

借用已识别的托管项目目录时仍使用原写入锁。共享 DSH、FreeHand 和 Codex 会话使用显式 Responses 路由时，工作进程在客户端组装每次请求后替换已知的项目目录和主目录前缀，包括工具回复和恢复的历史消息。文件操作仍使用真实目录。Codex 和 ACP 子进程继承成员的临时目录。清理未完成时，先用 reconcile 重试，再启动下一次运行。

长命令需要用当前 SDK 重建 Docker relay 镜像。心跳保持静默任务的连接，不延长截止时间。容器退出后，Host 会核对归属和终止状态再回收。若创建前发现网络缺失，清理完成后可修正配置并启动新 Run。仍有未确认资源时请保留登记目录。


本地已登录 Codex 通过受信任本地 Environment 的 `localCodexProfile` 使用：引用已有账户、核验真实 sandbox、拒绝审批，不向 Docker 转发凭据。[后台指南](live-swarm.md)说明模型选择与共享 UID 边界。
