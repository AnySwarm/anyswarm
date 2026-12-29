---
title: 读取 Program 记录
description: 读取 Program 记录 · AnySwarm Program SDK
section: 开发指南
order: 10
---

网站上方的回放来自历史版本。当前使用 `anyswarm inspect record.json` 和 `anyswarm verify record.json`。在线观察使用 `readOnly(handle).snapshot()` 与 `watch`，离线检查使用 `openRecord(bytes).history()` 和 `verify()`。记录有缺口时可能无法判断。结构一致不代表模型回答正确。参见[快速上手](quickstart.md)。

## 核对准备失败

通过本地 [Run 句柄](swarm-program.md) 查看可用的 `report.problem` 和 `report.inventory`，按操作核对回收结果。轨迹缺口可能使诊断信息不完整。Git 提交等外部效果应保留独立证据。

写入回复丢失时，在实时报告的 `operations` 中按成员、代次和回合定位，再调用 `run.lookup({ operationId })` 和 `run.reconcile()`。实时报告保留至多 256 个已结束操作及待处理项。`operationCount` 按实际尝试计数。`pendingDeliveries` 列出应用邮箱仍保留预留记录的接收回合。完整轨迹可以记录被中断的接收者。派发成功不能证明已消费。查询服务配置见[成员配置](agents.md)。
