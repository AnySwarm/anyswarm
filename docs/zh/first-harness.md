---
title: 搭建你的第一个 SDK Harness
description: 安装固定版本的 AnySwarm，运行双 Agent 交接，在终端回复问题，并验证文件与清理回执。
section: 动手实战
order: 9
---

发布 Agent 从工作区读取发布编号，然后询问发布渠道。你在终端选择渠道，交付 Agent 通过 Service 领取编号并生成交付文件。先准备[快速上手中的 Linux 依赖](quickstart.md#前置要求)。Node.js 需为 22.19 或更高版本并带 npm。模型端点需支持流式响应与工具调用。

## 1. 选择 SDK 版本

本教程使用 [AnySwarm v0.5.2](latest.md#v052) 提供的 `anyswarm run`。请从下文安装的同一个 SDK 包复制示例。

## 2. 安装并连接

在空目录中把 SDK 作为普通项目依赖安装，并执行该依赖提供的 CLI。全局安装 AnySwarm 是可选的。

```bash
npm init -y
npm install @anyswarm/core@0.5.2
```

新建本地 OpenSandbox 时，先按[快速上手](quickstart.md#2-准备-opensandbox-与-worker)安装支持的 Pi，再运行 `./node_modules/.bin/anyswarm setup --mode local --backend pi`。使用已有部署时，[配置其 endpoint、鉴权、回调和 Worker 镜像](sandbox.md)，再运行 `./node_modules/.bin/anyswarm setup --mode existing` 和 `./node_modules/.bin/anyswarm doctor --mode existing --smoke`。

等待 `"infrastructure": "ready"` 和 `"ok": true`。受控自检会验证 Worker 启动、Service、Gateway、文件、导出和删除。示例在同一环境中用 `resolveSandboxConnection()` 读取连接。需要构建镜像时，项目实际导入的 SDK 使用自身包内材料。

## 3. 配置模型

提供支持工具调用的流式 Responses 端点。Pi 也可使用流式 Chat Completions。使用匹配的 URL，并设置 `ANYSWARM_MODEL_PROTOCOL=chat-completions`。端点无需认证时可省略 Token。

```bash
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
read -rsp 'Model API token: ' ANYSWARM_MODEL_TOKEN && export ANYSWARM_MODEL_TOKEN && printf '\n'
```

### 编写并运行标准 Harness

从已安装的 SDK 复制 TypeScript 源码，安装后的 CLI 可以直接运行。

```bash
sdk=node_modules/@anyswarm/core
example="$sdk"/examples/first-harness
cp "$example"/{harness.ts,session.ts,handoff.ts,config.ts} .
```

`harness.ts` 默认导出一个 `Harness`，包含 `apiVersion: 1`、`id: 'first-harness'` 和 `run(context)`。[仓库当前版本](../../examples/first-harness/harness.ts)使用新版 Service 注册 API，配套的是从该源码构建的候选包。

Harness 负责两个 Profile 和 Handoff Service。发布者在 Sandbox 里读取唯一编号，将编号和问题发布到 Service。公共 `runInput` 等待发布者的排他回合。Harness 核对 Service 认证过的发布者，再将 Agent 身份和 Run 的取消信号交给 `context.askUser`。写作者用自己的权限读取同一个编号，按你的回答生成 `delivery.txt`。Harness 在 Sandbox 里核对文件，要求导出，再核对 Host 导出的字节。Session 管理提问身份、回答准入、观察和最终 Run 报告。

`session.ts` 在当前进程内调用 SDK，读取终端答案，再调用 `respond`。这是固定版本 0.5.2 可以直接运行的 TypeScript 路径。可选的前台命令则提前提供渠道。

```bash
mkdir -p input
./node_modules/.bin/anyswarm run ./session.ts ./input 'Prepare a release handoff.'
```

也可选择单次前台运行，提前提供渠道：

```bash
ANYSWARM_FIRST_CHANNEL=beta-east ./node_modules/.bin/anyswarm run ./harness.ts --cwd ./input --prompt 'Prepare a release handoff.'
```

使用独立的输入目录，避免采集示例依赖和 Run 输出。SDK Session 会提示输入频道，例如 `beta-east`，并输出最终 JSON 报告。单次前台命令从 `ANYSWARM_FIRST_CHANNEL` 读取频道；连接终端时显示进度，重定向标准输出时生成最终 JSON。成功时会看到 `outcome: "completed"`、`acceptance.status: "verified"`、`export.status: "complete"` 和 `cleanup.status: "complete"`。按验收回执找到文件，比较 `channel=` 行及 SHA‑256。完整 Host 报告位于同次 Run 的 `reportPath`。

**RPC 版本边界：**公开 npm 0.5.2 的 `session.ts --rpc` 会为子 Harness 选择尚不存在的编译后 JavaScript 文件，不能直接运行刚复制的 TypeScript 示例。请使用上面的 SDK Session 路径。编译后的示例支持 RPC；能回答问题的 JSONL 客户端使用 `--mode rpc --interaction questions` 并按 `questionId` 作答，前台模式不接受 `--interaction questions`。[#360](https://github.com/AnySwarm/anyswarm/issues/360) 的尚未发布源码候选修复了直接运行 TypeScript 的 RPC 路径，并在前台终端摘要中显示业务返回值。

## 4. 排错与扩展

本示例未设置 `outputRoot`，默认记录根目录为 `${XDG_STATE_HOME:-$HOME/.local/state}/anyswarm/runs`，不会自动生成项目内的 `./runs`。Runtime 写入记录后，用已安装的项目内 Viewer 打开：

```bash
./node_modules/.bin/anyswarm trace --root "${XDG_STATE_HOME:-$HOME/.local/state}/anyswarm/runs"
```

SDK Session 可用 `outputRoot` 指定其他根目录，前台 Harness 命令则使用 `--output-dir`；私有临时目录回退也可能改变位置。此时使用实际打印的回放命令，或把结果中 `reportPath` 所在的目录传给 `--root`。npm 0.5.2 中，已受理但在创建 Runtime 前失败的 Run 仍可能保存 `project-run.json`，Viewer 尚不能发现它，请直接读取报告文件。尚未发布的 #360 如何展示这种报告和自动更新列表，见 [Trace Viewer](trace-viewer.md)。

- 在 Agent 内运行 `swarm service invoke handoff publish --help`，查看授权操作的 Schema。CLI 还会显示必填字段，并在可以推导合法示例时生成调用命令。先输入数字编号，再改成 12 字符编号。收到 `SERVICE_INPUT_INVALID` 和 `request_outcome: not_executed` 时，适配器尚未执行。结果未知时，用相同请求 ID 和参数查询或重试。修正参数后用新的请求 ID。参见 [Service](services.md)。
- 在可写工作区内写文件。临时文件可放工作区的临时子目录，收集前删除。镜像可能限制 `/tmp`。大输入先提供短摘要、选定文件或行范围。已知上游实际上下文限制时，设置 `ANYSWARM_CONTEXT_WINDOW`。高级诊断可使用 Runtime Trace 查看上游报告的输入与输出 token 数。上游没提供的数据按 `unknown` 处理。
- 在 Trace Viewer 中选中已记录的 Runtime ID。在失败摘要取角色、阶段、错误码、Agent 和请求 ID，用 ID 查该 Runtime 目录的 `evidence.jsonl` 和 `service-calls.jsonl`。回合结束后仍需检查业务产物。遇到 pending 或 unknown 清理状态时，先查看关闭回执，再处置 Run 目录。
- SDK 的 `runInput` 用于由应用保留输入权的空闲 Agent。不同 Agent 可以并行。helper 先订阅再发送，要求受理且回合成功，在结束、出错、取消或超时后释放订阅。受理或执行状态不明时，通过 `runtime.get` 检查，关闭 Runtime 或明确核对原请求后再复用 Agent。取消等待只影响 Host，Worker 可继续执行。参见 [Runtime](runtime.md) 的 `interrupt` 和 `close`。

可继续阅读[基于源码的并行 Swarm 教程](build-your-harness.md)，加入并行研究和汇总。
