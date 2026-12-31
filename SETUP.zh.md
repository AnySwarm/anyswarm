# 从源码搭建 AnySwarm

[English](SETUP.md)

安装已审查的 0.8.0 归档请参阅[安装与迁移](docs/zh/latest.md)。主线的 Program 构建曾与 npm 旧版 Runtime 同为 0.7.0。核对提交和包摘要，用原部署结束旧 Run，并分开存储。

如果由编程 Agent 执行安装，请说明系统改动和模型费用。同一范围内已获授权的操作可直接执行，额外的系统改动或模型支出需要先获得授权。以下检查无需模型、凭据、容器或全局安装。

## 1. 构建本地 CLI

请在新检出的仓库根目录使用 POSIX Shell 执行以下命令。需要 Git、npm 和 Node.js 22.19 或更高版本，CI 使用 Node.js 24。请将提交 ID 与验证结果一同记录。

```sh
git rev-parse HEAD
node --version
npm --version
npm ci --ignore-scripts
npm run build
node dist/scripts/anyswarm.js --help
```

## 2. 运行并验证一个 Program

```sh
work=$(mktemp -d)
node dist/scripts/anyswarm.js run ./dist/examples/swarm-program/cli.js --input '"draft"' --record "$work/review.json"
node dist/scripts/anyswarm.js inspect "$work/review.json"
node dist/scripts/anyswarm.js verify "$work/review.json"
```

[示例](examples/swarm-program/cli.ts)通过一次变更唤醒三个读者，最多允许两个同时执行。共享 Medium 收齐三个读者的提交后，发出触发 Run 结束的变更。

所有命令都应成功退出。`inspect` 输出中，`usage.activations` 应为 `3`，`outcome` 应为 `completed`，`execution` 应为 `stopped`，`resources` 应为 `released`。离线执行 `verify` 时，`verdict` 应为 `consistent`。若退出码非零或出现 `inconclusive`，需要排查原因。每次重试请使用新的记录路径，CLI 会拒绝覆盖已有文件。

## 3. 改写示例

参阅 [Program 编写指南](docs/zh/swarm-program.md)。CLI 会导入可信的 ESM 模块。该模块默认导出 Program，并具名导出 `options` 和 `limits`。用 `--input` 传入 JSON，标准输出留给 CLI 报告。切勿在命令行参数中传递凭据，请妥善保管记录文件。

受监管的进程适配器和 Codex 适配器还需要 Linux、procfs、pidfd 支持以及兼容的 `/usr/bin/python3`。它们执行的可信命令拥有宿主机访问权限。启用前请阅读[信任模型](SECURITY.md)。调用真实模型前，请确认服务提供方、任务和预算已获授权。

macOS 的[受控 Codex](docs/zh/live-swarm.md) 仅支持签名的独立客户端和受限文本工具，不能执行 Shell。
