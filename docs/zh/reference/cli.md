---
title: 命令行
description: 命令行 · AnySwarm Program SDK
section: 开发指南
order: 13
---

受信任的 ESM 模块需要默认导出 Program，具名导出 `options` 和 `limits`。使用 `node_modules` 外可直接擦除类型的 TypeScript，或先编译到 JS。标准输出保留给 JSON 摘要。`--record` 只新建私有文件。恢复需要原有持久化配置、版本和目录，Run 引用在持久模式写入标准错误。已终止的恢复不会生成新的验证结果。`verify` 只有记录一致才返回 0。

```text
anyswarm run <module> [--input <JSON>] [--request-id <id>] [--record <new-file>]
anyswarm recover <module> --run <id> [--request-id <id>]
anyswarm inspect <record.json>
anyswarm verify <record.json>
```

报告缺少 `execution`、`resources`、`artifacts` 或 `unresolved` 时，无法通过 `verify`。证据缺失会得到 `inconclusive`，有确凿矛盾时得到 `violated`。两种情况的退出码都是 1。
