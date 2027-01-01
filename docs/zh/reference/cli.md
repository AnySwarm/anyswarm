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


## 后台团队控制（开发候选包）

`anyswarm swarm <start|create|list|inspect|spawn|send|interrupt|stop|close>` 和 `anyswarm swarm mcp` 共用输入、校验和回执。普通 stdout 为 JSON。完整流程见[后台团队指南](../live-swarm.md)。start/create 必须给出 goal 和有限 timeMs（最长24小时）；默认4个初始成员、最多6成员、4个 active turn、单 turn30分钟、4096 activations、128队列。create 默认零成员。小于4的显式成员上限也会降低未指定的初始/并发默认值。token上限不支持。

macOS 拒绝指定可执行文件、账户目录或自定义部署。默认只读、写入授权和 CLI 专用的独立认证回环路径见[受控 Codex](../live-swarm.md)。

| 旧入口或环境 | 候选包兼容与迁移 |
| --- | --- |
| 0.7 的九个 swarm MCP 工具 | 工具名保留；协议、launch回执、项目身份和revision规则更新。重装0.2.0插件；不接管0.7私有live状态。 |
| serve、host、旧 worker/control aliases | 不提供旧别名；使用 swarm mcp 和九个明确动作。用旧二进制先结束旧Run。 |
| inspect record / verify record | 继续是离线分析，不重连live owner。后台查询使用 swarm inspect。 |
| run / recover module | 保留前台Program合同；动态交互Run不支持透明Host恢复。 |
| 插件升级/卸载 | codex plugin remove anyswarm@anyswarm-local；需要时另行删除marketplace。重新安装候选包，在后续会话激活；当前会话在宿主允许时用CLI。 |
| 本地 Codex 登录 | 默认使用 ChatGPT。Linux 也可显式选择已配置的 Gateway。仅 Linux CLI 允许指定客户端与账户目录。Gateway 结果不能证明登录路径通过。 |
| Worktree与managed | 同一Git worktree子目录共享发现，兄弟worktree分开。managed只导入一次，成员退出仍保留，删除前核查writer和资源。 |
| Pi、DSH worker | 通过现有Profile与显式受信任deployment使用；无Codex steer时排下一turn。 |
| Claude Code、Orca caller | 宿主支持监督时可通过CLI/MCP调用；不声称新增专属集成。 |
| OpenSandbox与远程worker | 维持已配置部署合同；不转交本地账户、不跨机器接管owner、不降级隔离。 |
| Linux / macOS | 本候选包支持 Linux 本地 Codex（需要 procfs、pidfd 和 Python 3）及受支持 Linux 主机上的托管 Docker。macOS 仅提供受控 Codex 和项目根目录文本工具，不提供 Shell。真实登录模型验收（R10）受阻。成员忙碌时，请中断观察到的 activation，确认停止后再发送下一轮指令。真实模型执行中的即时转向尚未验证。 |

`--auth-mode`、`--provider` 和 `--model` 可由 CLI 与 MCP 调用方显式选择。provider 必须是所选本地 Codex 配置中已有的名称，model 可以是显式支持的模型 ID，不把模型当作 provider 配置白名单。MCP 参数永远不能提供 URL、密钥、账户目录、可执行文件或 deployment 模块。`--codex-binary`、`--account-directory` 和 `--deployment` 仍只允许受信任 CLI 指定。默认是 `--auth-mode chatgpt`，`--auth-mode gateway` 仅支持 Linux，要求已有 provider 名称和匹配的原生配置，并保留相同的 sandbox、账户目录、可写根目录和审批检查。Shell 仍可读取项目外的文件。

在 Linux 上，只有受信任的 CLI 可以指定 `--codex-binary`、`--account-directory` 和 `--deployment`。MCP 工具不接受这些参数。deployment导出 profile({environment,project,observe,command,row,signal})，必须遵守批准的环境和取消边界。不要加载不受信任模块。owner在准备返回后再次核查取消/到期。

常见错误：CONFLICT、AMBIGUOUS、DENIED、FULL、WRITERS_UNCERTAIN、MISSING_LOGIN、GATEWAY_PROVIDER_MISMATCH、UNSUPPORTED、BACKGROUND_UNAVAILABLE、OWNER_UNREACHABLE。endpoint身份或协议不匹配时先拒绝再发送任务数据；不重放未知副作用。pending、session-open、turn settled与成功查询均不是业务验证通过。
