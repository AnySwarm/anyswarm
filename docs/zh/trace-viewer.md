---
title: 观测与调试（Trace Viewer）
description: 使用内置零依赖浏览器 Trace Viewer（anyswarm trace）缩放回放多 Agent 泳道时间线、跨 Agent 协作交接、模型上下文与导出文件。
section: 核心构件
order: 8
---

标准 Harness Session 会保存 Run 报告，每个实际创建的 Runtime 则写入自己的结构化轨迹。内置的 **Trace Viewer**（`anyswarm trace`）让你直接在浏览器里检查已记录的 Runtime 活动，**无需安装任何额外前端依赖**。Harness 也可能在创建 Runtime 前完成或失败；这种报告的查看方式见下文版本说明。

上方回放的是在独立 VM 上针对 [p-limit `a8a6fbec`](https://github.com/sindresorhus/p-limit/tree/a8a6fbec4e0e866d6d779b10889bb4f5567e70eb) 完成的一次 Subagents 仓库交接。Root 和两个子成员通过 Pi 与 OpenSandbox 发出了 28 次 GPT-6.1 Sol 请求。公开回放选取同一次运行的输入、模型和 Service 元数据，省略消息正文、提示词、工具事件及私有 Runtime 文件。

打开 **产物与文件** 可查看原始 `report.md`（12,093 字节）和 SHA-256。独立 VM 核验了导出字节与资源清理。通用 Harness 记录的验收状态是 `not-run`，报告结论仍需对照源码判断。[VM 验收记录](https://github.com/AnySwarm/anyswarm/issues/358#issuecomment-7385075753)

无需安装即可操作。

- **切换展示视图**：通过外侧顶栏按钮在 **泳道时间线**、**运行事件** 与 **产物与文件** 之间切换，或点击 **打开完整版 ↗** 使用 Run 列表与搜索。
- **泳道缩放与平移**：在泳道上滚动滚轮即可围绕光标精确缩放，拖拽泳道或缩略小地图平移，也可使用 `W`/`S`（缩放）、`A`/`D`（平移）和 `0`（重置）。
- **悬浮与点击检视**：鼠标悬浮任意色块可查看记录中的耗时与摘要；点击任意色块会在右侧滑出 **Evidence Inspector**，支持 **Structured** 与 **Raw JSON** 两种查看方式。

## 1. 本地启动 `anyswarm trace`

标准 CLI 和 `createHarnessSession()` 的默认根目录是 `${XDG_STATE_HOME:-$HOME/.local/state}/anyswarm/runs`。在已安装 SDK 的项目中，用项目内 CLI 打开该目录：

```bash
# 查看标准 Harness 的默认输出目录
./node_modules/.bin/anyswarm trace --root "${XDG_STATE_HOME:-$HOME/.local/state}/anyswarm/runs" --port 8787 --open

# 仅在 Run 显式使用 --output-dir ./runs 或 outputRoot: './runs' 时
./node_modules/.bin/anyswarm trace ./runs --port 8787
```

全局安装时，可把 `./node_modules/.bin/anyswarm` 换成 `anyswarm`。CLI 的 `--output-dir` 和 Harness Session 的 `outputRoot` 会覆盖默认值。默认目录不可用或位于被采集的工作区内时，Harness 可能改用私有临时目录；此时使用实际打印的回放命令，或把保存结果中 `reportPath` 所在的目录传给 `--root`。

在浏览器打开 `http://127.0.0.1:8787`。Trace Viewer 读取存盘文件，**不需要 Docker、OpenSandbox 或模型密钥**。`--port 0` 会选择可用端口，以启动时打印的 URL 为准。公开 npm **0.5.2** 要求根目录已经存在；新增 Run 后需要手动刷新列表，发现运行依赖 `runtime.json`。选中的 Runtime 可以通过 SSE 实时更新。若该次 Run 只有 `project-run.json`，在 0.5.2 中请直接读取报告文件。

### 0.6.0 的 Run 发现功能

0.6.0 纳入了 [#360](https://github.com/AnySwarm/anyswarm/issues/360) 的 Run 发现和报告查看改进。

- 不传根目录的 `anyswarm trace` 使用标准 Harness 状态目录。目录尚不存在时进入等待状态，页面显示正在读取的实际路径。
- 页面可见时约每两秒检查新增 Run。列表更新保留当前 Run、筛选、时间窗口和键盘焦点；读取失败时保留上次成功的列表，并显示错误。
- 尚未确认匹配的 Runtime 关联时，也可打开有效的 `project-run.json`。**Files & results** 展示报告中已有的业务结果、原因、失败、返回值、验收、导出和清理事实。缺口说明会区分身份缺失、记录不可用和关联无法确认等情况，不代表其他位置一定没有 Runtime。页面不会补出 Agent 数量、时间线、费用或耗时；一致且唯一的 Runtime 关联会提供跳转入口。

## 2. 远程 Linux 服务器查看（SSH 端口转发）

由于沙箱跑在 Linux 执行宿主机上，推荐只监听回环地址 `127.0.0.1`，再通过 SSH 转发到你本机浏览器：

```bash
# 在 Linux 宿主机上启动
anyswarm trace --root /path/to/runs --port 8787

# 在你的本机电脑上执行端口转发
ssh -N -L 8787:127.0.0.1:8787 user@your-linux-host
```

随后在本机访问 `http://127.0.0.1:8787`。运行记录包含私有提示词与源码，请始终通过 SSH 转发查看，不要直接暴露公网端口。

## 3. 报告与 Runtime 文件保存在哪里？

标准 Harness 将 `project-run.json` 保存在 `<root>/<runId>/`。Harness 使用该目录作为 Runtime 输出根时，Runtime 文件位于 `<root>/<runId>/<runtimeId>/`。

直接调用 SDK 的 `createRuntime()` 仍须显式设置 `outputDir`，轨迹写入 `<outputDir>/<runtimeId>/`。用 `./node_modules/.bin/anyswarm trace --root <outputDir>` 打开该目录；Harness 的状态目录默认值不会替直接 SDK 程序选择输出目录。下表路径均相对于 Runtime 目录：

| 路径 | 内容 |
| --- | --- |
| `runtime.json` | 本次运行的生效配置、Agent 汇总与最终清理回执（`cleanup: complete \| pending`） |
| `evidence.jsonl` | 宿主机按时间记录的生命周期事件账本（启动、发消息、收束、中断、停止与管理操作） |
| `service-calls.jsonl` | 经 Service Bridge 鉴权的全部 Service 调用入参、结果、耗时与错误 |
| `service-states.jsonl` | Service 导出身份、框架导出时间窗、状态与文件引用 |
| `service-state.<id>.<uuid>.json` | close/retire 时导出的公开状态，以及 Service 提供的采集信息和展示配置 |
| `model-trace/` | 经 Model Gateway 转发的原始 Responses / Chat Completions 请求与流式响应 |
| `<agentId>/session/` 与 `artifacts/` | 归档的 Pi / Codex 原生会话与 `Profile.collect` 导出的工作区文件 |
| `harness-report.json` | Harness 写入的业务结果与验收报告（如有） |

在 Run 顶部打开 **Service states**，或选择一条 Service 调用，即可检查已导出的状态。详情显示导出状态、实例身份和框架导出时间窗。Service 主动提供采集时间和业务版本后才显示对应值。未提供状态、采集失败、内容截断和文件缺失分别保留状态。close/retire 快照展示自己的观测时间窗，查看较早调用时也会保留该说明。Service 可以提供数据形式的摘要和表格，原始 JSON 同时可读。持久 Board 示例提供条目数与 Entries 表格。[运行 Board 示例](../../examples/services/persistent-board/README.md)。

在**文件与结果**中，打开带 SHA-256 的归档文件会核对原记录版本。**加载后续 64 KB**从上一页字节边界续读，**复制**包含已加载的全部文本。网站回放可以只保留部分文件预览，剩余内容可在已安装的 Viewer 中打开原 Run 查看。

打开 **Services** 可查看调用 Agent、Service 操作，以及有证据的接收 Agent 或共享端点。点击操作可进入对应 Events，点击 Agent 可检查配置。Profile 授权与实际观测到的活动分别显示。

## 4. 在长任务中检索

顶部的 **Model / Service / Tool** 统计覆盖整次 Run，不受当前时间窗口影响。一次模型请求、Service 调用尝试或工具执行各计一次，开始与结束事件不会重复计数。缺少原生工具边界的旧格式 Run 使用归档 Session 中的工具结果计数，结果缺少时间戳也会计入。

在 **Duration** 视图中，密集窗口用密度图覆盖整个所选时段。点击密度条或放大可以查看单条记录，每次最多加载 1,000 条明细。开启 **Raw tracks** 可显示通过记录 ID 关联到 Service 调用的成功工具包装层，密度图仍覆盖整个窗口。在 **Search full Run: names or IDs…** 中搜索工具名称、Service 操作、Agent、模型名称或请求／操作 ID，可以找到当前窗口以外的记录；点击结果即可定位到相应时间并打开原始证据。**Events** 页也在整次 Run 内检索，并先组合 Agent、类型与搜索条件再分页；匹配总数覆盖所有页面。

搜索不区分大小写，范围为名称与身份标识，也包含通用 Service `invoke` 调用里的 `input.tool` 名称。搜索不会下载或扫描整段提示词、工具参数和 SSE 响应；这些正文在选中原始记录后按需加载。开启 **Follow live** 时，新增记录会更新当前检索页和匹配总数。旧记录即使没有时间戳也能被检索和查看，但不会被推测放到某个时间位置。

---

**下一步**：进入「动手实战」，先亲手跑通 **[搭建第一个 SDK Harness](first-harness.md)**，再构建并行调研的 **[多智能体 Swarm Harness](build-your-harness.md)**！

## 核对配置、失败和可分享的证据

打开 Agent 详情，可以分别查看 Profile 意图、已经记录的 spawn 覆盖、资源哈希和执行器配置观测。每条观测都能回到原记录。启动配置和本次启动参数的 prompt 哈希固定展示，其他配置记录显示最近 100 条。Run 保存了本地 Worker 构建信息时，Agent 详情也会显示镜像 ID、执行器版本和构建指纹。单次模型请求有独立的证据，详情展示 Responses 的 instructions/input 或 Chat messages，以及 reasoning、工具 schema、实际 token 上限和 before/after 差异。大记录会标明截断，并提供原文件的分段读取入口。

页头分别展示应用报告的业务结果、Runtime 状态、清理情况和最后记录的活动时间。展开失败或未知记录列表，可以跨页、跨时间范围定位原始证据。在 **Files & results** 中，应用验收、产物可用性、导出状态和待清理资源各自显示。

Harness 显式提供成员映射时，**Member groups** 按逻辑成员归并实例活动。点击成员泳道可展开该成员的实例，也可切换到 **Instances**。**Collaboration** 保留原 UUID、创建和替换时间、已知原因以及证据入口。应用声明的发布、读取、采用和验收使用各自的事实标签及对象版本，缺失的关联会显示为证据缺口。

在详情面板点击 **Copy link**，链接会保留 Run、页签、结构化筛选、时间范围和选中的证据。自由输入的搜索词只保存在当前浏览器，刷新、前进和后退时可以恢复。接收者需要能访问同一个 Viewer 和运行记录。打开交接文件时，Viewer 会核对当前文件的 SHA-256。文件已更改或丢失时会显示证据缺口，原业务验收记录仍可查看。
