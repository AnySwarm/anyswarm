---
title: 发行版本
description: 安装当前 AnySwarm SDK 和 CLI，查看发行说明。
section: RELEASES
order: 15
---

## v0.7.0

v0.7.0 引入本地 Codex 和 Pi 成员。当前用法见[本地执行参考](reference/cli.md#在当前会话里调用-freeswarm)。默认用本地 Codex，也可指定 Pi。支持运行中扩容、消息广播及独立工作树。详见[更新日志](changelog.md#v070)。

```sh
npm install -g @anyswarm/core@0.7.0
anyswarm --version
```

当前本地工作流直接使用 CLI。使用 SDK 时在项目内执行 `npm install @anyswarm/core@0.7.0`。原 Harness 工作流不需要迁移。新建的本地会话可直接修改项目并使用模型额度。

## v0.6.1

本补丁版本新增 Trace Viewer Canvas 2D 密度视图与通用 Services 桑基图页签，将本地 Worker Docker 构建超时上限提升至 30 分钟，并同步了重构后的中英文文档与 Coding Agent 安装指南。详见 [v0.6.1 更新日志](changelog.md#v061)。使用 npm 安装：

```sh
npm install -g @anyswarm/core@0.6.1
anyswarm --version
```

在项目目录中安装 SDK：

```sh
npm install @anyswarm/core@0.6.1
```

## v0.6.0

这一版提供可编辑的 Harness 源码导出、运行中及已保存 Trace 的改进，以及 Node 26 的 TypeScript 支持。详见 [v0.6.0 更新日志](changelog.md#v060)。版本在公开 npm registry 可用后，运行以下命令：

```sh
npm install -g @anyswarm/core@0.6.0
anyswarm --version
```

在项目目录中安装 SDK：

```sh
npm install @anyswarm/core@0.6.0
```

验证发布前的候选包时，按[源码安装说明](quickstart.md#从源码构建并安装main)操作。

## v0.5.2

v0.5.2 统一使用 npm 安装和升级。直接运行 `anyswarm` 会显示快速上手。单次 Harness 运行会显示进度和用于打开浏览器 Trace 的命令。迁移说明见 [v0.5.2 更新日志](changelog.md#v052)。

用 npm 全局安装 CLI，随后检查版本。

```sh
npm install -g @anyswarm/core@0.5.2
anyswarm --version
```

[v0.5.2 GitHub Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.5.2) 也提供 npm 归档。

要把 SDK 加到项目依赖中，请在项目目录执行以下命令。

```sh
npm install @anyswarm/core@0.5.2
```

SDK 的导入方式和项目内 CLI 用法见[安装 SDK](reference/api.md#安装-sdk)。

## v0.5.1

上一版的 CLI 和平台支持见 [v0.5.1 更新日志](changelog.md#v051)。

## v0.5.0

v0.5.0 是 `@anyswarm/core` 的首个正式版本。该版本的变更见 [v0.5.0 更新日志](changelog.md#v050)。

此前的发行版使用不同的 npm 包名。源码和发行归档可在 [GitHub Release 历史](https://github.com/AnySwarm/anyswarm/releases) 查阅。
