---
title: 操作 Run
description: 操作 Run · AnySwarm Program SDK
section: 开发指南
order: 5
---

通过 `createHost(options)` 与 `start(program, input, limits, request)` 启动。新操作使用新请求 ID，重试时沿用同一 ID 和参数。一个 Host 的多个 Run 共享准备与清理容量。每个 Run 的 Activation 限额独立。

用 `snapshot(agent)` 取得当前轮引用。显式启用 `externalControl` 后，`interrupt(agent, activation, request)` 只中断指定一轮，`stopAgent(agent, request)` 退役成员。pending 回执不能证明停止。外部输入另行授权。选择持久化前请核对[恢复限制](../architecture/30-swarm-program.md#eligibility-and-ownership)。

重复使用中断请求 ID 会重放原回执。上次尝试已经返回但结果不确定时，可对同一活动轮次使用新 ID 再试。宿主立即收回本轮权限，中断与停止写入者共享 `maxCleaning` 名额。中断父轮次会取消仍在排队的子成员分配。
