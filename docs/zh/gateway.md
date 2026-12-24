---
title: Host Gateway 宿主机网关
description: 理解沙箱与宿主机之间的信任边界：Service Bridge 如何核验身份与 Schema，Model Gateway 如何把 API 密钥严格留在宿主机。
section: 核心构件
order: 6
---

在隔离 SDK 路径中，执行器使用成员专属的网关令牌，Runtime 配置的上游模型密钥与宿主 Service 凭据保留在沙箱外。**Host Gateway** 由 **Service Bridge** 与 **Model Gateway** 组成。本地成员 CLI 使用本机执行器的配置。

## 1. Service Bridge：给跨沙箱调用验明正身

Agent 通过原生工具、代码代理或 `swarm service invoke` 调用 Service 时，请求会先经过宿主机的 **Service Bridge**，完成四道把关后再转发给你的 Service 并把结果返回给沙箱：

1. **绑定真实调用者身份**：每个 Agent 启动时都会分配独立的临时 Bearer Token，Bridge 据此解析出真实的 `caller.agentId`、`caller.profile` 和可选的 `caller.binding`——Agent 绝无法在参数里伪造队友身份。
2. **校验角色权限白名单**：检查该 Agent 当前是否获准调用这个操作（结合 `Profile.services` 与运行期动态授权）。
3. **先校入参、后校输出（JSON Schema）**：用 Ajv（draft-07 或 2020-12，不做隐式类型转换）在调用前严格校验入参——格式不合法的请求在触碰业务状态前即被拦截；Adapter 执行返回后再校验 `output_schema`（注意：若写操作在返回阶段触发 `SERVICE_OUTPUT_INVALID`，业务副作用可能已生效，重试前应先核查 Service 状态）。
4. **操作记录**　将可获得的入参、耗时、返回值和错误写入 `service-calls.jsonl`。检查关闭回执中的证据缺失或未完成状态，再结合 [Trace Viewer](trace-viewer.md) 判断。

## 2. Model Gateway：让模型密钥永不进入容器

Agent 发起推理时，容器内的执行器只向宿主机本地的 **Model Gateway** 发送请求，并携带该 Agent 专属的可即时吊销令牌：

- **上游密钥留在宿主机**：你的 OpenAI / Anthropic / 自定义兼容端点 API Key 只配置在宿主机 `createRuntime({ models })` 中，容器内环境变量完全看不到真实密钥。
- **支持随时断流**：一旦 Agent 被 `stop()`、意外退出或发生致命错误，宿主机立刻吊销该 Agent 的令牌并中止在途请求。
- **应用管理有效期**　[TaskPool](harnesses/taskpool.md) 等应用在 Controller 中跟踪租约和截止时间，权限到期时调用 Core stop，网关据此拒绝新请求并中止在途流。通用 Core 没有 TaskPool 租约或 `modelAccessPolicy` 配置。
- **原始请求自动归档**：经网关转发的 Responses 或 Chat Completions 请求与流式响应（以及自定义可信 `ModelTransport`）都会写入 `model-trace/`，方便事后审计 token 消耗和排查模型决策依据。
- **统一回调入口**：通过 `connection.publicUrl` 配置沙箱可访问的 HTTP(S) 回调地址（可包含反向代理路径前缀），Runtime 会在同一个 HTTP 监听端口下分别路由 `/bridge` 和 `/model/<alias-hash>`。Service Bridge 与 Model Gateway 各自独立校验令牌、权限与请求预算，模型输出保持原样流式转发。

## 3. 出站网络白名单与成员凭据

如果集群管理员已在 OpenSandbox 中启用基于 `dns+nft` 的包级出站过滤，可在连接配置中声明 `egressMode: 'dns+nft'`。启用后，角色 Profile 可通过 `network.allow` 声明需要放行的具体非回环 IPv4 HTTP(S) 地址（精确到 IP 与端口），Runtime 在创建沙箱前会自动把宿主机统一回调地址一并加入白名单：

```ts
network: { allow: ['http://172.17.0.1:3000'] }
```

规则仅放行明确列出的 IP 与 TCP 端口，同一 IP 上的其他端口仍会被拦截。目前不支持按「域名 + 端口」形式配置放行规则；传入这类配置或底层仅启用纯 DNS 过滤（DNS-only）时，会在创建沙箱前直接拒绝。注意：OpenSandbox 管理接口的鉴权检查与沙箱出站白名单校验相互独立。

如需向单个成员注入业务凭据（例如 Gitea 个人令牌），可通过 `runtime.spawn({ secretEnv })` 单独传入，避免将密钥写入所有角色共享的 Profile 配置。

---

**下一步**：学习如何设计并接入你自己的共享协作服务——**[Services 与权限](services.md)**。

## 在 Host 侧检查模型失败

在开始工作前订阅 Runtime 事件。`modelDiagnostic` 事件通过 `requestId` 和 `error.diagnostic` 标识失败或结果未知的模型请求。诊断可以保留已观测到的上游 HTTP 状态、安全的上游请求身份、拒绝类别和有界的 Retry-After 提示。其 facts 分别表达本地派发、上游终态观测、协议检查和下游交付。Runtime 关闭后，仍可从 Run 目录读取原请求和结果。

请求观测保留自身身份。Harness 独占输入失败还可以保留对应输入请求和已接收回执。SDK、Harness completion、前台输出和 RPC 会保留框架认可的诊断。`MODEL_INTERRUPTED` 表示执行器确认的 aborted 结果。某次 Host 控制是否确认，继续核对原 stop/interrupt 回执。旧 Run 可能缺少新字段，缺失事实继续保持未知。
