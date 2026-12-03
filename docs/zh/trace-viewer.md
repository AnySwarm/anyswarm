---
title: 观测与调试（Trace Viewer）
description: 使用内置零依赖浏览器 Trace Viewer（anyswarm trace）缩放回放多 Agent 泳道时间线、跨 Agent 协作交接、模型上下文与导出文件。
section: 核心构件
order: 8
---

每一次 `anyswarm` 运行都会将结构化轨迹写入 `outputDir/<runtimeId>/`。内置的 **Trace Viewer**（`anyswarm trace`）让你直接在浏览器里回放已完成或正在进行的 Run，**无需安装任何额外前端依赖**。

上方使用实际 Viewer 展示内置 `release-notes` **测试素材**。这是合成记录的交互式回放，不是实时模型会话，也不能证明真实仓库任务通过验收。预览、Service 记录和文件来自同一份素材；本页不据此宣称研究结果或已导出的源码 Diff。无需安装即可操作：

- **切换展示视图**：通过外侧顶栏按钮在 **泳道时间线**、**协作交接** 与 **产物与文件** 之间切换，或点击 **打开完整版 ↗** 进入完整工作台（含左侧 Run 列表与全量事件账本）。
- **泳道缩放与平移**：在泳道上滚动滚轮即可围绕光标精确缩放，拖拽泳道或缩略小地图平移，也可使用 `W`/`S`（缩放）、`A`/`D`（平移）和 `0`（重置）。
- **悬浮与点击检视**：鼠标悬浮任意色块可实时查看模型/工具耗时与摘要；点击任意色块会在右侧滑出 **Evidence Inspector**，支持 **Structured** 与 **Raw JSON** 两种查看方式。

## 1. 本地启动 `anyswarm trace`

把 `anyswarm trace` 指向包含多次运行的父目录（自动发现目录内所有 Run，包括新启动的）或单个 Run 目录：

```bash
# 查看某个 Harness 的全部运行记录
anyswarm trace --root ./runs --port 8787 --open

# 也可以直接把目录作为位置参数传入
anyswarm trace ./runs --port 8787
```

在浏览器打开 `http://127.0.0.1:8787`。Trace Viewer 只读取本地文件，**不需要 Docker、OpenSandbox 或模型密钥**；对正在进行的 Run 会通过 SSE 自动实时刷新。

## 2. 远程 Linux 服务器查看（SSH 端口转发）

由于沙箱跑在 Linux 执行宿主机上，推荐只监听回环地址 `127.0.0.1`，再通过 SSH 转发到你本机浏览器：

```bash
# 在 Linux 宿主机上启动
anyswarm trace --root /path/to/runs --port 8787

# 在你的本机电脑上执行端口转发
ssh -N -L 8787:127.0.0.1:8787 user@your-linux-host
```

随后在本机访问 `http://127.0.0.1:8787`。运行记录包含私有提示词与源码，请始终通过 SSH 转发查看，不要直接暴露公网端口。

## 3. `outputDir/<runtimeId>/` 里记录了什么？

| 路径 | 内容 |
| --- | --- |
| `runtime.json` | 本次运行的生效配置、Agent 汇总与最终清理回执（`cleanup: complete \| pending`） |
| `evidence.jsonl` | 宿主机按时间记录的生命周期事件账本（启动、发消息、收束、中断、停止与管理操作） |
| `service-calls.jsonl` | 经 Service Bridge 鉴权的全部 Service 调用入参、结果、耗时与错误 |
| `service-states.jsonl` | Service 导出身份、框架导出时间窗、状态与文件引用 |
| `service-state.<id>.<uuid>.json` | close/retire 时导出的公开状态，以及 Service 提供的采集信息和展示配置 |
| `model-trace/` | 经 Model Gateway 转发的原始 Responses / Chat Completions 请求与流式响应 |
| `<agentId>/session/` 与 `artifacts/` | 归档的 Pi / Codex 原生会话与 `Profile.collect` 导出的工作区文件 |
| `harness-report.json` | 内置 Harness 生成的业务结果与验收报告 |

