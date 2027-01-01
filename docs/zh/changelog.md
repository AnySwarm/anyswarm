---
title: 更新日志
description: '@anyswarm/core 的版本发布记录，涵盖尚未发布的变更和历次发行版。'
section: 版本与更新
order: 16
---

本页同步记录 **AnySwarm**（`@anyswarm/core`）的历次重要变更，与仓库根目录的 [`CHANGELOG.md`](../../CHANGELOG.md) 保持一致。当前安装命令见[发行版本](latest.md)。

## 尚未发布

## v0.8.0

- **不兼容变更**。将 Runtime 和 Harness 应用迁移到统一的 Program Host。可定义策略与媒介、限制激活、核对未决操作并验证离线记录。参阅[安装与迁移](latest.md)。
- 共享借用或托管项目，支持符合条件的同机 Linux Docker 环境。可通过 CLI 与 MCP 重新连接、修订目标，替换写入者前核对退出证据。
- macOS 仅支持签名的独立 Codex，限根目录文本工具，写入需显式授权。UTF-8 上限 64 KiB，内容断言比较全文，不提供 Shell。

- 运行离线 [AutoResearch 迁移示例](../../examples/swarm-program/autoresearch-migration/README.md)，按 Record 核对四次调用与最终追加。C52 最终得分仍未知。示例不调用模型或官方评测器。
- Linux Codex 可显式选择已配置的 Gateway 提供方。使用独立账户、固定客户端与回环 Responses 服务时，可选用 Host 指定的项目边界限制 Shell 访问。
- 并发初始化数据库时限时重试，启动期间分别保留每个关闭请求的回执。显式中断已确认时，即使执行器在中止过程中报错，结果仍为已取消。停止未确认时控制回执保持待定，已知结果予以保留。

## v0.7.0

- 成员启动失败后仍跟踪资源回收。取消沙箱准备，标记无法连接的控制器、中断的轮次与 Orca 新开的会话。

- 用当前对话或 CLI 启动 FreeSwarm，运行中可追加成员、广播需求、定向发消息和中断。Codex 与 Pi 支持共享工作目录或独立 Git 工作树，关闭后保留修改。Codex 沿用本地权限设置。
- Codex、Claude Code 和 Pi 的技能可按任务选择自由协作、联合修复、方案对比或分工审查。新增 Pi 扩展、Orca Worker 与可选侧栏、DSH 原生插件和 OpenSandbox 独立快照。Claude Code 可作为控制端。
- AutoResearch 增加双机 OpenSandbox 示例，最多支持 32 个成员。自定义 Sandbox Provider 可用 `createOpenSandboxManager()` 复用认证传输。

## v0.6.1

- Trace Viewer 新增 Canvas 2D 多尺度时间线密度视图、带 Raw 轨道开关的语义去重，以及可视化展示 Service 调用与 Agent 能力的通用 Services 桑基图（Sankey）页签。
- 本地 Worker Docker 构建超时上限提升至 30 分钟，并在超时时明确提示复用 Docker 缓存层重试。
- 重构中英文文档结构，新增面向 Coding Agent 的纯 Markdown 安装指南（`SETUP.md` / `SETUP.zh.md`）、端到端 AutoResearch SDK 拆解与四步 Harness 设计指南。

## v0.6.0

- 可完整导出 Subagents、First Harness 和 Parallel Swarm 源码工程，导出包含匹配的 SDK。Parallel Swarm 检查独立贡献、跨作者互评、输入引用和报告导出。报告的语义正确性由读者判断。
- Node 26 支持运行 TypeScript Harness 源码，包括 enum。CI 在 Node 22.19、24 和 26 上验证同一归档的安装和运行。
- 仓库交接示例提供固定的 p-limit 输入和明确的运行预算。浏览器可免安装回放三个 Agent 的实际记录并查看原始导出报告。
- Trace 保留原文件版本并支持跨页复制，窄屏也能操作检查面板。静态导出会过滤支持识别的凭据字段。
- Doctor 与 Subagents 统一处理 Pi 的 Responses 和 Chat Completions 配置。Linux 托管安装在准备镜像之前提示不兼容的 rootless Docker 版本。

