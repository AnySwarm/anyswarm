---
title: 发布与迁移
description: 发布与迁移 · AnySwarm Program SDK
section: 开发指南
order: 14
---

## 安装 0.8.0 候选包

使用 Node.js 22.19+ 和已审查的归档。将下方路径换成绝对路径，安装前先核对提供的 SHA-256。示例无需凭据或模型。源码用户可[从源码构建](quickstart.md)。

```sh
archive='/absolute/path/to/anyswarm-core-0.8.0.tgz'
consumer="$(mktemp -d)" &&
cd "$consumer" &&
npm install --prefix "$PWD" --offline --ignore-scripts --no-audit --no-fund "$archive" &&
cli="$PWD/node_modules/.bin/anyswarm" &&
"$cli" --version &&
cp node_modules/@anyswarm/core/examples/swarm-program/cli.ts program.mts &&
"$cli" run ./program.mts --input '"draft"' --record review.json &&
"$cli" inspect review.json &&
"$cli" verify review.json
```

应看到版本 `0.8.0`、三次激活，以及 `completed`、`stopped`、`released` 和 `consistent`。每次使用新记录路径。把 TypeScript 复制到 node_modules 外，Node 才能剥离类型。正式包公开并验证后，可用 `npm install --save-exact @anyswarm/core@0.8.0` 安装。

## 从 npm 0.7.0 迁移

主线部分提交（如 [fc6580f4](https://github.com/AnySwarm/anyswarm/tree/fc6580f41da8517f370d5e8545fead540667c440)）虽然显示 0.7.0，已经采用 Program API。切换前核对源码提交、归档摘要和 CLI 路径。保留原二进制、读取器和私有记录。先用原部署结束旧 Run、核对资源回收，保留所有未解决的状态。单独安装新版，使用新的私有目录，重新设置权限与限额。验证停止和回收后再迁入工作。回滚时先结束新版 Run，再用旧二进制打开原有状态。

| npm 0.7.0 或部署环境 | 0.8.0 兼容性 |
| --- | --- |
| Runtime、Harness、Service、RPC、Trace 服务 | 已移除。改用 Program、Host 和 Medium。用 `run` 运行 ESM Program。`recover` 仅支持符合条件的固定拓扑 Program。 |
| 顶层 `start`、`send`、`close` 等旧别名 | 改用 `anyswarm swarm <action>`，更新参数、请求 ID 和启动回执。在线状态用 `swarm inspect --run LAUNCH`，独立的 `inspect` 与 `verify` 只读取离线 Program 记录。 |
| Codex 插件 | 九个 MCP 名称保留，协议已变化。卸载和按需重装 0.2.0 见 [CLI 兼容说明](reference/cli.md)。可独立使用 CLI。 |
| Git 与存储 | 子目录共享发现范围，兄弟工作树相互独立。借用目录可见未提交与未跟踪文件。托管项目在关闭后保留。写入者退出证据不足时必须保留待处理租约。 |
| Linux | 本地 Codex 要求 procfs、pidfd、Python 3，默认使用 ChatGPT 登录。Shell 默认为 workspace-write，未启用项目限定时可读取更广范围。托管 Docker 要求受支持的同机 Linux 部署并单独配置成员。 |
| Linux Gateway | 使用 `--auth-mode gateway --provider NAME`。启动轮次前须核对本地配置及原生线程内外两处提供方。模型单独选择，认证失败不自动切换。 |
| Linux 可选项目限定 | Host 将 `ANYSWARM_CODEX_PROJECT` 设为借用项目的规范根目录。使用独立私有 `CODEX_HOME`（0700，无已保存的项目信任）、指定摘要的 Linux x64 原生 Codex 0.180.0 及专用的 `http://127.0.0.1:PORT/v1` Responses 提供方。后续客户端须保留设置。详见[客户端摘要及限制](live-swarm.md)。 |
| macOS | 仅支持 OpenAI 签名的独立 Codex 客户端。默认只读，显式 workspace-write 才能写入。仅对符合条件的根目录文件提供读、写及全文相等断言，原始 UTF-8 上限 64 KiB。无 Shell 或测试运行器。CLI 可选的本地回环路由独立认证。 |
| 其他客户端 | Pi、DSH 需要配置会话 Profile。宿主允许监管时 Claude Code、Orca 可通过 CLI 或 MCP 调用。OpenSandbox 需要独立环境。旧版集成不会自动继承。 |

参阅[后台控制](live-swarm.md)和[迁移决策](../architecture/31-program-cutover.md)。真实登录模型的任务成果与忙时即时改向仍待验证。请中断观察到的激活，确认停止再发送下一轮。即使使用托管工作区，在线输入与输出令牌数及成本也为 `null`。Codex 直连流量不计入 SDK Gateway 预算。Pi 需要显式部署，在线命令没有内置的 `--backend pi`。回环测试和旧包结果均不能证明本候选包完成真实推理。
