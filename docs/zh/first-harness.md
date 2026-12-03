---
title: 搭建第一个 SDK Harness
description: 无问答运行双 Agent Service 交接并核验导出字节，再显式选择 SDK 或 RPC 问答协议。
section: TUTORIALS
order: 9
---

Publisher 读取唯一引用，通过宿主 Service 交给 Writer；Writer 获取相同引用并生成 `delivery.txt`。宿主核对已鉴权的发布者，以及导出前后的精确字节。默认运行使用渠道 `preview`，全程不提问。

## 1. 选择匹配的源码包

**修订后的本教程使用当前源码候选包。** 稳定版 `0.5.2` 包含较早示例，不提供新的 `first-harness` eject 目标及使用者作者指南。按[快速上手的源码安装步骤](quickstart.md#从源码构建并安装main)构建并安装候选包，打包前先检出包含这些教程文件的版本。尚未合并的候选应使用对应已审阅分支或提交，不要假定 `main` 已包含它。保留提交号与归档哈希。不要将这些源码与更旧的 SDK 混用。

可从本站对应源码构建获取[示例 README](../../examples/first-harness/README.md)、[作者 AGENTS.md](../../examples/first-harness/AGENTS.md)、[Harness](../../examples/first-harness/harness.ts)、[配置](../../examples/first-harness/config.ts)、[Handoff Service](../../examples/first-harness/handoff.ts)、[问答客户端](../../examples/first-harness/session.ts)、[TypeScript 配置](../../examples/first-harness/tsconfig.json)和[输入说明](../../examples/first-harness/input/README.md)。Eject 会生成工程 manifest 并带上准确 SDK 归档；单独下载源码文件不会安装依赖。

## 2. 安装与连接

安装匹配的候选 CLI 后，导出完整工程到新目录：

```bash
anyswarm eject first-harness --dir ./first-harness
cd ./first-harness
npm install
```

按[快速上手](quickstart.md#2-准备-opensandbox-与-worker)准备 Docker/OpenSandbox 与支持的执行器。使用工程自己的 CLI，让 SDK 与 Worker 构建材料一致：

```bash
npm exec -- anyswarm setup
```

示例读取保存的连接、执行器选择与 Worker 镜像。显式 `--config` 使用你提供的配置，否则读取 `config.ts`。`ANYSWARM_EXECUTOR` 可以覆盖保存的执行器选择。配置实际模型端点：

```bash
export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
export ANYSWARM_MODEL_TOKEN='<your-api-key>'
```

选择执行器支持的模型。Pi 还可通过 `ANYSWARM_MODEL_PROTOCOL=chat-completions` 使用流式 Chat Completions 端点；Codex 要求 Responses。setup 的受控 smoke 验证 Runtime 集成，不验证这些提供方凭据。

## 3. 无问答运行交接

```bash
npm start -- --cwd ./input --prompt 'Prepare a release handoff.' --output-dir ./runs
npm exec -- anyswarm trace --root ./runs
```

导出工程包含 `input/`，让输入捕获与依赖目录、Run 输出分开。默认渠道为 `preview`；设置 `ANYSWARM_FIRST_CHANNEL=beta-east` 可更换无交互渠道。

Harness 创建一个 Runtime、Publisher/Writer 两种 Profile 和 Handoff Service。`runInput` 等待回合期间由宿主保留对应 Agent 的输入权。Service 记录已鉴权的发布者，Writer 获准获取引用。宿主检查 `delivery.txt` 中的引用和渠道，请求必需导出，再核对导出后的字节。默认路径不启用客户端提问能力。

分别检查 `outcome`、`acceptance`、`export` 与 `cleanup`。完整成功结果包含 `acceptance.status: "verified"`、`export.status: "complete"` 和 `cleanup.status: "complete"`；验收回执指出实际文件与 SHA-256。它核验交接和精确字节，不代表开放式研究结论正确。内容检查成功也不能将 pending 的导出或清理改写成完成。

## 4. 显式选择 SDK 或 RPC 问答

同一个 Harness 支持显式问答客户端。`session.ts` 开启该能力，监听问题，并使用 `questionId` 提交终端答案。学习协议时运行：

```bash
# 进程内 SDK 客户端
npm exec -- anyswarm run ./session.ts ./input 'Prepare a release handoff.'

# JSONL RPC 客户端
npm exec -- anyswarm run ./session.ts --rpc ./input 'Prepare a release handoff.'
```

这两种客户端询问渠道，例如 `beta-east`，导出字节必须反映该答案。直接 foreground 运行 `harness.ts` 不通过添加 questions 参数进入交互；JSONL 问答传输明确使用 RPC。见 [RPC 与 CLI 参考](reference/cli.md)和进阶 [harness-session 源码示例](../../examples/harness-session/README.md)。

本教程对应的源码包可通过两个客户端直接运行四个 TypeScript 文件。使用稳定版 0.5.2 时，复制的源码可直接走进程内 SDK 客户端，或者先编译示例再运行 RPC。

终端会显示一次最终业务结果。直接启动 Viewer 时默认查看标准 Harness 状态目录。如果 Run 选择其他输出目录，请使用打印的回放命令或传入报告所在目录。当前源码的 Viewer 也能打开 Runtime 启动失败后保存的 Harness 报告。

## 5. 扩展工作流

修改 Profile、权限或验收前，先读导出的作者指南。共享状态放在 Service 中，校验调用者身份，宿主检查独立于 Agent 自报成功。为回合与关闭设置时限，失败时也保留导出与清理证据。

继续学习[并行 Swarm](build-your-harness.md)：三个研究成员检查真实仓库、互评发现，再把共享看板交给汇总成员。
