---
title: AutoResearch
description: 独立 Peer 协作研究、共享补丁互评，并使用可配置的模型与预算完成 FrontierCS-2 官方评测。
section: APPLICATIONS
order: 9
---

AutoResearch 是基于同一套 SDK 构建的有限研究应用。平级 Peer 在独立 Sandbox 中选择方向、提出 Patch，并查看和 Review 其他成员的候选。宿主负责共享 research Service、预算和 Evaluator。见[应用 README](../../examples/autoresearch/README.md)与[实现手册](../architecture/28-autoresearch.md)。

## 应用交付什么

输入包括目标工程、研究目标、评分方向、预算与可信评测代码。Peer 获得工作副本，通过研究 Service 共享候选发现。宿主在评测前冻结候选，评测结果绑定到具体候选身份，而不是接受 Agent 自报的分数。

结果保留候选作者与哈希、Review、已受理的训练评测、候选选择、最终评测与清理状态。用 `anyswarm trace --root ./runs` 关联检查这些记录。有效但低分的候选、无效候选和没有候选的 Run 是不同结果；Review 意见也不等于 Evaluator 结果。

## 运行 FrontierCS-2 官方任务

随附案例使用固定版本的 `binary_fuse_filter`。需要包含 [#359](https://github.com/AnySwarm/anyswarm/pull/359) 的 AnySwarm 构建、Linux x86-64 宿主、Git LFS、Python 3、启用 containerd 镜像存储的 Docker Engine 和 Buildx，以及启用 `dns+nft` 出站约束且完成鉴权的 OpenSandbox。先为选定的执行器准备 Worker，再配置支持的模型。[安装与后端要求](../../examples/autoresearch/README.md#1-install-and-choose-your-backend)

```bash
anyswarm eject autoresearch --dir ./research-demo
cd ./research-demo
npm install
# 配置自己的模型凭证，按需编辑 frontiercs2-config.ts。
npm exec -- anyswarm run ./prepare-demo.ts --config ./frontiercs2-config.ts --check
npm exec -- anyswarm run ./prepare-demo.ts --config ./frontiercs2-config.ts
npm run start -- --config ./frontiercs2-config.ts \
  --prompt 'Run the FrontierCS-2 task.' --output-dir ./runs
```

模板提供两名 Peer、12 分钟共享工作窗口、4 次 train 受理和全队最多 128 次新模型请求。`--check` 检查依赖、路由和资源容量，模型推理由实际运行触发。准备阶段构建官方评测镜像并运行独立的无模型 reference。[资源与参考评测要求](../../examples/autoresearch/README.md#3-check-and-prepare)

其他项目可提供 `ResearchConfiguration` 和可信的 `train`、`final` 回调。候选代码在 Evaluator 自有的隔离环境中运行，基线材料和评分规则由宿主独立确定。[自定义工程与评测器](../../examples/autoresearch/README.md#use-your-own-project-and-evaluator)

## 已记录的验收证据

- 本机四 Peer 使用 GPT-6.1 Sol，独立 final **53.071242 / strict PASS**。记录绑定了候选字节、官方 train 和 final 载荷，并确认资源清理。[四 Peer 证据](https://github.com/AnySwarm/anyswarm/pull/359#issuecomment-7383137655)
- 本机两 Peer 使用 GPT-6.1 Sol，得到合法的独立 final，分数 **51.564952**，官方参考比较为 **strict FAIL**。记录包含跨 Peer 互评、派生候选，以及 Runtime 和 Evaluator 各自的清理。[两 Peer 证据](https://github.com/AnySwarm/anyswarm/pull/359#issuecomment-7384158140)
- 全新 Debian VM 完成安装和官方镜像构建，并进入官方 reference 评测。QEMU-TCG 环境中的 train 和 final 均触及限时。[VM 证据](https://github.com/AnySwarm/anyswarm/pull/359#issuecomment-7384227687)

官网的 `release-notes` 测试素材用于展示 Trace 操作。研究成绩来自上面单独链接的真实运行。如需先用较少依赖了解 SDK，可阅读[第一个 Harness](first-harness.md)或[并行 Swarm](build-your-harness.md)。
