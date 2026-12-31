---
title: 从源码运行 Program
description: 从源码运行 Program · AnySwarm Program SDK
section: 开发指南
order: 2
---

本候选包支持 Linux 本地 Codex（需要 procfs、pidfd 和 Python 3）及受支持 Linux 主机上的托管 Docker。macOS 仅提供受控 Codex 和项目根目录文本工具，不提供 Shell。真实登录模型验收（R10）受阻。成员忙碌时，请中断观察到的 activation，确认停止后再发送下一轮指令。真实模型执行中的即时转向尚未验证。

从当前对话启动和重新接管团队，请先阅读[后台 Codex 团队](live-swarm.md)。以下保留零模型 SDK 编写者路径。


在仓库根目录使用 Node.js 22.19 或更新版本。示例不需要模型凭据。每次运行使用新的记录文件名。历史稳定包的命令和当前源码不同。

```sh
npm ci
npm run build
node dist/scripts/anyswarm.js run ./dist/examples/swarm-program/cli.js --input '"draft"' --record review.json
node dist/scripts/anyswarm.js inspect review.json
node dist/scripts/anyswarm.js verify review.json
```

三个读者共用两个执行名额。每个人都读取一次变化。只有第三个不同身份提交后，受管事务才发布完成事件。核对 `completed`、`stopped`、`released` 和 `consistent`。

构建完成后，可以在空目录里用相同归档验收安装。把 TypeScript 示例复制到 `node_modules` 外部，使用 ESM 扩展名。

```sh
(
  set -e
  candidate="$(mktemp -d)"
  npm run pack:release -- "$candidate" --skip-build
  consumer="$(mktemp -d)"
  cd "$consumer"
  npm install --prefix "$PWD" --offline --ignore-scripts --no-audit --no-fund "$candidate"/*.tgz
  cp node_modules/@anyswarm/core/examples/swarm-program/cli.ts ./team.mts
  ./node_modules/.bin/anyswarm run ./team.mts --record record.json
  ./node_modules/.bin/anyswarm inspect record.json
  ./node_modules/.bin/anyswarm verify record.json
)
```

接下来可以[调整团队](first-harness.md)。

## 确认启动状态

在开发版用 `startSwarm` [启动两个脚本成员](swarm-program.md)。拿到句柄后，准备阶段也能停止运行。发送输入前等待 `run.ready()`。若准备失败，用 `await run.result()` 查看回收证据。

接入已有检查器见[接入 Python Judge](agents.md)。被动运行由调用方停止。只有固定批次才使用 `until: 'initial-turns'`。仅在使用 MCP 适配器时需要另外安装 MCP 客户端。
