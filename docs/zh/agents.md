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

在开发版 [Swarm Program API](swarm-program.md) 中，调用 `spawn` 时可指定 `use: [board.only("read")]`。宿主会核对配置中的授权上限。工作区名称只能选择部署方定义的环境与执行器组合，不能传入文件系统路径。

当前开发版用 schema 描述原生工具输入。SDK 会检查对象根类型和实际授权。嵌套的 JSON Schema 规则尚未自动执行，请在受管处理器内校验必填字段、额外键和值。
