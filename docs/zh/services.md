---
title: Medium 语义
description: Medium 语义 · AnySwarm Program SDK
section: 开发指南
order: 6
---

按顺序传播变化可用 `m1.stream`。自定义 `ManagedDefinition` 在一个主题的本地同步事务中读写键值，至多追加一条同主题变化。只有追加并提交后才触发订阅。事务中不能调用远端服务。

外部系统使用 `AttachedMedium` 或 [HTTP 适配器](../../src/http/index.ts)。外部写入可能未验证或结果未知。关闭连接不能撤销已发出的请求。外部端点也不能直接享受本地日志的有序订阅语义。

HTTP 请求的大小限制包含宿主附加的元数据。本地超限会返回 `FULL`，不会发送请求或产生待核对写入。请求发出后丢失回复，效果仍然未知。自定义适配器可在可选的同步 `validate` 方法中做无副作用的本地校验。
