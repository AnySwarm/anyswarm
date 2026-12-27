---
title: 读取 Program 记录
description: 读取 Program 记录 · AnySwarm Program SDK
section: 开发指南
order: 10
---

网站上方的回放来自历史版本。当前使用 `anyswarm inspect record.json` 和 `anyswarm verify record.json`。在线观察使用 `readOnly(handle).snapshot()` 与 `watch`，离线检查使用 `openRecord(bytes).history()` 和 `verify()`。记录有缺口时可能无法判断。结构一致不代表模型回答正确。参见[快速上手](quickstart.md)。
