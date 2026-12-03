# AutoResearch 需求

用户配置目标、可信评测和总预算后，团队自动研究、评测、选择候选并收尾。单次命令显示运行阶段和清理结果。Trace 提供认领方向、候选、train 反馈、消息、复核和回执，可在运行中查看，结束后回放。SDK 和 RPC 客户端可以向成员发送建议、中断当前轮次或停止成员。

FrontierCS-2 demo 固定 `7e48965c7cef2a567c2669c8e2f10b06386289c9` 的 `binary_fuse_filter` 和该版本的 Pumpkin。团队至少四名平级 AnySwarm Worker，同一次 Run 使用真实 `kimi_proxy/k3`，没有统一 Lead。成员自行认领研究方向、交流和选择沿用的成果。Harness 管理资源、共享预算与可信评测。demo 的研究窗口为 12 分钟，官方 train 额度为 8 次，记录模型请求数但不限制次数。官方 train 公开反馈进入看板，final 结果只写入用户记录。

参照[快速上手](README.md)准备并运行。

验收从候选包开始。独立 reference 完成无模型 train/final。实际 demo 从干净 starter 开始，保存四路真实 K3 活动重叠的证据、至少一次可关联到具体候选的同行复核或采用，以及 Worker 候选、官方 train、最终保存、final 和资源回收的关联记录。记录全队的资源、模型用量与费用。未知回执和待清理资源保留可核对的标识。官方零分作为求解结果记录。

研究范围以 [#337](https://github.com/AnySwarm/anyswarm/issues/337) 和随后确认的四成员、Agensh 式扁平协作、实时 Trace 为准。宿主入口遵循 [#351](https://github.com/AnySwarm/anyswarm/issues/351)。
