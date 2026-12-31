---
title: 从当前 Codex 对话启动团队
description: 启动、重新接管和调整有界后台协作
section: 快速开始
order: 2
---

本文对应 **#426 的开发候选包**，不是已发布的 0.7 CLI。升级前先用旧二进制关闭旧 Run。[#426](https://github.com/AnySwarm/anyswarm/issues/426) 保留真实登录、macOS 和发布验收缺口；脚本测试通过不等于真实模型验收通过。

需要 Node.js 22.19+ 和已安装、已登录的 Codex。Core 和控制服务没有运行时 npm 依赖。

本候选包支持 Linux 本地 Codex（需要 procfs、pidfd 和 Python 3）及受支持 Linux 主机上的托管 Docker。macOS 仅提供受控 Codex 和项目根目录文本工具，不提供 Shell。真实登录模型验收（R10）受阻。成员忙碌时，请中断观察到的 activation，确认停止后再发送下一轮指令。真实模型执行中的即时转向尚未验证。

## macOS 受控 Codex

使用非 root 账户、系统 Python 3 和 Git，在 PATH 中提供由 OpenAI 签名的独立 Codex 可执行文件。默认只读，CLI 和 MCP 默认都使用已有的 ChatGPT 登录。同一工作树和控制目录下，可从任一客户端启动并由另一端查询。

```sh
anyswarm swarm start --backend codex --count 2 --time-ms 120000 \
  --permission workspace-write --goal '检查 notes.txt，将修订版写入 reviewed.txt'
```

`project_read` 读取文本，`project_check` 比较文件全文与预期字符串，不执行代码。只有显式指定 `--permission workspace-write` 才开放 `project_write`。仅接受项目根目录下当前用户拥有的非隐藏、非可执行 UTF-8 普通文件，文件名限单段 ASCII，按 JSON 转义前的 UTF-8 字节计，最大 64 KiB。拒绝链接及常见凭据文件名，替换后的权限为 0600。敏感资料应留在项目外，避免同时修改同一文件。不能运行 Shell 或测试脚本，不能指定自定义部署、启动程序或账户目录参数。

如需使用经过认证的本机 Responses 服务，CLI 可显式指定 `--responses-url http://127.0.0.1:端口/v1 --model 模型`，并在环境中提供专用的 `ANYSWARM_RESPONSES_KEY`。该服务会收到模型输入和工具结果，请只使用可信端点。这条路径不使用 ChatGPT 账号，不会自动回退。当前验证使用回环协议夹具，真实登录推理尚未验收。

本地账号目录不存在时，CLI 在启动前返回 `MISSING_LOGIN`。无权访问目录时返回 `DENIED`。新团队接管后，使用先前请求 ID 和相同参数重试仍会返回原启动回执，不影响新团队。

若托管导入失败或准备超时，且最后一条变更为 `managed.preparation-failed-before-start`，请修正导入文件的选择或延长期限，在同一项目下使用新请求 ID 启动。重试原 ID 仍返回原回执。缺少该证据的历史失败可能继续阻止接管。

统一使用同一个控制目录。资源处于 pending 时保留项目及注册表。退出证据缺失时，即使 PID 已消失也拒绝重占。

## Linux 与通用客户端配置

```sh
npm install -g /path/to/verified-anyswarm-candidate.tgz
anyswarm swarm --help
codex plugin marketplace add "$(npm root -g)/@anyswarm/core"
codex plugin add anyswarm@anyswarm-local
```