- AutoResearch 提供可编辑的双 Peer FrontierCS-2 案例，支持检查后端和模型配置、修改共享预算、查看官方终验记录，以及在 Trace Viewer 中校验候选哈希。
- 源码 Harness 的 RPC 入口可以将缺失的 JavaScript 文件 URL 解析到对应的 TypeScript 源文件，并向客户端保留已识别的启动错误。已有的编译后 JavaScript 文件仍优先加载。
- 单次运行的终端摘要显示一次最终业务字符串或 JSON，保留多行内容、安全显示控制字符并限制预览长度；管道 JSON 和保存报告的契约保持不变。
- Trace 默认使用标准 Harness 状态目录，目录尚未创建时等待记录，发现没有 Runtime 轨迹的 Harness 报告，并自动刷新 Run 列表。明确且唯一匹配的 Runtime 替换列表条目后，原报告链接和完整已记录结果仍可读取。
- `createSandbox()` 保存连接配置快照，不枚举宿主网络接口。创建 Runtime 时先应用显式回调参数和该快照，再按需自动发现地址。setup 和 doctor 接受受支持的回调地址形式，并将网络接口检查失败与配置模块导入失败分别报告。
- CI 与 Release 保留并验证同一份候选安装包，实际运行安装后 CLI 和源码导出检查；npm 发布后另验证公网下载以及独立 SDK/CLI 安装。
- 维护者可显式发布 `next` 预览版，保持 npm `latest` 和源码中的正式版本号不变。
- 默认文档固定到已验证的发行版，`next` 文档跟随开发进度；导航、搜索和示例下载区分两个通道。
- 贡献与开发指南明确 PR、候选包、预览版及正式发布的流程和责任。
- 更新双语首页，新增独立博客和更新日志页面，并提供浏览器 Trace 回放入口。

## v0.5.2

- 裸命令显示 Quickstart。原终端入口改用 `anyswarm --harness <name> --prompt <text>` 单次执行，或用 `--mode rpc` 做多轮交互。单次运行在终端显示阶段和 Trace 命令。Code 和 Personal 可导出为 SDK 示例。[CLI 参考](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/reference/cli.md)
- CLI 统一使用 npm 安装、更新和卸载。官网和快速上手只提供一条 npm 安装命令，`anyswarm update` 会显示当前 prefix 的更新命令。
- setup 和 doctor 默认走本机 OpenSandbox，自动检测 Docker 与执行器并复用已保存的本机配置。检查远端服务时需显式选择 existing 模式。
- 宿主机统一使用 `anyswarm`。已有命令和脚本中的 `anys` 改用 `anyswarm`。Worker 镜像继续提供内部命令 `swarm`。旧脚本版可以在清理所属链接后重新用 npm 安装。[升级说明](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/quickstart.md)

## v0.5.1

