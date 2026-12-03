---
title: 发行版本
description: 安装当前 AnySwarm SDK 和 CLI，查看发行说明。
section: RELEASES
order: 15
---

## v0.5.1

v0.5.1 加入流式终端、Code、Personal、AutoResearch 和 macOS 原生 setup。平台要求与验证进度见 [v0.5.1 更新日志](changelog.md#v051)。

用 npm 全局安装 CLI，随后检查版本。

```sh
npm install -g @anyswarm/core@0.5.1
anyswarm --version
```

[快速上手](quickstart.md#1-安装-anyswarm)也说明了如何从 [v0.5.1 GitHub Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.5.1) 安装托管版 CLI。

要把 SDK 加到项目依赖中，请在项目目录执行以下命令。

```sh
npm install @anyswarm/core@0.5.1
```

SDK 的导入方式和项目内 CLI 用法见[安装 SDK](reference/api.md#安装-sdk)。

## v0.5.0

v0.5.0 是 `@anyswarm/core` 的首个正式版本。该版本的变更见 [v0.5.0 更新日志](changelog.md#v050)。

此前的发行版使用不同的 npm 包名。源码和发行归档可在 [GitHub Release 历史](https://github.com/AnySwarm/anyswarm/releases) 查阅。
