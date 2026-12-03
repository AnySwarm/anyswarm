# AutoResearch 需求

用户配置目标、可信评测和总预算后，团队自动研究、评测、选择候选并收尾。流式终端显示认领方向、提交候选和 train 反馈，支持向单个成员发送建议、中断当前轮次和停止成员。实时 Trace 提供消息、复核、候选沿用和回执，结束后可回放。

FrontierCS-2 demo 固定 `7e48965c7cef2a567c2669c8e2f10b06386289c9` 的 `binary_fuse_filter` 和该版本的 Pumpkin。团队至少四名平级 AnySwarm Worker，同一次 Run 使用真实 `kimi_proxy/k3`，没有统一 Lead。成员自行认领研究方向、交流和选择沿用的成果。Harness 管理资源、共享预算与可信评测。demo 的研究窗口为 12 分钟，官方 train 额度为 8 次，记录模型请求数但不限制次数。官方 train 公开反馈进入看板，final 结果只写入用户记录。

```sh
anyswarm -u autoresearch --cmd /prepare
anyswarm -u autoresearch --cmd "/demo frontiercs2"
anyswarm -u autoresearch --config ./research.ts "研究目标"
anyswarm eject autoresearch --dir ./my-research
```

验收从候选包开始。独立 reference 完成无模型 train/final。实际 demo 从干净 starter 开始，保存四路真实 K3 活动重叠的证据、至少一次可关联到具体候选的同行复核或采用，以及 Worker 候选、官方 train、最终保存、final 和资源回收的关联记录。记录全队的资源、模型用量与费用。未知回执和待清理资源保留可核对的标识。官方零分作为求解结果记录。

在交互入口 `anyswarm -u autoresearch` 也可输入 `/prepare` 和 `/demo frontiercs2`。

范围以 [#337](https://github.com/AnySwarm/anyswarm/issues/337) 和随后确认的四成员、Agensh 式扁平协作、实时 Trace 为准。终端交互遵循 [#344](https://github.com/AnySwarm/anyswarm/issues/344)。