- AutoResearch 使用四名平级 Kimi K3 成员运行 FrontierCS-2 正式任务，在流式终端和实时 Trace 中展示研究活动。支持配置自定义可信评测器和导出 Harness 源码。[CLI 参考](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/reference/cli.md#autoresearch)。GPT-6.1 Sol 的真实模型验收见 [#337](https://github.com/AnySwarm/anyswarm/issues/337)。
- Personal 可后台接收 GitHub 请求，由 Router 带领 Agent 处理，在流式终端按工作批准 Draft PR。
- 支持 macOS 原生 setup 和 Docker Desktop，可接入用户选定的 Pi 或 Codex 安装并固定确切版本。
- 在 Linux 项目目录运行 `anys -u code` 由主 Agent 直接编辑，按需在聊天中委派，并在共享终端查看补丁。用 `anys eject code` 导出应用源码。[CLI 参考](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/reference/cli.md)。
- 安装后的 `anys` 与 `anyswarm` 打开同一个流式终端，支持通用 Harness 加载、内联决策和成员控制。`anys run` 直接加载 TypeScript 源码，`anys eject example` 导出可修改的 Harness 与对应 SDK 候选包。[CLI 参考](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/reference/cli.md)。
- 官网提供全局 npm 和安装脚本两种 CLI 安装入口，SDK 通过单独的开发者指南安装。公开包的依赖锁只记录运行依赖。[快速上手](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/quickstart.md)。

## v0.5.0

- SDK 已发布到 npm，包名和版本为 [`@anyswarm/core@0.5.0`](https://www.npmjs.com/package/@anyswarm/core/v/0.5.0)。迁移时更新项目依赖和导入路径。CLI 首次跨包名升级需使用原前缀重跑官方安装器。
- Service 支持进程内、普通 HTTP、MCP 和外部 CLI 接入。Pi 支持 direct、code、CLI 工具模式。Profile 的 `prompt` 改为 `addedSystemPrompt`，`session.tools` 移至 `tools`。Runtime 管理单实例，Trace Viewer 可查看导出状态。[Service 指南](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/services.md)。

## v0.4.1

- v0.4.1 的 SDK 仍可从 [GitHub 发行归档](https://github.com/AnySwarm/anyswarm/releases/tag/v0.4.1)获取，原包名为 `@anyswarm/anyswarm`。v0.4.0 的 CLI 可以通过官方安装器原路径迁移一次。

- 新增 `anyswarm update`，原子更新托管 CLI。全局 npm 用户可通过官方安装器切换一次。项目继续独立选择 SDK 依赖。
- Linux setup 和 SDK 使用选中的本机 Pi 或 Codex 构建 Worker。重复 setup 会复用或恢复自己管理的 OpenSandbox。
- 移除 `anyswarm init`。裸命令显示帮助。两份作者教程共用 SDK 回合 helper。
- Trace Viewer 分开展示已记录的配置与请求内容，定位失败和产物，按显式关联归并逻辑成员与实例，链接交接证据，并通过分享链接恢复导航状态。Messages 示例记录成员、发布、读取与逐字节验收证据；旧 Run 缺失的证据仍明确标为未知。
- Run 记录新增每个 Agent 的启动提示词哈希、Pi 启动配置观测，以及配置操作 ID 和 Worker 顺序。启动配置观测需要包含此次变更的 Worker。
- SDK、Harness、CLI、RPC 和运行记录保留宿主侧模型与回合诊断，包括已知上游状态、请求身份，以及各自独立的停止、协议和交付事实。

## v0.4.0

- 项目更名为 AnySwarm，并切换 SDK 包名、宿主 CLI 和 Worker 标识。见[迁移说明](https://github.com/AnySwarm/anyswarm/blob/v0.5.0/docs/zh/latest.md#从-v030-迁移)。

- 自定义 Pi 模型可将 AnySwarm 推理档位映射到供应商的取值。启动和会话配置会拒绝显式指定的不受支持的档位。

- Trace Viewer 按完整 Run 统计调用，支持跨页搜索事件，并从搜索结果定位到时间线和证据。

## v0.3.0

[GitHub Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.3.0) · [SHA256SUMS](https://github.com/AnySwarm/anyswarm/releases/download/v0.3.0/SHA256SUMS)

全面升级至 OpenSandbox SDK 1.2.1，推出统一的 `HarnessSession` 接口、按 Agent 粒度的会话控制以及可选的持久化恢复能力。

### 新增功能

- **统一的 `Harness` 与 `HarnessSession` 接口**：SDK 根入口导出 `createHarnessSession`、`HarnessRpcClient`、`runInput` 与标准 `Harness` / `HarnessContext` 作者接口，同一份 Harness 定义可无缝用于进程内 SDK、前台 CLI 与 JSONL RPC。
- **多轮交互与用户问答**：新增 `--lifetime interactive`、`--interaction questions` 与 `context.askUser()`——Subagents 支持 `/root` 多轮交互，TaskPool 支持将反馈精准投递给当前持有租约的执行实例，PeerMesh 支持定向用户输入批次与安全停止单个成员。
- **按 Agent 粒度的会话控制与压缩策略**：原生 Pi Worker 开放 `runtime.session`（`configure`、`compact`、`abortRetry`、`clearQueue`、`getState`、`getStats`、`getMessages`）、结构化上下文注入（`append` / `nextTurn` / `steer` / `followUp`）与 `hooks.beforeCompact` 自动压缩拦截钩子。
- **可选持久化恢复与 `murm recover`**：支持开启同主机持久化运行归属、中断后经 `recoverRuntime()` 恢复并重建动态 Service、通过 `murm recover` 执行纯清理收尾，并引入带游标的长轮询事件流、分级操作队列与 `runtime.probeWorkerEvent()` 事件链路探测。
- **自定义 Sandbox Provider 与 Kubernetes 部署指南**：`createSandbox()` 支持接入外部自定义 `SandboxProvider`；新增版本锁定的 OpenSandbox Kubernetes 部署模板与容量压测工具。
- **更开放的执行器与模型协议**：Runtime 支持镜像内自定义执行器适配器与多版本 Pi 选择；Pi 新增流式 **Chat Completions** 协议，宿主机支持自定义可信模型传输；项目文件按导入/同步/导出分阶段设置预算并采用磁盘分块传输以支持更大目录。
- **新教程与 CLI 诊断增强**：新增[搭建第一个 SDK Harness](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/first-harness.md) 双 Agent 交接实战教程；CLI 新增 `murm --version`、setup 阶段耗时与连接详情报告，以及基于 Schema 自动生成示例的 `swarm service invoke ... --help` 参数诊断。

### 变更与优化

- **OpenSandbox SDK 1.2.1 与统一回调地址**：本机与远程连接统一使用 OpenSandbox 官方 SDK 1.2.1；`murm setup` 自动保存连接配置供 `setup`、`doctor` 与内置 Harness 复用；每个 Runtime 通过单一 `connection.publicUrl` 同时提供 Service Bridge 与 Model Gateway。
- **示例模块独立可构建**：Subagents、TaskPool、PeerMesh、Lead-Worker 与 Substrate 五个示例均可脱离主仓库，在各自目录安装 `@luna-shi/murm` 独立构建并运行；固定编制 Lead-Worker 评测与 FATE 基准入口迁移至 `dist/benchmarks/`。
- **Service 调用与安装体验**：启动提示统一使用 `swarm service invoke <service> <operation>`（TaskPool 保留快捷命令）；CLI 安装器在全局 npm 目录不可写时自动回退至 `$HOME/.local`；本地 `murm setup` 在缺少预构建 Worker 时直接用包内 Dockerfile 构建，并在拉取失败时输出具体镜像名及镜像站构建指引。

- [快速上手](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/quickstart.md)的安装器输出实际包根，下载失败时返回非零状态。本地 setup 构建缺失或不兼容的内置 Worker，并保留失败自检的证据。Trace Viewer 显示匹配的项目 Run 的业务结果和清理状态。
- Harness 操作超时时，Run 报告保留失败代码和已确认的 Runtime 清理回执。

### 破坏性变更

- **移除内置 `local-docker`、精确磁盘配额与宿主机共享挂载**：内置 OpenSandbox Provider 不再包含依赖 Landlock ABI 5+ / rootful `sudo` 的 `local-docker` 模式、精确字节/inode 配额及宿主机实时共享目录挂载。IP/端口出站白名单现需 OpenSandbox `egressMode: 'dns+nft'` 支持。
- **升级至 Worker 协议 `murm-core-v2`**：升级时控制端与 Worker 镜像需同步切换至 `murm-core-v2`，旧版镜像会在握手阶段直接报错提示不匹配。
- **旧连接配置弃用**：`lifecycleBaseUrl`、`isolation.network: 'api'` 与双 `{port}` 回调模板进入弃用过渡期，请迁移至 `endpoint` 与 `connection.publicUrl`。

---

## v0.2.0 — 2026-11-27

[GitHub Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.2.0) · [SHA256SUMS](https://github.com/AnySwarm/anyswarm/releases/download/v0.2.0/SHA256SUMS) · `ghcr.io/luna-shi/murm-worker:0.2.0`

`murm` 首个正式开源版本，将 TypeScript SDK、宿主机 CLI 与 Trace Viewer 合并为单一安装包发布。

### 新增功能

- **统一的 `@luna-shi/murm` 公开 SDK**：收束后的根入口导出 `createRuntime`、`createSandbox`、`DEFAULT_WORKER_IMAGE`、`getExecutorCapabilities`、`ServiceRegistry`、`createInProcessAdapter` 与 `createHttpJsonAdapter`，附带完整 TypeScript 类型声明（[SDK 与 API 参考](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/reference/api.md)）。
- **实时观测与动态管理**：提供 `runtime.onEvent` 实时事件流（`output`、`settled`、`error`、`exit`、`agentChanged`、`runtimeChanged`、`management`），运行时动态管理接口（`runtime.profiles` / `runtime.services` / `runtime.access`），以及基于 SHA-256 摘要 CAS 的文件控制（`runtime.files.snapshot` / `replace`）。
- **双执行器与开放 Pi 模型目录**：在宿主机 Model Gateway 后方同时支持 **Pi（`1.3.0`）**（含 `forkFrom` 会话分叉）与 **Codex CLI（`0.172.0`）**。Pi 内置 `openai` Responses 模型目录（`gpt-5.4`、`gpt-5`、`gpt-5-mini`、`gpt-4.1`、`gpt-4.1-mini`、`o4-mini`），并支持通过宿主机动态合成与 SHA-256 校验接入任意 OpenAI Responses 兼容的自定义 `provider` + `model`。
- **统一宿主机 CLI（`murm`）**：
  - `murm --harness <builtin|file|pkg> --prompt <text>`（支持前台运行与 JSONL `--mode rpc`）
  - `murm setup`（透明宿主机预检、本地 OpenSandbox `release-1.2.0` 容器启动、GHCR 优先拉取 Worker 镜像并支持本地 Dockerfile 回退构建、以及真实回环冒烟探测）
  - `murm doctor [--config <config.js>] [--smoke]`
  - `murm init --template subagents --dir <directory>`
- **内置浏览器 Trace Viewer（`murm trace`）**：直接集成到 `@luna-shi/murm` 的 `src/trace-viewer/`，零外部依赖，提供多 Agent 泳道时间线、协作交接连线、模型/Service/会话检查器、可恢复 SSE 实时追踪与自动 SSH 端口转发提示。
- **五种参考 Harness**：基于共享 Runtime 提供 `Subagents`、`TaskPool`、`PeerMesh`、`Substrate` 与 `Lead-Worker`（[选择 Harness](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/harnesses/index.md)）。
- **公开分发与发布自动化**：
  - 托管于 GitHub Pages 的一行 CLI 安装脚本（`https://luna-shi.github.io/murm/install.sh`）
  - GitHub Release 提供锁定版本（`luna-shi-murm-0.2.0.tgz`）、最新稳定版（`luna-shi-murm.tgz`）与 `SHA256SUMS`
  - GHCR 提供多架构（`linux/amd64`、`linux/arm64`）官方预构建 Worker 镜像 `ghcr.io/luna-shi/murm-worker:0.2.0`
  - 部署至 GitHub Pages 的中英文双语 Astro 文档站

### 变更与优化

- 包名由 `@murm/core` 调整为 `@luna-shi/murm`，并将独立 Trace Viewer 包合并进 `@luna-shi/murm`，彻底消除全局 `murm` 命令名冲突。
- 内置 CLI Harness（`subagents`、`taskpool`、`notes`、`messages`）默认使用 `DEFAULT_WORKER_IMAGE`，统一支持 `MURM_MODEL_*` / `MURM_WORKER_IMAGE` 环境变量并保留各自专属覆盖参数。
- 重写中英文 [快速上手](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/quickstart.md) 与 [SDK 与 API 参考](https://github.com/AnySwarm/anyswarm/blob/0dcde7988b6ddeb242e726fb96bd283f80a2fb19/docs/zh/reference/api.md)，透明列出 Linux 宿主机前置要求（Landlock ABI 5+、rootful Docker Engine、宿主机工具、最小权限 `sudoers`）并提供自包含的 TypeScript SDK 完整示例。

### 安全与隔离

- 同宿主机 Linux Docker 隔离：每沙箱独立配额 `tmpfs`（字节与 inode 限额）、Landlock ABI 5+ 文件系统策略（`agent-filesystem-policy`）与按 UID 限制的 `nftables` 出站规则（仅放行宿主机 Bridge 与 Model Gateway）。
- 单 Agent 可即时吊销网关令牌；上游模型 API Key 与外部 Service 管理员凭据始终保留在可信宿主机上。

---

## v0.1.2 — 2026-11-12

[GitHub Tag](https://github.com/AnySwarm/anyswarm/releases/tag/v0.1.2)

- 实现 Mission 级扁平 Task 流转、独占租约与防脑裂版本、Material 成果发布、不可变 Mission Workspace Git 版本以及集中式 Judge 校验。
- 引入独立 Service 对等节点进程与持久化 SQLite 账本。

---

## v0.1.0 — 2026-11-11

[GitHub Tag](https://github.com/AnySwarm/anyswarm/releases/tag/v0.1.0)

- SwarmEnv 首个真实 Agent 端到端验收里程碑：在 OpenSandbox 隔离环境中运行 Pi Agent。
