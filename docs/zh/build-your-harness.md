---
title: 实战：构建多智能体 Swarm Harness
description: 动手搭建一套真正的并行多智能体调研 Swarm——3 名并行研究员通过共享黑板自由探索、互相检索引用，再由综合员整合输出并回放轨迹。
section: 动手实战
order: 10
---

本教程沿用[第一个 SDK Harness](first-harness.md)的项目依赖与公开 Harness 接口。三个 Agent 并行审阅项目，读取和引用同伴发现，再由汇总 Agent 生成和导出经验证的 `report.md`。

## 安装示例

在空目录中按[第一个 Harness 的安装步骤](first-harness.md#2-安装并连接)安装公开 SDK 或已校验的候选归档，准备 Worker 并配置流式 Responses 端点。从该安装包复制配套源码与编译配置。

```bash
sdk=node_modules/@anyswarm/core
[ -d "$sdk" ] || sdk=node_modules/@anyswarm/anyswarm
example="$sdk"/examples
cp "$example"/parallel-swarm/{board.ts,board-service.ts,harness.ts} .
cp "$example"/first-harness/tsconfig.json .
```

如果已经在其他目录复制过 First Harness，为这个 Harness 另建空目录。SDK、示例源码与编译配置均使用同一安装包的版本。编辑当前仓库源码时，先安装与该源码匹配的[候选归档](../../examples/README.md#run-an-example-from-its-directory)，再复制其中的示例。

## 通过 Service 共享发现

`FindingsBoard` 记录发现、作者和引用。`boardService` 提供带 schema 的 `publish` 和 `search`，从已验证的调用身份记录作者，并提供状态导出。研究 Agent 可写入和查询。汇总 Agent 可以查询看板，在自己的工作目录写报告。

## 并行运行两轮

两轮都使用 SDK 公共的 `runInput`。每个空闲 Agent 同时只接收一个输入，使用唯一请求 ID 和有界等待。第一轮使用用户的 prompt。第二轮要求阅读并引用同伴发现。Harness 会检查每一轮的新增发现，停止研究 Agent，再启动汇总 Agent。

调度器需要在一轮期间为每个 Agent 保留排他的输入窗口。不同 Agent 可以并行。如果无法确定输入是否接纳或执行是否完成，先查询 Runtime 状态，再核对原请求或关闭受影响的 Runtime。取消等待不会停止 Worker。中断与清理接口见 [Runtime](runtime.md)。

## 运行并检查报告

```bash
./node_modules/.bin/tsc
mkdir -p input
printf 'export const cache = new Map<string, string>();\n' > input/cache.ts
./node_modules/.bin/anyswarm --harness ./dist/harness.js --cwd ./input \
  --prompt '检查 cache.ts 的资源风险并发布具体发现。' --output-dir ./runs
./node_modules/.bin/anyswarm trace --root ./runs
```

Harness 检查审阅轮有新增发现，并独立验证导出的 `report.md`。在最终结果的 `artifacts` 中检查文件和哈希，另外查看 `cleanup.status`。同一个 Harness 默认导出也可传入 `createHarnessSession` 或通过 RPC 加载。
