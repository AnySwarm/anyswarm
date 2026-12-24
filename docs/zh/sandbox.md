---
title: Sandbox 隔离沙箱
description: 了解 AnySwarm 如何通过 OpenSandbox（本机、远程或 Kubernetes）与自定义 Sandbox Provider 隔离每个 Agent，以及 createSandbox() 配置和旧版本迁移说明。
section: 核心构件
order: 3
---

在当前隔离 SDK 的标准后端中，每个 Agent 使用独立的 **OpenSandbox** 沙箱，工作目录默认为 `/workspace/project`。显式共享工作区由 Provider 能力决定。本地成员 CLI 使用另一条执行路径。容器内的 Worker 监督进程负责拉起并托管 Pi、Codex 或镜像内自定义执行器，校验进出沙箱的文件传输，并在确认执行停止后归档会话与导出成果。

## 1. 本机运行

```bash
anyswarm setup --mode local --backend pi
anyswarm doctor --smoke
```

setup 用选择的宿主 npm 执行器与当前 SDK 包准备本地 Worker，检查镜像身份与受管 OpenSandbox 服务。受控探测通过后保存托管连接，Worker 握手协议为 `anyswarm-core-v2`。

## 2. 连接已有 OpenSandbox 服务

```bash
export OPEN_SANDBOX_API_KEY='<管理员提供的密钥>'
anyswarm setup --mode existing \
  --endpoint https://sandbox.example.net \
  --public-url https://runtime.example.net/anyswarm
anyswarm doctor --mode existing --smoke
```

`--mode existing` 会先校验管理端 API 密钥，再保存远程连接配置（写入仅当前用户可读写的本地配置文件），不会提前启动容器。随后运行 `anyswarm doctor --mode existing --smoke`，会创建一个临时沙箱并走完完整清理流程，依次验证「宿主机访问 Worker → 沙箱回连 Runtime → 文件导出 → 沙箱销毁」整条链路。

在远程模式下，Worker 镜像由服务端管理员预置，使用 `ANYSWARM_WORKER_IMAGE` 选择。运行 `anyswarm` 的控制端只需具备 Node.js 环境和网络连通性。跨不可信网络传输凭据时，请务必启用 TLS（HTTPS）或走可信私网。

## 3. 在 SDK 中配置 `createSandbox()`

```ts
import { createSandbox } from '@anyswarm/core';

// 直接复用 anyswarm setup 保存的连接配置（推荐）
const sandbox = createSandbox();

// 或显式指定远程服务与资源限额
const remote = createSandbox({
  endpoint: 'https://sandbox.example.net',
  apiKey: process.env.OPEN_SANDBOX_API_KEY,
  resourceLimits: { cpu: '2', memory: '2Gi' },
  timeoutSeconds: 3600,
});
```

连接配置的生效优先级从高到低为：**SDK/CLI 显式传参 > 环境变量 > `anyswarm setup` 保存的本地配置 > 本地默认值**。`createSandbox()` 只负责校验并冻结配置，不会立即创建容器；直到调用 `runtime.spawn()` 时才会实际分配沙箱。

如果沙箱运行在远程主机或反向代理之后，可在 `createRuntime()` 中通过 `connection: { publicUrl: 'https://runtime.example.net/anyswarm' }` 声明一个沙箱可访问的统一回调地址（反向代理的路径前缀会自动保留；高级场景可配合 `bindHost` 和 `bindPort` 固定监听端口）。运行 `anyswarm doctor --mode existing` 可查看当前生效的回调地址；若沙箱无法回连 Runtime，`--smoke` 探测会明确提示排查回调地址、监听端口和代理路由。同时，OpenSandbox 服务端也需向外发布控制端可达的 endpoint 及所需请求头。

## 4. 资源与旧配置迁移

