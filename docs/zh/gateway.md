---
title: 模型请求准入
description: 模型请求准入 · AnySwarm Program SDK
section: 开发指南
order: 9
---

共享 `createModelGateway` 池限制通过其 `executor` 发起的请求和预算。结果不明会占用容量，等待核对。读取 `pool.view` 不影响业务进度。池只在单进程内有效，无法统计其他池、CLI 模型和直接请求。详见[准入和故障处理](../architecture/30-swarm-program.md#m3-shared-model-admission)。
