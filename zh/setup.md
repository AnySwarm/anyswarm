# 配置当前 Codex 对话的后台团队

本文对应尚未发布的 #426 开发候选版本。不要安装 npm latest 后假定它包含新接口；升级前用原二进制结束 0.7 Run。验收和发布缺口见 https://github.com/AnySwarm/anyswarm/issues/426。

先只读检查 Node.js 22.19+、真实 Codex executable、所选账户已有的 ChatGPT 登录、项目/worktree、未提交修改和现有 Run。不要打印或复制凭据、修改账户配置、安装 Docker；模型推理需要用户授权。

仅支持 Linux 本地 Codex（procfs、pidfd、/usr/bin/python3）及受支持 Linux 主机上的托管 Docker。macOS 不受支持。R10 已登录模型验收受阻，真实忙时改向、模型效果、新插件安装和交互界面尚未验收。

预检到此停止。仅在用户另行授权安装后继续。候选包与稳定版都标为 0.7.0。请从维护者获得批准的 tgz，将 CANDIDATE 设为该文件的绝对路径。没有文件、来源不明或摘要不符时停止。记录摘要并核对[验收记录](https://github.com/AnySwarm/anyswarm/issues/426#issuecomment-8222638148)。启动前另行确认目标、工作范围、截止时间和费用预算。

```sh
(
  set -e
  test -f "${CANDIDATE:?}"
  expected=d1dfe989d21f3cf05ae1b22dc59f66ea3068fd26f0dcb077b7d3674ebac116d1
  printf '%s  %s\n' "$expected" "$CANDIDATE" | sha256sum --check -
  npm install -g "$CANDIDATE"
)
```

仅安装成功后继续。

```sh
anyswarm swarm --help
codex plugin marketplace add "$(npm root -g)/@anyswarm/core"
codex plugin add anyswarm@anyswarm-local
```

新激活插件在后续会话加载。当前对话在宿主允许后台执行时可以直接调用 CLI；只转移简明目标、发现、约束、验证和预算，不复制整个父历史。九个动作是 start/create/list/inspect/spawn/send/interrupt/stop/close。响应丢失后用相同 requestId 和参数重试，先查回执，不重复建队。

本地不需要 Docker 或新 API key。引用已有登录目录，为成员新建 thread，核验 read-only/workspace-write、关闭网络并排除额外临时可写目录；说明共享账户/rollout 状态和相同 UID 的受信任边界。受限 Codex shell 可能回收 detached 后代；使用已加载 MCP，或沙箱生命周期之外的独立监督终端。不支持的启动必须明确显示，不能静默重放。

borrowed 共享当前 dirty/untracked 项目；managed 为全组只导入一次并保留。撤回范围先 fence 全部受影响 writer，再替换；unknown 阻止冲突重派。不自动 commit、reset、merge、删除项目或复制凭据，不把本地登录转交远端，不声称 Host 透明崩溃恢复。

业务验证独立于 turn 完成：展示初始 dirty 基线后的观察变化、稳定输入上的检查退出码、过期或未测结果、保留文件、writer/resources 和未知 token/费用。脚本测试不替代真实模型验收。成员忙时先 inspect，按 Host activation 执行 interrupt，确认停止后再发送下一轮。参阅[完整流程](./live/)。

自定义隔离工作流继续走 SDK Program 指南，不恢复移除的 Harness setup aliases。卸载插件：`codex plugin remove anyswarm@anyswarm-local`；安装批准候选包后在后续会话激活，不接管旧 live 注册表。