| 配置或能力 | 当前行为 |
| --- | --- |
| **CPU 与内存限额** | 通过 OpenSandbox 官方 SDK 下发，并在启动后核对容器内实际生效的 cgroup 限额。 |
| **`timeoutSeconds`** | 沙箱初始生命周期默认 3,600 秒；只要 Runtime 处于活跃状态，会自动为运行中、空闲以及待导出保留中的沙箱续租。 |
| **必选产物导出失败** | 保留沙箱与并发槽位，并在回执中报告实际的 `expiresAt` 到期时间；关闭前会尽量确保至少留出 5 分钟排查窗口，若无法确认则标记 `retain-at-risk`。排除问题后再次调用 `stop()` 或 `close()` 即可重试导出与清理。 |
| **文件预算 `maxBytes` / `maxEntries`** | 通过 `createRuntime({ filePolicy })` 按导入、快照、替换、导出与会话阶段分别配置传输与内存预算。 |
| **`lifecycleBaseUrl`** | `endpoint` 的旧版兼容别名（同时传入且值不一致时会报错），计划在下一破坏性版本移除。 |
| **`isolation.network: 'api'`** | 过渡期冗余选项（OpenSandbox API 现为唯一内置模式），计划在下一破坏性版本移除。 |
| **双回调 URL 与 `{port}` 模板** | 请统一迁移为单个 `connection.publicUrl`（需要固定端口时配合 `bindPort`）。两处 URL 一致的旧配置暂作兼容，计划在下一破坏性版本移除。 |
| **`local-docker` 与精确磁盘配额** | 已移除，创建沙箱前直接拒绝并给出迁移提示；若业务强依赖精确字节/inode 配额，请接入满足该存储规范的自定义受信任 `SandboxProvider`。 |
| **实时共享工作区（live shared workspace）** | 内置 OpenSandbox Provider 会在创建前直接拒绝。跨 Agent 交换文件请改用 `runtime.files` 或共享 Service，或接入明确支持共享权限校验的自定义 Provider。 |
| **`endpointHost`** | 已拒绝。请直接在 OpenSandbox 服务端修正对外发布的 endpoint 地址。 |
| **`useServerProxy`** | 仅为兼容既有部署保留的显式开关，维护状态随上游 OpenSandbox 而定；新部署建议直接暴露可达 endpoint。 |

### 包级出站网络白名单（`egressMode: 'dns+nft'`）

如果集群管理员已在 OpenSandbox 中启用基于 `dns+nft` 的包级出站过滤，可在连接配置中声明 `egressMode: 'dns+nft'`。启用后，`Profile.network.allow` 中的 IPv4 HTTP(S) 地址会自动编译为精确的 IP + TCP 端口放行规则，并附带 Runtime 回调目标；若部署环境未声明支持该能力，创建沙箱前就会直接拒绝。在启动 Agent 前，Runtime 会核对网络 sidecar 上报的 `dns+nft` 模式与白名单是否一致。实际包级拦截效果仍需在目标部署环境中验证，底层平台的默认拒绝策略也会优先拦截对应目标。

## 5. Worker 镜像与自定义 Provider

- **`workerImageFor(executor)`**：为所选执行器准备本地 Worker。显式传入版本时会校验本机版本。
- **`DEFAULT_WORKER_IMAGE`**：按 Runtime 选中的本机执行器准备 Worker。
- 如果某个角色需要额外工具链（例如 Lean 4、Rust 或自定义编译器），可用 setup 报告里的 `worker.reference` 作为基础镜像，再在对应 [Agent Profile](agents.md) 中指定 `Profile.image`（注意保持 SDK 版本、Worker 协议 `anyswarm-core-v2` 与执行器版本兼容）。
- 如需接入自建沙箱平台，可通过 `createSandbox({ provider, timeoutSeconds })` 实现公开的 `SandboxProvider` 接口。具体部署清单与组件版本锁定见[部署指南](../../deploy/README.md)。

## 6. Kubernetes 部署

在 Kubernetes 模式下，一个 Runtime 对接一个固定的 OpenSandbox 集群入口与回调地址，由 Kubernetes 负责将 Sandbox Pod 调度至已准备好的 worker 节点。开启持久化后，支持同一宿主机在未重启的前提下通过独占写入锁恢复未完成的运行（暂不支持跨节点自动故障转移）。

详细的集群部署模板、恢复边界与验证说明请参阅 [Runtime 持久化恢复与 Kubernetes](runtime.md#6-持久化恢复与-kubernetes) 及 [OpenSandbox Kubernetes 部署指南](../../deploy/opensandbox-kubernetes/README.md)。

---

**下一步**：把沙箱配置交给 **[Runtime 运行控制面](runtime.md)**，学习如何管理事件流、同步文件、动态调整配置以及执行安全收尾与恢复。