[新激活插件在后续 Codex 会话中加载](https://learn.chatgpt.com/docs/plugins)。已经解释完任务的当前对话，在宿主允许后台执行时可以直接调用 CLI，不必重新解释或新开对话。只传递目标、已有发现、约束、验证方式和预算，不复制整个父对话历史。

```sh
anyswarm swarm start --request-id upgrade-regressions \
  --goal '复现 SDK 回归，补测试并修复。保留我的修改，文档由我负责，不要提交。' \
  --time-ms 7200000 --count 4 --max-agents 6 --max-concurrent 4 --continue
anyswarm swarm list
anyswarm swarm inspect --run LAUNCH --client my-review
```

保存返回的 launch、requestId 和实际截止时间。回执表示可查询的准备状态；分配完成后才有真实 Run ID。丢失响应时用**相同 requestId 和参数**重试；同一键换参数会冲突，原截止时间不会延长。不要用新 request 绕过未释放的 writer。

默认 borrowed 使用当前 Git worktree，包括未提交和未跟踪文件；所有成员直接共享这一个目录。用户可以同时编辑，报告只描述观察到的变化，不把所有变化归给成员。没有自动 commit、reset、merge 或删除工作区。`--workspace managed` 一次导入 Git 选择的跟踪文件和未忽略文件到保留存储；拒绝符号链接、私密文件名和超限输入。Docker 需要显式受信任 `--deployment /absolute/deployment.mjs` 选择 #423 的 managed 环境；本地登录不会转交 Docker 或远程环境。

本地成员引用已存在的 ChatGPT 登录目录，不复制凭据。provider/model 来自所选账户配置，也可显式传 `--provider`、`--model`、`--effort`。Linux 上的非默认登录目录或 PATH 包装脚本需要明确 `--codex-binary /absolute/codex`、`--account-directory /absolute/account`。只有 API 路由的配置不算本地 ChatGPT 登录验收。鉴权失败不偷偷换模型或认证方式。

Linux 在 Linux 上，已配置的本机 API Gateway 可以显式使用 `--auth-mode gateway --provider PROVIDER --model MODEL`。provider 名称必须能在所选本地 Codex 配置中解析。Gateway 模式仍执行受信任账户目录、sandbox、可写根目录、审批和项目边界检查，不接受目标文本、项目文件或模型工具提供的 URL、凭据或认证配置。默认的 `auth-mode chatgpt` 仍要求 `account/read` 返回 ChatGPT 账户。缺少 provider 或 provider 与配置不匹配时，在 `turn/start` 前明确失败，认证方式之间不会静默回退。

默认请求 workspace-write，关闭网络写权限并排除 `/tmp` 和 TMPDIR。`--permission read-only` 也禁止控制服务在项目中创建目标文件。真实 sandbox 返回值在推理前核验；所有审批请求均拒绝。成员 HOME、临时目录、sqlite、日志和会话绑定独立；账户目录中的登录和原生 rollout 状态仍共享。相同 UID 的受信任进程之间不是敌对隔离边界。目标里“不要改某目录”的限制在已批准工作区内仍是提示性约束。

Codex 的受限 shell 可能在命令退出时回收 detached 子进程。使用已加载的 MCP 插件，或沙箱生命周期之外的独立受监督终端。十秒内无人接管的启动预留会显示 `BACKGROUND_UNAVAILABLE`，不会自动重放。受限父进程与受信任父进程必须分别验证。查询和重接不触发模型调用。

```sh
anyswarm swarm spawn --run LAUNCH --count 1 --request-id add-peer
anyswarm swarm send --run LAUNCH --message '范围调整：仅复现问题，停止源码编辑。' \
  --expected-revision 0 --redirect --request-id change-scope
anyswarm swarm interrupt --run LAUNCH --member PEER --expected-turn-id ACTIVATION --request-id interrupt-one
anyswarm swarm stop --run LAUNCH --member PEER --request-id retire-one
anyswarm swarm close --run LAUNCH --request-id close-team
```

`create` 建立有截止时间的空团队。子目录可发现同一 Run，兄弟 worktree 分开；多个候选时必须指定 `--run`。广播递增共享 revision，单人 `send --member` 不改变它。过期 revision 冲突。忙碌 Codex 的即时 steer 还需要 `--expected-turn-id` 指定观察到的 **nativeTurn**；否则排入下一 activation。`interrupt` 使用的是 **Host activation** ID。不要混用这两个 ID。重试会返回原 pending/confirmed 回执和逐成员结果。

`--redirect` 先撤销旧排队输入，再 fence 全体受影响 writer，确认停止后才替换。任何 unknown writer 阻止替换和后续增员；已经写入的文件不会回滚。close 不等待输入队列，取消准备并请求停止；pending release 仍可查询，用新的 close request 发起 reconcile。Host 丢失时只显示不可写快照，不提供透明崩溃恢复。验证 writer 和资源后才能在保留数据上显式发起新 Run。

inspect 展示 active/waiting/blocked、剩余时间、共享与成员确认 revision、初始/当前文件哈希和有界变化。`--client` 保存各客户端游标，`--cursor` 支持无状态客户端；`GAP_REFRESH` 返回完整当前快照和保留窗口。原生 final 原文不会进入控制服务私有摘要；未知 token 和费用为 `null`，不承诺精确消费上限。turn 完成不等于修复正确；需要对稳定输入独立重跑检查并核对退出码。

默认一轮后等待。`--continue` 在成员全部空闲且 `SWARM-EVIDENCE.md` 有新证据时继续；在文件中记录可复现检查、退出码和剩余事项。连续两轮没有新证据则以 `NO_NEW_EVIDENCE` 暂停，新指令可恢复。失败或拒绝的 turn 显示 blocker，不通过付费轮询继续。哈希只证明证据文件变化，不证明结论正确。总时间、单 turn、成员数、并发、activation 和队列分别受限；默认单 turn 三十分钟，长构建要明确提高 `--turn-ms`。

SDK 编写者仍可从[零模型快速开始](quickstart.md)和 [Program 指南](swarm-program.md)进入。[CLI 兼容表](reference/cli.md)解释旧命令、升级、其他 caller/worker 和离线记录边界。


另见[真实历史清理回归和构建/研究/优化示例](live-examples.md)。继续执行选择明确的剩余任务成员，受信任 deployment reviewer 记录具名独立检查；哈希变化本身从不证明验证通过。


受信任本地账户选择顺序为显式 account-directory、继承的 CODEX_HOME、最后 ~/.codex。只向本地 owner 传递账户路径，不复制凭据，不加入 Docker 成员环境。包装脚本覆盖配置时仍应明确真实 executable 和账户目录。

交接时，验证器对比检查前后的 Git 已提交文件树、未提交改动和未跟踪文件。输入改变或任一次清点不完整时，检查会标为过期，请在输入稳定后重测。两次观察之间已还原的改动和被忽略的依赖需要另行核验。

### 可选的 Linux 项目访问限制

在受信 Host 环境中把 `ANYSWARM_CODEX_PROJECT` 设为借用项目的规范绝对根目录。用 `CODEX_HOME` 指向独立的 0700 私有目录。把原生二进制本身放到 PATH，CLI 也可用 `--codex-binary`。仅支持 Linux x64 Codex 0.180.0，SHA-256 为 `046cfe6da4cb02263537141873d63f8a7b457062aabc4a47d99a08c37ccec51b`。账户、控制根和项目分别放在 /tmp 或 /home/用户名 下的不同目录中。项目中不要放 .codex、.agents 或不应由成员读取的资料。

限定模式只在当前客户端进程中将 Git 项目标记为不受信，避免自动保存项目信任。Shell 写入仍按所选权限执行。专用账户配置中不得包含 `projects` 项，即使已有条目只涉及当前项目也会拒绝执行。

专用 config.toml 只设置 model、model_provider 和唯一匹配的 model_providers 项。该项包含 name、base_url（`http://127.0.0.1:端口/v1`）、wire_api（`responses`），可选原生 experimental_bearer_token。不要复用日常账户。假设提供方名为 local，可执行 `anyswarm swarm start --auth-mode gateway --provider local --permission read-only --goal "运行 node --test" --time-ms 60000`。需要编辑时使用 workspace-write。相同环境设置适用于 swarm mcp 和绑定该工作区的 SDK localCodexProfile。后续客户端也要保留设置。配置不支持时会拒绝执行，收到启动回执后还要通过 inspect 查看成员状态。

Shell 可读取客户端的最小 Linux 运行时及指定的 Node、Codex 二进制。受信 Host 和 app-server 仍可访问账户。模型请求会替换已知路径前缀，项目内容或编码后的工具输出仍可能包含私密信息。取消环境变量会恢复原有较宽的本地权限。
