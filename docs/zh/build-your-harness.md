---
title: 构建并行 Swarm Harness
description: 三名研究成员检查真实仓库并互评带源码依据的发现，再交给汇总成员导出 report.md。
section: TUTORIALS
order: 10
---

第二个 SDK 教学在[第一个 Harness](first-harness.md) 上增加并行工作和互评。三名研究成员检查真实仓库的独立副本，把发现发布到宿主 Board，再互相 Review；第四个 Agent 将结果汇总为 `report.md`。整个团队共享一个 Runtime，运行中不提问。

## 安装完整源码工程

**修订后的教程需要当前源码候选包，不能使用稳定版 `0.5.2`。** 按[第一个 Harness 的安装步骤](first-harness.md#1-选择匹配的源码包)构建并安装匹配包，准备 Worker 与模型连接。新的 eject 目标、配置与证据检查属于该候选包。

```bash
anyswarm eject parallel-swarm --dir ./my-harness
cd ./my-harness
npm install
```

导出包含 [Harness](../../examples/parallel-swarm/harness.ts)、[配置](../../examples/parallel-swarm/config.ts)、[Board](../../examples/parallel-swarm/board.ts)、[Service adapter](../../examples/parallel-swarm/board-service.ts)、[报告检查](../../examples/parallel-swarm/report.ts)、[README](../../examples/parallel-swarm/README.md)和[作者 AGENTS.md](../../examples/parallel-swarm/AGENTS.md)。生成的工程 manifest 固定使用随附准确 SDK 归档。单文件下载对应本站源码构建，不构成独立依赖安装。

## 对自己的仓库提出问题

沿用前一课的模型环境，或设置 `ANYSWARM_MODEL_URL`、`ANYSWARM_MODEL_ID` 和需要的 `ANYSWARM_MODEL_TOKEN`。配置继承 setup 保存的连接、执行器与镜像，默认使用 Responses；Pi 还支持 Chat Completions，Codex 要求 Responses 和显式支持的模型 ID。

```bash
npm start -- --cwd /absolute/path/to/your-repository \
  --prompt '为这个仓库准备工程交接：找出入口、配置、主要数据流和已有测试。引用源码路径与行号，区分已确定事实、推断和仍需检查的项目。' \
  --output-dir ./runs
npm exec -- anyswarm trace --root ./runs
```

使用实际关心的问题，例如计划修改配置加载方式时，会涉及哪些模块和测试。不要求已知缺陷、人工 fixture 或现成 Git diff。`--cwd` 选择初始捕获文件；研究成员使用只读私有副本，汇总成员在自己的副本中写文件。宿主只导出要求的报告，不把这些修改应用到输入目录。

`--config ./my-config.ts` 提供完整显式配置，否则 Harness 使用自己的 `config.ts`。通用 `ANYSWARM_*` 模型/执行器设置优先于 `ANYSWARM_PARALLEL_SWARM_*`。默认每次输入等待上限为 120 秒，关闭上限为 60 秒；这些是限制，不是时长或费用承诺。

如果自定义 Responses 端点返回推理条目，并且你设置了 `ANYSWARM_CONTEXT_WINDOW`，请在 `config.ts` 或显式配置中把 `models.default.capabilities.reasoning` 设为 `true`。默认能力配置将其设为 `false`，执行器在后续请求携带推理历史时，网关可能返回 `unsupported_responses_request`。[模型配置](../../examples/parallel-swarm/README.md#configuration-and-budgets)

## 两轮工作与一次汇总

| 阶段 | Agent 工作 | 宿主检查 |
| --- | --- | --- |
| 初步研究 | 三位成员检查不同方面，发布带源码依据的发现。 | 每位成员都有第一轮贡献；宿主鉴权作者，并用捕获输入核对路径、行号范围和精确摘录。 |
| 同伴互评 | 原成员读取其他人的发现，发布新的 Review。 | 每位成员增加第二轮贡献，引用另一位作者的第一轮发现；已有发布或只引用自己不算通过。 |
| 汇总 | 研究成员停止，汇总成员读取 Board 并写 `report.md`。 | 必需导出可读 UTF-8、非空、不超过 1 MiB；输入中原有且未经修改的 `report.md` 不能通过。 |

轮次与作者身份由 Board 管理，Agent 不能覆盖。每轮中不同 Agent 并行执行，Harness 等待所有必需贡献后再推进。`runInput` 在有界回合内保留该 Agent 的输入权。取消、执行不确定、导出和清理分别保留结果。

## 准确理解结果

最终 `artifacts` 中 `kind: "report"` 项给出真正的导出路径。`result.detail.board` 和导出的 Board Service 状态保留作者、轮次、引文与源码摘录。原始关闭回执保留在 `cleanup.receipt`。

`acceptance.status: "verified"` 只涵盖成员贡献、跨作者互评、Board 源码引用与报告导出。**`acceptance.semanticCorrectness` 仍为 `"not-run"`。** 摘录匹配不能证明结论由它支持。宿主不运行仓库测试，也不将报告中每条引用逐一对照 Board 验证；采用建议前应阅读报告、分歧和待确认项。

贡献检查失败时不进入汇总。确认缺失或错误的报告字节属于业务验收失败；无法确认的收集保持 pending。报告已导出并验证后，清理也可能仍 pending。仓库契约测试使用受控答复与传输，真实模型表现需要另外记录。

<span id="coding-agent-prompt"></span>

## 复制给 Claude Code / Codex / Cursor 的 Prompt

这段 Prompt 与仓库 README 的作者要求一致，指向导出工程内的使用者指南与安装类型，不使用 AnySwarm 的维护者说明。

```text
请帮我把 AnySwarm 改成适合业务的工作流。先确认已安装的源码候选包支持 `anyswarm eject parallel-swarm --dir ./my-harness`，不要假定稳定版 0.5.2 已支持这个目标。若 ./my-harness 不存在，先导出工程。阅读 ./my-harness/AGENTS.md、README.md 和已安装 @anyswarm/core 类型。业务目标、输入目录和验收标准缺失时先询问我。使用公开 SDK 修改导出 Harness，让团队共享一个 Runtime，各 Agent 使用私有工作区，并通过宿主 Service 共享状态。明确产物导出、证据检查、超时与清理。运行可用的本地检查，说明如何运行以及这些检查验证了什么、没有验证什么。不要覆盖我的源码项目，也不要未经我批准启动付费模型运行。
```

继续阅读 [Services](services.md) 了解共享状态与权限、[Runtime](runtime.md) 了解执行与清理，或从[示例目录](harnesses/index.md)选择其他协作机制。
