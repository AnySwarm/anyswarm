---
title: 版本与主线更新
description: 安装当前 CLI 和 SDK，从 v0.4.0 迁移，并查看历史发行版。
section: 版本与更新
order: 15
---

## v0.5.0

AnySwarm v0.5.0 更新了 Service API，TypeScript SDK 已发布到 npm，包名为 [@anyswarm/core](https://www.npmjs.com/package/@anyswarm/core/v/0.5.0)。托管 CLI 可从 [GitHub Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.5.0) 获取。全部变更见[更新日志](changelog.md#v050)。

```bash
npm install @anyswarm/core
```

迁移已有 SDK 项目时，将导入路径改为 `@anyswarm/core`，更新 [Service 和 Profile 调用](services.md#更新现有-sdk-调用)，再运行 `npm uninstall @anyswarm/anyswarm` 并提交更新后的锁文件。[第一个 SDK Harness](first-harness.md) 会从已安装的 SDK 复制配套示例。

托管 CLI 从 v0.4.1 首次升级时，请使用原安装前缀重跑官方安装器。例如，原安装目录为 `$HOME/.local` 时：

```sh
curl -fsSL https://anyswarm.github.io/anyswarm/install.sh | npm_config_prefix="$HOME/.local" sh
anyswarm --version
```

迁移完成后，后续托管 CLI 升级可使用 `anyswarm update`。

## v0.4.1

AnySwarm v0.4.1 新增托管 CLI 更新，使用本机受支持的 Pi 或 Codex 构建 Worker，并补充了 Run 诊断信息。

| 分发 | 入口 |
| --- | --- |
| CLI | [GitHub Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.4.1) · [SHA256SUMS](https://github.com/AnySwarm/anyswarm/releases/download/v0.4.1/SHA256SUMS) · [快速上手](https://github.com/AnySwarm/anyswarm/blob/v0.4.1/docs/zh/quickstart.md) |
| TypeScript SDK | [SDK 归档](https://github.com/AnySwarm/anyswarm/releases/download/v0.4.1/luna-shi-anyswarm-0.4.1.tgz) · [第一个 SDK Harness](https://github.com/AnySwarm/anyswarm/blob/v0.4.1/docs/zh/first-harness.md) |
| 版本变更 | [更新日志](changelog.md#v041) |

要复现 v0.4.1 项目，使用上方链接将 SDK 归档和 `SHA256SUMS` 下载到同一目录。在下载目录执行 `sha256sum -c --ignore-missing SHA256SUMS`，确认带版本号的归档通过校验，再到项目目录安装。

```bash
export ANYSWARM_SDK_ARCHIVE=/absolute/path/to/luna-shi-anyswarm-0.4.1.tgz
npm install --ignore-scripts "$ANYSWARM_SDK_ARCHIVE"
```

按上方 v0.4.1 的 First SDK Harness 教程操作时，请保留 `ANYSWARM_SDK_ARCHIVE`。归档沿用原导入路径 `@anyswarm/anyswarm`。升级已有项目时，请参照 [v0.5.0 迁移步骤](#v050)。

## 从 v0.4.0 升级到托管安装

从 v0.4.0 迁移 CLI 时，运行一次[官方安装器](quickstart.md#1-安装-anyswarm)。如果当前 CLI 通过 npm 安装在自定义的可写前缀，可为安装器设置 `npm_config_prefix`。安装器会输出生效的 CLI 路径，后续用 `anyswarm update` 升级。

新版会忽略 v0.4.0 保存的 OpenSandbox 连接文件。用过自定义地址时，请在新版 setup 中显式传入原地址。以下以原端口为 `18080`、选择 Pi 为例：

```sh
anyswarm setup --mode local --endpoint http://127.0.0.1:18080 --backend pi
```

将示例地址换成你的实际地址。如果旧容器仍占用端口且新版无法确认它的归属，请先用旧版本结束其运行，再停用旧容器，之后才在原地址创建托管服务。若要继续使用已运行的服务，可按[接入已有服务](quickstart.md#连接已有-opensandbox)传入原地址和凭据。如曾设置自定义回调地址，也可通过 `--public-url` 传入原地址。

## v0.4.0 提供的功能

### 1. OpenSandbox SDK 1.2.1、统一回调入口与 Kubernetes 部署

- **官方 SDK 统一接入**：本机与远程 OpenSandbox 统一通过 OpenSandbox SDK 1.2.1 通信，`anyswarm setup` 会将连接配置与凭据自动写入仅当前用户可读写的本地配置，并由 `setup`、`doctor` 与内置 Harness 共享解析。
- **单一回调地址（`connection.publicUrl`）**：每个 Runtime 现通过一个统一回调地址同时提供 Service Bridge（`/bridge`）与 Model Gateway（`/model/<alias>`），原生保留反向代理路径前缀，告别过去两套回调 URL 与 `{port}` 模板。
- **自定义沙箱与 Kubernetes 模板**：支持通过 `createSandbox({ provider })` 接入自定义 `SandboxProvider`，并新增版本锁定的 [OpenSandbox Kubernetes 部署指南](../../deploy/opensandbox-kubernetes/README.md) 以及 `egressMode: 'dns+nft'` 包级出站白名单支持。

### 2. 统一的 `Harness` 作者接口与 `HarnessSession`

- **一套定义，三种运行方式**：从 `@luna-shi/anyswarm` 根入口导出标准 `Harness` 与 `HarnessContext` 接口，同一份自定义 Harness 模块可同时用于进程内 SDK（`createHarnessSession`）、前台 CLI（`anyswarm --harness`）与跨进程 JSONL RPC（`HarnessRpcClient`）。
- **交互式问答与运行时控制**：支持通过 `--lifetime interactive` 维持多轮交互、通过 `--interaction questions` 与 `context.askUser()` 向终端或客户端发起提问，并支持在运行中按成员查询或控制底层会话。
- **独立示例与配套教程**：五个协作示例均可在仓库外安装匹配的 SDK 归档，独立构建与启动；新增[搭建第一个 SDK Harness](first-harness.md) 实战指南，完整演示双 Agent 交接、终端交互与产物校验。

### 3. 按 Agent 粒度的会话控制与自动压缩策略

- **`runtime.session` 控制面**：原生 Pi Worker 开放 `configure`、`compact`、`abortRetry`、`clearQueue`、`getState`、`getStats` 与 `getMessages` 接口，支持精细查询与管理单个 Agent 的会话状态。
- **结构化上下文注入**：通过 `runtime.send()` 显式指定 `append`、`nextTurn`、`steer` 或 `followUp` 投递策略，按需补充上下文而不打乱既有对话节奏。
- **自动压缩拦截钩子（`hooks.beforeCompact`）**：可在 `createRuntime()` 中注册策略钩子，在触发指定次数的自动上下文压缩前主动叫停 Agent 并执行正常归档收尾（详见 [Agent 与 Profile](agents.md#6-会话控制与结构化上下文)）。

### 4. 可选持久化恢复与 `anyswarm recover`

- **中断后接管运行**：在 `createRuntime()` 中显式开启 `persistence` 后，控制进程意外退出时可在同一台未重启的 Linux 宿主机上通过 `recoverRuntime()` 接管未完成的运行，并经 `restoreService` 重建运行中动态注册的 Service。
- **纯清理恢复命令**：新增 `anyswarm recover --run-dir <dir> --config <module>`，只接管清理权限并执行 `close()`，确认归档与沙箱清理完成后返回退出码 `0`。
- **可观测事件链路**：Worker 采用带游标的长轮询事件推送，并新增 `runtime.probeWorkerEvent()` 用于端到端测量鉴权事件链路耗时，不消耗模型额度（详见 [Runtime 持久化恢复](runtime.md#6-持久化恢复与-kubernetes)）。

### 5. 更灵活的执行器、模型协议与大目录传输

- **扩展执行器与模型协议**：Runtime 现支持镜像内自定义执行器适配器与多版本 Pi 选择；Pi 新增流式 **Chat Completions** 协议支持，宿主机也支持接入自定义可信模型传输层。
- **本地 Worker 准备**。本地 `anyswarm setup` 复用兼容 Worker，内置 Worker 缺失或不兼容时从安装包构建。[快速上手](quickstart.md)提供经验证的 README 示例及 Trace Viewer 步骤。
- **更稳健的大目录与安装体验**：项目文件导入、同步与导出支持分阶段预算配置与磁盘分块传输；CLI 安装器在全局 npm 目录不可写时自动回退至 `$HOME/.local`，新增 `anyswarm --version` 与基于 Schema 的 `swarm service invoke ... --help` 参数示例提示。

## 安装或升级到 v0.4.0

如需固定使用历史版本 v0.4.0，在空目录下载并校验归档，再安装到当前用户目录。

```bash
mkdir -p anyswarm-v0.4.0 && cd anyswarm-v0.4.0
curl -fLO https://github.com/AnySwarm/anyswarm/releases/download/v0.4.0/luna-shi-anyswarm-0.4.0.tgz
curl -fLO https://github.com/AnySwarm/anyswarm/releases/download/v0.4.0/SHA256SUMS
sha256sum -c --ignore-missing SHA256SUMS
npm install -g --prefix "$HOME/.local" --ignore-scripts "./luna-shi-anyswarm-0.4.0.tgz"
export PATH="$HOME/.local/bin:$PATH"
anyswarm --version
```

预期版本为 `0.4.0`。接下来按 [v0.4.0 的快速上手](https://github.com/AnySwarm/anyswarm/blob/v0.4.0/docs/zh/quickstart.md)准备 OpenSandbox 并运行首例。

## 从 v0.3.0 迁移

1. 用原版本的控制端与 Worker 完成或恢复正在运行的 Run。更换任一组件前，确认 Sandbox 已删除，或记录仍保留的资源归属。已保存的 Run 报告可用 `anyswarm trace --root <旧运行目录>` 查看。
2. 在同一 npm 前缀安装 AnySwarm 前，先从原前缀卸载旧的全局包。若旧包仍占用共用的 `swarm` 命令，npm 会拒绝安装。例如，使用用户前缀时执行：

   ```sh
   npm uninstall --global --prefix "$HOME/.local" @luna-shi/murm
   ```

   安装 `@luna-shi/anyswarm`，替换各项目的旧依赖与 SDK 导入，更新 npm 锁文件，宿主脚本使用 `anyswarm`。Worker 内的命令仍为 `swarm`。
3. 将 `MURM_` 环境变量前缀改为 `ANYSWARM_`。重新运行 `anyswarm setup`，在 `~/.config/anyswarm/` 下生成私有配置。如果旧服务仍占用 8080 端口，确认其 Sandbox 全部删除后停用该服务，或通过 `ANYSWARM_LIFECYCLE_URL` 选择其他端口。
4. v0.4.0 使用 `ghcr.io/luna-shi/anyswarm-worker:0.4.0` 或匹配的执行器变体。按匹配的 AnySwarm 协议重建自定义 Worker 和执行器适配器。将自定义传输和代理请求头白名单改为对应的 `x-anyswarm-*` 请求头。独立部署的 TaskPool Service 宿主须与控制端一起升级。Catalog 的描述更名后 manifest 哈希随之变化，混用版本时会无法通过就绪检查。见 [Worker 协议](../architecture/16-pi-opensandbox-backend.md)与 [Bridge](../architecture/04-services.md)。

[v0.3.0 Release](https://github.com/AnySwarm/anyswarm/releases/tag/v0.3.0) 保留原始安装包与校验和。该版本请使用[固定版本的快速上手](https://github.com/AnySwarm/anyswarm/blob/v0.3.0/docs/zh/quickstart.md)。

## 从 v0.2.0 迁移至 v0.3.0

> 如果你仍需维护旧的 `v0.2.0` 环境，请参阅 [v0.2.0 发行页](https://github.com/AnySwarm/anyswarm/releases/tag/v0.2.0) 与 [v0.2.0 宿主机指南](https://github.com/AnySwarm/anyswarm/blob/v0.2.0/docs/zh/quickstart.md)。

- **移除内置 `local-docker` 与共享挂载**：不再内置依赖宿主机 Landlock ABI 5+ / rootful `sudo` 的 `local-docker` 模式、精确字节/inode 磁盘配额以及宿主机实时共享目录挂载。跨 Agent 文件交换请使用 `runtime.files` 或共享 Service，精确 IP/端口出站白名单请使用 OpenSandbox `dns+nft`。
- **Worker 协议升级至 `murm-core-v2`**：升级控制端时请同步更新 Worker 镜像（或运行 `murm setup` 重新拉取/构建），旧版 Worker 镜像会在握手阶段直接报错提示版本不匹配。
- **配置项迁移**：`createSandbox()` 推荐使用 `endpoint` 替代旧别名 `lifecycleBaseUrl`；`createRuntime()` 推荐使用单一 `connection.publicUrl` 替代旧版双回调 URL 与 `{port}` 模板（详见 [Sandbox 迁移说明](sandbox.md#4-资源与旧配置迁移)）。
- **Service 调用前缀与评测入口**：启动提示统一使用 `swarm service invoke <service> <operation>`（TaskPool 保留快捷命令）；固定编制 Lead-Worker 评测与 FATE 基准入口迁移至源码构建目录 `dist/benchmarks/`。

完整历次版本记录请查看 **[更新日志](changelog.md)**，功能回放演示请查看 **[Trace Viewer 观测与调试](trace-viewer.md)**。

## 安装或升级到 v0.2.0

使用 npm 安装固定的 v0.2.0 归档。该发行版早于 `murm --version`，请通过 npm 确认版本。

```bash
prefix="$HOME/.local"
npm install -g --prefix "$prefix" --ignore-scripts --allow-remote=root \
  https://github.com/AnySwarm/anyswarm/releases/download/v0.2.0/luna-shi-murm-0.2.0.tgz
export PATH="$prefix/bin:$PATH"
MURM_ROOT="$(npm root -g --prefix "$prefix")/@luna-shi/murm"
printf '%s\n' "$MURM_ROOT"
npm ls -g --prefix "$prefix" @luna-shi/murm --depth=0
```

手动部署时，从上面打印的实际包根查找安装文件。如果使用了官网安装器，请沿用安装器输出的包根。通过 sudo 执行的 helper 必须由管理员安装，脚本及父目录都由 root 控制。

在干净的 Debian 13.8 上，v0.2.0 指南的两项 sudo 检查通过后，Agent 仍启动失败。该发行版仍依赖管理员维护的严格本机隔离配置。首次运行请参阅[快速上手](quickstart.md)，该路径通过 OpenSandbox API 启动和清理 Agent。

在项目中安装 SDK 依赖时，使用同一个固定归档 URL，去掉 `-g` 和 `--prefix`。如果 lockfile 包含 GitHub Release tarball URL，npm 12+ 重装时需要 `--allow-remote=root`。

## 宿主机要求

v0.2.0 已发行版的 OpenSandbox 隔离后端需要单台 Linux 宿主机（`x86_64` 或 `aarch64`），具备 **Linux 内核 Landlock ABI >= 5**、**Node.js 22.19+**、本地 **rootful Docker Engine**、系统工具（`python3`、`nftables`、`util-linux`、`coreutils`、`iproute2`）以及最小权限免密 `sudo` 规则。该发行版的安装说明见 [v0.2.0 快速上手](https://github.com/AnySwarm/anyswarm/blob/v0.2.0/docs/zh/quickstart.md)。