在 Run 顶部打开 **Service states**，或选择一条 Service 调用，即可检查已导出的状态。详情显示导出状态、实例身份和框架导出时间窗。Service 主动提供采集时间和业务版本后才显示对应值。未提供状态、采集失败、内容截断和文件缺失分别保留状态。close/retire 快照展示自己的观测时间窗，查看较早调用时也会保留该说明。Service 可以提供数据形式的摘要和表格，原始 JSON 同时可读。持久 Board 示例提供条目数与 Entries 表格。[运行 Board 示例](../../examples/services/persistent-board/README.md)。

## 4. 在长任务中检索

顶部的 **Model / Service / Tool** 统计覆盖整次 Run，不受当前时间窗口影响。一次模型请求、Service 调用尝试或工具执行各计一次，开始与结束事件不会重复计数。缺少原生工具边界的旧格式 Run 使用归档 Session 中的工具结果计数，结果缺少时间戳也会计入。

时间线一次最多绘制 1,000 条记录，平移或缩放会从完整索引加载相应时间范围。在 **Search full Run: names or IDs…** 中搜索工具名称、Service 操作、Agent、模型名称或请求／操作 ID，可以找到当前窗口以外的记录；点击结果即可定位到相应时间并打开原始证据。**Events** 页也在整次 Run 内检索，并先组合 Agent、类型与搜索条件再分页；匹配总数覆盖所有页面。

搜索不区分大小写，范围为名称与身份标识，也包含通用 Service `invoke` 调用里的 `input.tool` 名称。搜索不会下载或扫描整段提示词、工具参数和 SSE 响应；这些正文在选中原始记录后按需加载。开启 **Follow live** 时，新增记录会更新当前检索页和匹配总数。旧记录即使没有时间戳也能被检索和查看，但不会被推测放到某个时间位置。

---

**下一步**：进入「动手实战」，先亲手跑通 **[搭建第一个 SDK Harness](first-harness.md)**，再构建并行调研的 **[多智能体 Swarm Harness](build-your-harness.md)**！

## 核对配置、失败和可分享的证据

打开 Agent 详情，可以分别查看 Profile 意图、已经记录的 spawn 覆盖、资源哈希和执行器配置观测。每条观测都能回到原记录。启动配置和本次启动参数的 prompt 哈希固定展示，其他配置记录显示最近 100 条。Run 保存了本地 Worker 构建信息时，Agent 详情也会显示镜像 ID、执行器版本和构建指纹。单次模型请求有独立的证据，详情展示 Responses 的 instructions/input 或 Chat messages，以及 reasoning、工具 schema、实际 token 上限和 before/after 差异。大记录会标明截断，并提供原文件的分段读取入口。

页头分别展示应用报告的业务结果、Runtime 状态、清理情况和最后记录的活动时间。展开失败或未知记录列表，可以跨页、跨时间范围定位原始证据。在 **Files & results** 中，应用验收、产物可用性、导出状态和待清理资源各自显示。

Harness 显式提供成员映射时，**Member groups** 按逻辑成员归并实例活动。点击成员泳道可展开该成员的实例，也可切换到 **Instances**。**Collaboration** 保留原 UUID、创建和替换时间、已知原因以及证据入口。应用声明的发布、读取、采用和验收使用各自的事实标签及对象版本，缺失的关联会显示为证据缺口。

在详情面板点击 **Copy link**，链接会保留 Run、页签、结构化筛选、时间范围和选中的证据。自由输入的搜索词只保存在当前浏览器，刷新、前进和后退时可以恢复。接收者需要能访问同一个 Viewer 和运行记录。打开交接文件时，Viewer 会核对当前文件的 SHA-256。文件已更改或丢失时会显示证据缺口，原业务验收记录仍可查看。
