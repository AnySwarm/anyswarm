---
title: 修改第一个 Program
description: 修改第一个 Program · AnySwarm Program SDK
section: 开发指南
order: 4
---

打开[完整程序](../../examples/swarm-program/cli.ts)。默认导出的 Program 组装团队。具名导出 `options` 提供事务与读者行为，`limits` 定义资源上限。加载器统一调用 Host。

1. 把 `readers` 改成四人，仍给两个名额。汇总事务会等到四个不同身份提交。
2. 撤掉一个读者的订阅权限。创建订阅会失败，初始化失败前不会派发任何一轮工作。
3. 阅读[委托和监控示例](../../examples/swarm-program/patterns.ts)。只有指定成员可按模板创建直接子级。任务内容通过 Medium 传递。

完整讲解见 [Program 开发指南](swarm-program.md)。
