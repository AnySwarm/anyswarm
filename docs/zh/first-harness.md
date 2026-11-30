---
title: 搭建你的第一个 SDK Harness
description: 安装固定版本的 AnySwarm，运行双 Agent 交接，在终端回复问题，并验证文件与清理回执。
section: 动手实战
order: 9
---

发布 Agent 从工作区读取发布编号，然后询问发布渠道。你在终端选择渠道，交付 Agent 通过 Service 领取编号并生成交付文件。先准备[快速上手中的 Linux 依赖](quickstart.md#前置要求)。Node.js 需为 22.19 或更高版本并带 npm。模型端点需支持流式响应与工具调用。

## 1. 选择 SDK 归档

### v0.4.0 发行归档

发布后，在新目录下载并校验固定的 v0.4.0 SDK 归档。此前发行版请查阅[对应版本的指南](latest.md#从-v030-迁移)。

```bash
mkdir -p "$HOME/anyswarm-first-harness" && cd "$HOME/anyswarm-first-harness"
curl -fLO https://github.com/AnySwarm/anyswarm/releases/download/v0.4.0/luna-shi-anyswarm-0.4.0.tgz
curl -fLO https://github.com/AnySwarm/anyswarm/releases/download/v0.4.0/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
export ANYSWARM_SDK_ARCHIVE="$PWD/luna-shi-anyswarm-0.4.0.tgz"
```

### 使用与本文配套的候选包

从候选包提供方获取固定 tarball 和校验和。将 `ANYSWARM_SDK_ARCHIVE` 设为 tarball 的绝对路径，核对校验和，在一个空目录里执行后续步骤。开发中的候选包可能沿用上个包版本，请同时记录归档的 SHA-256。若手上是源码，参考[源码安装路径](quickstart.md)自行打包。

## 2. 安装并连接

全局 CLI 和项目依赖使用同一个归档。

```bash
npm install -g --prefix "$HOME/.local" --ignore-scripts "$ANYSWARM_SDK_ARCHIVE"
export PATH="$HOME/.local/bin:$PATH"
command -v anyswarm
anyswarm --version
set -o pipefail
anyswarm setup | tee setup.json
```

等待 `"infrastructure": "ready"` 和 `"ok": true`。运行 Harness 时使用同一环境。v0.4.0 的 `setup.json` 的 `connection` 给出 Lifecycle、回调地址和 Worker 标签。示例在同一环境调用 `resolveSandboxConnection()`，读取本机私有密钥或已有服务的环境凭据。使用自定义 Worker 时，在两个命令中都保留 `ANYSWARM_WORKER_IMAGE`。使用自定义本地端口时，设置 `ANYSWARM_LIFECYCLE_URL` 并执行 `anyswarm setup --mode local`。

宿主连到 Lifecycle 并启动真实 Worker。Worker 经通告地址连接 Bridge 和 Model Gateway。**宿主**访问你后面设置的实际模型上游。setup 的冒烟检查使用受控上游，通过时会报告基础设施检查和临时 Sandbox 删除结果。

### 从错误的 Lifecycle 地址恢复

v0.4.0 可执行以下只读预检，再用原环境重试。第一行的赋值只对当前命令生效。

```bash
ANYSWARM_LIFECYCLE_URL=http://127.0.0.1:1/v1 anyswarm doctor
anyswarm doctor
```

第一次应在 `provider.health` 报错并指出配置入口。第二次应通过。用 `anyswarm doctor --smoke` 重跑 Worker 和回调检查。镜像和 Docker 故障见[快速上手](quickstart.md)。

## 3. 搭建项目

先在保存示例的目录安装固定归档，再设置模型端点、模型 ID 和凭据。上游无需凭据时可省略 token。候选包的 Pi Worker 还支持 `ANYSWARM_MODEL_PROTOCOL=chat-completions`，对应流式 `/v1/chat/completions`。

```bash
npm init -y
npm pkg set type=module
npm install --ignore-scripts "$ANYSWARM_SDK_ARCHIVE"
npm install --save-dev typescript @types/node
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
read -rsp 'Model API token: ' ANYSWARM_MODEL_TOKEN && export ANYSWARM_MODEL_TOKEN && printf '\n'
```

### 编写并运行标准 Harness

保存 [harness.ts](../../examples/first-harness/harness.ts)、[session.ts](../../examples/first-harness/session.ts)、[handoff.ts](../../examples/first-harness/handoff.ts)、[config.ts](../../examples/first-harness/config.ts) 和 [tsconfig.json](../../examples/first-harness/tsconfig.json)。`harness.ts` 默认导出一个 `Harness`，包含 `apiVersion: 1`、`id: 'first-harness'` 和 `run(context)`。

Harness 负责两个 Profile 和 Handoff Service。发布者在 Sandbox 里读取唯一编号，将编号和问题发布到 Service。公共 `runInput` 等待发布者的排他回合。Harness 核对 Service 认证过的发布者，再将 Agent 身份和 Run 的取消信号交给 `context.askUser`。写作者用自己的权限读取同一个编号，按你的回答生成 `delivery.txt`。Harness 在 Sandbox 里核对文件，要求导出，再核对 Host 导出的字节。Session 管理提问身份、回答准入、观察和最终 Run 报告。

`session.ts` 读取终端答案，调用 `respond`。编译后，通过 SDK、RPC 和显式前台运行同一份定义。

```bash
./node_modules/.bin/tsc
mkdir -p input
node dist/session.js ./input 'Prepare a release handoff.'
node dist/session.js --rpc ./input 'Prepare a release handoff.'
ANYSWARM_FIRST_CHANNEL=beta-east anyswarm --harness ./dist/harness.js --cwd ./input --prompt 'Prepare a release handoff.'
```

使用独立的输入目录，避免采集示例依赖和 Run 输出。前两条命令会提示输入频道，例如 `beta-east`。单次前台命令从 `ANYSWARM_FIRST_CHANNEL` 读取频道并输出最终 JSON。JSONL 客户端也可以用 `--interaction questions` 启动显式前台并按 `questionId` 作答。成功时会看到 `outcome: "completed"`、`acceptance.status: "verified"`、`export.status: "complete"` 和 `cleanup.status: "complete"`。按验收回执找到文件，比较 `channel=` 行及 SHA‑256。完整 Host 报告位于同次 Run 的 `reportPath`。

## 4. 排错与扩展

- 在 Agent 内运行 `swarm service invoke handoff publish --help`，查看授权操作的 Schema。v0.4.0 还会显示必填字段，并在可以推导合法示例时生成调用命令。先输入数字编号，再改成 12 字符编号。收到 `SERVICE_INPUT_INVALID` 和 `request_outcome: not_executed` 时，适配器尚未执行。结果未知时，用相同请求 ID 和参数查询或重试。修正参数后用新的请求 ID。参见 [Service](services.md)。
- 在可写工作区内写文件。临时文件可放工作区的临时子目录，收集前删除。镜像可能限制 `/tmp`。大输入先提供短摘要、选定文件或行范围。已知上游实际上下文限制时，设置 `ANYSWARM_CONTEXT_WINDOW`。高级诊断可使用 Runtime Trace 查看上游报告的输入与输出 token 数。上游没提供的数据按 `unknown` 处理。
- 运行 `anyswarm trace --root ./runs` 并选中 Runtime ID。在失败摘要取角色、阶段、错误码、Agent 和请求 ID，用 ID 查该运行目录的 `evidence.jsonl` 和 `service-calls.jsonl`。回合结束后仍需检查业务产物。遇到 pending 或 unknown 清理状态时，先查看关闭回执，再处置运行目录。
- 候选 SDK 的 `runInput` 用于由应用保留输入权的空闲 Agent。不同 Agent 可以并行。helper 先订阅再发送，要求受理且回合成功，在结束、出错、取消或超时后释放订阅。受理或执行状态不明时，通过 `runtime.get` 检查，关闭 Runtime 或明确核对原请求后再复用 Agent。取消等待只影响 Host，Worker 可继续执行。参见 [Runtime](runtime.md) 的 `interrupt` 和 `close`。

可继续阅读[基于源码的并行 Swarm 教程](build-your-harness.md)，加入并行研究和汇总。
