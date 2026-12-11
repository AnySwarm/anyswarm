---
title: AutoResearch
description: 旗舰案例完整拆解：看 Runtime、Services、Sandboxes、Profiles、Host Gateway 与 Trace Viewer 如何串联成一个自主多 Peer 研究闭环。
section: FLAGSHIP WALKTHROUGH
order: 9
---

**AutoResearch** 是 AnySwarm 的旗舰端到端应用，用来展示前面介绍的六大 SDK 构件如何协同工作——让多个自治 Coding Agent 并行探索、互评代码，同时**绝不轻信任何 Agent 的口头打分**。

**解决什么问题：** 给定一个代码库、一个优化或正确性目标、有限的时间与评测预算，以及一套可信的评测脚本，让多个平等的 Peer 在独立沙箱中并行提出 Patch、互相 Review，再由**宿主机**冻结候选代码并运行权威 Evaluator 打分，最终导出最优方案。

[直接打开 1 小时四 Peer 真实运行 Trace 回放 ↗](https://anyswarm.github.io/anyswarm/trace-demo/index.html?run=autoresearch-full)

> **关于本 Demo 的说明：** 这里的 AutoResearch 旨在提供一个**可快速上手的小型实验 Demo**，用来直观演示 AnySwarm 六大 SDK 构件如何端到端协同工作。我们使用 **GPT-6.1 Sol** 模型，在 **FrontierCS-2（`binary_fuse_filter`）** 基准上仅运行 **1 小时** 的四 Peer 小规模实验中，团队从空桩实现出发，经多轮候选 Patch 与 Peer Review 迭代，最终在宿主机独立权威评测中取得了 **53.07（strict PASS）** 的结果。该结果仅作为工作流演示，**并非**完整基准评测，也**不代表**任何底层模型的绝对能力。

---

## 四阶段自主研究闭环

示例还支持四个固定版本的 FrontierCS-2 任务和 FreeHand ACP 执行器。配对运行可让 Pi 与 FreeHand 使用同一个 Responses 模型，并在下一个常规轮次收到评审提醒。[任务准备](../../examples/autoresearch/README.md#use-the-pinned-comparison-tasks) · [FreeHand Worker](../../examples/autoresearch/freehand/README.md)

```text
1. 拉起隔离 Peer 沙箱      ──▶  N 个平等 Peer 在独立 OpenSandbox 容器中启动，
                                各自持有目标代码库的私有副本
            │
            ▼
2. 并行探索与 Peer Review  ──▶  Peer 在本地改代码、跑验证，通过宿主机 ResearchService
                                认领方向、提交候选 Patch 并互相 Review 代码
            │
            ▼
3. 宿主机冻结与权威评测    ──▶  宿主机对提交的 Patch 做快照与 SHA-256 冻结，
                                控制评测预算，并在 Peer 沙箱之外运行可信 Evaluator
            │
            ▼
4. 归档并导出最优解        ──▶  时间或预算到期后，宿主机执行独立 Final 评测，
                                按 Stop → Export → Delete 归档全部 Patch、Review 与 Trace
```

---

## 六大 SDK 构件如何在 AutoResearch 中串起来

### 1. Sandboxes 与 Profiles —— 隔离的平等 Peer
每个 Peer 拥有独立容器（`createSandbox`）与私有工作区副本，多个 Peer 同时尝试互不兼容的算法或重构方案时，不会互相覆盖文件或污染构建缓存。

所有 Peer 共用一个角色 Profile：允许本地写代码、受控 CPU/内存配额，且仅被授权调用 `research` Service 的操作：

```ts
profiles: {
  peer: {
    model: 'research',
    image: config.image,
    writable: true,
    services: {
      research: ['board', 'claim', 'publish', 'message', 'submit', 'read_patch'],
    },
    addedSystemPrompt: buildPeerInstructions(config.goal, config.direction),
  },
}
```

### 2. Services —— 共享研究看板与防作弊身份
AutoResearch 不依赖松散的 Agent 自由聊天，所有协作都经过一个宿主机 `inProcessService`（`research-service.ts`），每个动作都有严格的 JSON Schema 约束：

```ts
const researchInterface: ServiceInterface = {
  description: 'Shared research directions, peer reviews, candidate patches, and trusted scores.',
  operations: {
    board:            { sideEffect: 'read', description: 'Read directions, candidates, reviews, and scores.' },
    claim:            { inputSchema: directionSchema, idempotent: true },
    publish:          { inputSchema: findingOrReviewSchema, idempotent: true },
    message:    { inputSchema: peerMessageSchema, idempotent: true },
    submit:     { inputSchema: submitSchema, idempotent: true },
    read_patch: { sideEffect: 'read', inputSchema: readPatchSchema },
  },
};
```

由于 **Host Gateway** 会为每次请求注入不可伪造的 `caller.agentId`，宿主机服务天然保证：
- 候选 Patch 的作者（`candidate.agentId`）与 SHA-256 哈希由宿主机落盘，无法伪造；
- Peer Review 绑定真实评审者身份，防止自夸自评；
- 每次评测准入严格计入宿主机的 `ResearchBudget`（`maxEvaluations`、`workMs`、`maxModelRequests`）。

### 3. Host Gateway 与可信 Evaluator —— 为什么 Peer 无法刷分作弊
模型 API Key 严留在宿主机 [Host Gateway](gateway.md) 中；同样关键的是，**评测代码绝不放在 Peer 可写的沙箱里运行**：

```ts
export interface Evaluator {
  // Peer 提交候选 Patch 时触发的宿主机快速反馈评测
  train(candidate: Buffer, signal: AbortSignal, admitted: (ref: string | number) => void): Promise<Evaluation>;

  // 预算结束时对最优候选执行的独立最终验收
  final(candidate: Buffer, signal: AbortSignal): Promise<FinalEvaluation | JsonValue>;
}
```

当 Peer 调用 `submit` 时，宿主机通过 `runtime.files.snapshot()` 提取 `.anyswarm-candidate.patch` 并计算 SHA-256 冻结字节，再将这份 `Buffer` 交给 `evaluator.train()`。评测分数直接绑定到该候选哈希并公开到看板，其他 Peer 据此继续迭代或评审。

### 4. Runtime —— 有限预算、事件驱动与防崩溃收尾
`createRuntime()` 在同一控制面下并发调度所有 Peer 沙箱：
- 各 Peer 在 `workMs` 窗口内并发推进；
- 借助 `runtime.onEvent()` 监听新分数与 Peer 消息，按需唤醒或实时 `steer` 调整方向，无需空转轮询；
- 当时间窗口或评测预算耗尽时，Harness 对最优候选运行 `evaluator.final()`，并执行 `runtime.close()`（`Stop → Export → Delete`），即使有容器超时也能完整保留全部 Patch、Review 台账与会话日志。

### 5. Trace Viewer —— 审计完整血缘
用 `anyswarm trace --root ./runs` 打开任意运行记录：
- 从 **Independent final** 入手，查看最终获胜分数与对应 Patch 的 SHA-256；
- 顺着 `research` Service 调用链回溯作者、`basedOn` 父候选以及影响该改进的 Peer Review；
- 在 **Files & Results** 中分别核对候选 Diff、校验和与容器清理回执。

---

## 在你的项目上试跑 AutoResearch

### 本地轻量模式（普通模型 + Python 评分脚本）

无需重型 Benchmark 容器，在 macOS 或 Linux 上都可以直接用普通 LLM API 和一个本地评分脚本（`eval.py` 或 Shell 脚本）跑起来：

```bash
anyswarm eject autoresearch --dir ./research-local
cd ./research-local
npm install

export ANYSWARM_MODEL_URL='https://api.openai.com/v1/responses'
export ANYSWARM_MODEL_ID='gpt-5-mini'
export ANYSWARM_MODEL_TOKEN='<your-api-key>'
```

导出的 `config.ts` 默认导出 `undefined` 作为占位。新建一个 `local-config.ts`，默认导出完整的 `ResearchConfiguration` 对象并接入你的本地目录与评测回调：

```ts
// local-config.ts
import { defaultResearchConnection, modelFromEnvironment, type ResearchConfiguration } from './config.js';

export default {
  ...defaultResearchConnection(),
  model: modelFromEnvironment(),
  targetPath: './my-target-dir',
  goal: '在保持所有测试通过的前提下优化目标模块性能。',
  direction: 'max',
  budget: { workers: 2, workMs: 10 * 60_000, maxEvaluations: 6 },
  evaluator: {
    async train(patch) {
      // 在干净临时副本中应用 patch 并运行你的 eval.py / 测试脚本
      return { valid: true, score: 0, feedback: '替换为你的实际评测输出' };
    },
    async final(patch) {
      return { status: 'valid', score: 0, meetsObjective: true, evidence: {} };
    },
  },
} satisfies ResearchConfiguration;
```

使用 `--config ./local-config.ts` 启动实验并在浏览器查看泳道：

```bash
npm start -- --config ./local-config.ts --output-dir ./runs
anyswarm trace --root ./runs --port 8787
```

### 进阶：官方 FrontierCS-2 Benchmark

导出模板中也内置了面向 Linux x86-64 的 FrontierCS-2（`binary_fuse_filter`）配置（需 Git LFS、Python 3、Docker Buildx 及开启 `dns+nft` 出口控制的 OpenSandbox）：

```bash
anyswarm eject autoresearch --dir ./research-demo
cd ./research-demo
npm install
# 无模型费用检测宿主机环境与配置
npm exec -- anyswarm run ./prepare-demo.ts --config ./frontiercs2-config.ts --check
# 构建官方评测镜像并验证无模型基线
npm exec -- anyswarm run ./prepare-demo.ts --config ./frontiercs2-config.ts
# 启动自主研究运行
npm run start -- --config ./frontiercs2-config.ts \
  --prompt 'Run the FrontierCS-2 task.' --output-dir ./runs
```

更多评测回调接口与资源参数请参阅 [AutoResearch 示例 README](../../examples/autoresearch/README.md)。

[双机示例](../../examples/autoresearch/multi-machine/README.md) 用一个 Runtime 和一个官方评测器运行同一任务，演示如何把 Worker 分配到两台 Docker 主机。

---

**下一步：** 想针对自己的业务场景设计专属多智能体系统？继续阅读 **[如何设计 Harness](harnesses/index.md)**。
