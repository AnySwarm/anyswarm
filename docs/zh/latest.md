---
title: 最新版本 (v0.3.0)
description: murm v0.3.0 核心更新——OpenSandbox SDK 1.2.1 与 Kubernetes 支持、统一 HarnessSession 接口、按 Agent 会话控制与可选持久化恢复。
section: 版本与更新
order: 15
badge: v0.3.0
---

**`murm v0.3.0`**（发布日期：**2026-11-29**）聚焦于**更轻量的部署体验、统一的 Harness 编写与会话接口、精细的 Agent 会话控制，以及面向长任务的持久化恢复能力**。

| 发布项 | 说明与链接 |
| --- | --- |
| **版本号** | `v0.3.0`（完整历次变更见[更新日志](changelog.md)） |
| **沙箱后端** | OpenSandbox 官方 SDK `1.2.1`（本机 Docker · 远程服务 · Kubernetes · 自定义 `SandboxProvider`） |
| **Worker 协议** | `murm-core-v2`（默认支持 Pi `1.3.0`/`1.4.0`、Codex `0.172.0` 与镜像内自定义执行器） |
| **完整入门** | [快速上手](quickstart.md) · [搭建第一个 SDK Harness](first-harness.md) |

## v0.3.0 核心更新

### 1. OpenSandbox SDK 1.2.1、统一回调入口与 Kubernetes 部署

- **官方 SDK 统一接入**：本机与远程 OpenSandbox 统一通过 OpenSandbox SDK 1.2.1 通信，`murm setup` 会将连接配置与凭据自动写入仅当前用户可读写的本地配置，并由 `setup`、`doctor` 与内置 Harness 共享解析。
- **单一回调地址（`connection.publicUrl`）**：每个 Runtime 现通过一个统一回调地址同时提供 Service Bridge（`/bridge`）与 Model Gateway（`/model/<alias>`），原生保留反向代理路径前缀，告别过去两套回调 URL 与 `{port}` 模板。
- **自定义沙箱与 Kubernetes 模板**：支持通过 `createSandbox({ provider })` 接入自定义 `SandboxProvider`，并新增版本锁定的 [OpenSandbox Kubernetes 部署指南](../../deploy/opensandbox-kubernetes/README.md) 以及 `egressMode: 'dns+nft'` 包级出站白名单支持。

### 2. 统一的 `Harness` 作者接口与 `HarnessSession`

- **一套定义，三种运行方式**：从 `@luna-shi/murm` 根入口导出标准 `Harness` 与 `HarnessContext` 接口，同一份自定义 Harness 模块可同时用于进程内 SDK（`createHarnessSession`）、前台 CLI（`murm --harness`）与跨进程 JSONL RPC（`HarnessRpcClient`）。
- **交互式问答与运行时控制**：支持通过 `--lifetime interactive` 维持多轮交互、通过 `--interaction questions` 与 `context.askUser()` 向终端或客户端发起提问，并支持在运行中按成员查询或控制底层会话。
- **独立示例与配套教程**：五个内置 Harness 示例均可脱离主仓库，在各自目录安装 `@luna-shi/murm` 独立构建与启动；新增[搭建第一个 SDK Harness](first-harness.md) 实战指南，完整演示双 Agent 交接、终端交互与产物校验。

### 3. 按 Agent 粒度的会话控制与自动压缩策略

- **`runtime.session` 控制面**：原生 Pi Worker 开放 `configure`、`compact`、`abortRetry`、`clearQueue`、`getState`、`getStats` 与 `getMessages` 接口，支持精细查询与管理单个 Agent 的会话状态。
- **结构化上下文注入**：通过 `runtime.send()` 显式指定 `append`、`nextTurn`、`steer` 或 `followUp` 投递策略，按需补充上下文而不打乱既有对话节奏。
- **自动压缩拦截钩子（`hooks.beforeCompact`）**：可在 `createRuntime()` 中注册策略钩子，在触发指定次数的自动上下文压缩前主动叫停 Agent 并执行正常归档收尾（详见 [Agent 与 Profile](agents.md#6-会话控制与结构化上下文)）。

### 4. 可选持久化恢复与 `murm recover`

- **中断后接管运行**：在 `createRuntime()` 中显式开启 `persistence` 后，控制进程意外退出时可在同一台未重启的 Linux 宿主机上通过 `recoverRuntime()` 接管未完成的运行，并经 `restoreService` 重建运行中动态注册的 Service。
- **纯清理恢复命令**：新增 `murm recover --run-dir <dir> --config <module>`，只接管清理权限并执行 `close()`，确认归档与沙箱清理完成后返回退出码 `0`。
- **可观测事件链路**：Worker 采用带游标的长轮询事件推送，并新增 `runtime.probeWorkerEvent()` 用于端到端测量鉴权事件链路耗时，不消耗模型额度（详见 [Runtime 持久化恢复](runtime.md#6-持久化恢复与-kubernetes)）。

### 5. 更灵活的执行器、模型协议与大目录传输

- **扩展执行器与模型协议**：Runtime 现支持镜像内自定义执行器适配器与多版本 Pi 选择；Pi 新增流式 **Chat Completions** 协议支持，宿主机也支持接入自定义可信模型传输层。
- **更稳健的大目录与安装体验**：项目文件导入、同步与导出支持分阶段预算配置与磁盘分块传输；CLI 安装器在全局 npm 目录不可写时自动回退至 `$HOME/.local`，新增 `murm --version` 与基于 Schema 的 `swarm service invoke ... --help` 参数示例提示。

## 从 v0.2.0 升级（破坏性变更）

> 如果你仍需维护旧的 `v0.2.0` 环境，请参阅 [v0.2.0 发行页](https://github.com/LuNa-shi/murm/releases/tag/v0.2.0) 与 [v0.2.0 宿主机指南](https://github.com/LuNa-shi/murm/blob/v0.2.0/docs/zh/quickstart.md)。

- **移除内置 `local-docker` 与共享挂载**：不再内置依赖宿主机 Landlock ABI 5+ / rootful `sudo` 的 `local-docker` 模式、精确字节/inode 磁盘配额以及宿主机实时共享目录挂载。跨 Agent 文件交换请使用 `runtime.files` 或共享 Service，精确 IP/端口出站白名单请使用 OpenSandbox `dns+nft`。
- **Worker 协议升级至 `murm-core-v2`**：升级控制端时请同步更新 Worker 镜像（或运行 `murm setup` 重新拉取/构建），旧版 Worker 镜像会在握手阶段直接报错提示版本不匹配。
- **配置项迁移**：`createSandbox()` 推荐使用 `endpoint` 替代旧别名 `lifecycleBaseUrl`；`createRuntime()` 推荐使用单一 `connection.publicUrl` 替代旧版双回调 URL 与 `{port}` 模板（详见 [Sandbox 迁移说明](sandbox.md#4-资源与旧配置迁移)）。
- **Service 调用前缀与评测入口**：启动提示统一使用 `swarm service invoke <service> <operation>`（TaskPool 保留快捷命令）；固定编制 Lead-Worker 评测与 FATE 基准入口迁移至源码构建目录 `dist/benchmarks/`。

完整历次版本记录请查看 **[更新日志](changelog.md)**，功能回放演示请查看 **[Trace Viewer 观测与调试](trace-viewer.md)**。
