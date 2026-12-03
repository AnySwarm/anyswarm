---
title: AutoResearch
description: 独立 Peer 研究、共享 Patch Review 与可信评测；当前 FrontierCS-2 要求以及待实现的轻量配置。
section: APPLICATIONS
order: 9
---

AutoResearch 是基于同一套 SDK 构建的有限研究应用。平级 Peer 在独立 Sandbox 中选择方向、提出 Patch，并查看和 Review 其他成员的候选。宿主负责共享 research Service、预算和 Evaluator。见[应用 README](../../examples/autoresearch/README.md)与[实现手册](../architecture/28-autoresearch.md)。

## 应用交付什么

输入包括目标工程、研究目标、评分方向、预算与可信评测代码。Peer 获得工作副本，通过研究 Service 共享候选发现。宿主在评测前冻结候选，评测结果绑定到具体候选身份，而不是接受 Agent 自报的分数。

结果保留候选作者与哈希、Review、已受理的训练评测、候选选择、最终评测与清理状态。用 `anyswarm trace --root ./runs` 关联检查这些记录。有效但低分的候选、无效候选和没有候选的 Run 是不同结果；Review 意见也不等于 Evaluator 结果。

## 当前准备路径：FrontierCS-2

随附准备流程面向固定版本的 FrontierCS-2 `binary_fuse_filter` 任务。这是重型集成，不是 CLI 首跑教程。需要 Linux x86-64、Git LFS、Python 3、本地 Docker、启用 `dns+nft` 出站约束且已鉴权的 OpenSandbox、兼容 Pi Worker，以及配置好的 Kimi K3 Responses 路由。

使用彼此匹配的源码与包版本，按照[完整准备说明](../../examples/autoresearch/README.md#frontiercs-2-quickstart)运行：

```bash
anyswarm eject autoresearch --dir ./research-demo
cd ./research-demo
npm install
npm exec -- anyswarm run ./prepare-demo.ts
npm run start -- --config ./frontiercs2-config.ts \
  --prompt 'Run the prepared FrontierCS-2 task.' --output-dir ./runs
```

准备过程检查环境、获取固定材料、验证 Pumpkin 发行包、构建镜像并执行不调用模型的参考评测。路由连通和参考评测不能证明模型推理成功。随附 smoke 配置使用四个 K3 Peer、十二分钟工作窗口与八次训练评测受理；这是应用预算，不是成功成绩或 benchmark 的总允许次数。首次镜像构建可能需要数分钟。

其他项目需按 [Run your own project](../../examples/autoresearch/README.md#run-your-own-project) 提供 `ResearchConfiguration` 以及可信 `train`/`final` 回调。候选代码在 Evaluator 自有的隔离环境中运行，基线材料和评分规则由宿主独立于 Agent 修改控制。

## 证据与当前状态

[实现手册](../architecture/28-autoresearch.md) 说明当前流程与证据文件。历史运行必须连同原始源码版本、模型、目标和 Evaluator 阅读，不能自动视为最新包的验收。本页不发布新的 benchmark 成绩。 [历史 Sol 集成记录](https://github.com/AnySwarm/anyswarm/pull/342#issuecomment-7367739060) 记载了较早运行，不属于当前包验收。官网 `release-notes` Trace 测试素材与 AutoResearch 无关，也不构成研究证据。

普通支持模型配合本地目录即可运行的轻量配置、完整端到端验收和更新的公开研究证据，仍由 [#337](https://github.com/AnySwarm/anyswarm/issues/337) 推进。本页不为这些待办提供虚构的新命令或预设。想先用较少准备理解 SDK，可阅读[第一个 Harness](first-harness.md)或[并行 Swarm](build-your-harness.md)。
