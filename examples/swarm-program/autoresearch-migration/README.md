# AutoResearch migration fixture

This disposable fixture demonstrates the proposed P1 shape using the current public SDK. Four deterministic local scripts act as two authors, one reviewer, and one selector. They publish C47 and C52, read the shared Medium, publish a redacted C47 counterexample, choose the highest **stored train** score, and export a Record for offline `history()` and `verify()`.

The values are a deliberately small, redacted reconstruction of the existing report. C47 train `56.900842` and official final `57.240707` are recorded. C52 train `56.839828` has no final run, represented by `null`. The only input retained is the report's summary of `100000 distinct keys, fixed start, stride 2^22`. No model, experiment, trajectory command, or official checker runs.

The four members are a method demonstration. In historical #387 run 02 the Host selected C47. The fixture's `selector` member is a reconstructed role that reads the stored scores and emits the same selection rule. It is not evidence that a historical peer selected the version.

## Old to current mapping

| 0.7.0 AutoResearch | Current public shape | Fixture |
| --- | --- | --- |
| research service candidate board | managed `Medium` operations | `publish`, `read` |
| peer review / warning | Medium review event | `review` |
| Host best-by-train selection | Program member reads and writes a reconstructed selection | `select` |
| research events and service calls | exported `Record` | `openRecord(...).history()` and `.verify()` |

This does not claim that a local counterexample is an official failure. It also does not turn cancellation or missing final evaluation into score zero. Missing historical fields remain `null`.

## Reproduce locally

```sh
npm run build
RUN_DIR=$(mktemp -d /tmp/anyswarm-autoresearch-migration-run.XXXXXX)
node dist/examples/swarm-program/autoresearch-migration/index.js "$RUN_DIR"
```

The command receives an empty temporary directory and writes `record.json` and `evidence.json` there. The directory is checked before writing, so concurrent runs do not overwrite another run's files. The table contains the same-run `runId`, actual operation IDs, change IDs, cursor versions, result change ID, candidate scores, and the redacted counterexample summary. The Record payload remains unchanged and is intentionally treated as an integrity source, not a business payload store.

```sh
node examples/swarm-program/autoresearch-migration/offline-verify.mjs \
  "$RUN_DIR/evidence.json" \
  "$RUN_DIR/record.json"
```

For a fresh npm prefix, install the package first and run the same exported example and verifier without a checkout.

```sh
(
  set -e
  PREFIX=$(mktemp -d)
  archive='/absolute/path/to/anyswarm-core-0.8.0.tgz'
  npm install --prefix "$PREFIX" --offline --ignore-scripts --no-audit --no-fund "$archive"
  RUN_DIR=$(mktemp -d /tmp/anyswarm-autoresearch-migration-installed.XXXXXX)
  node "$PREFIX/node_modules/@anyswarm/core/dist/examples/swarm-program/autoresearch-migration/index.js" "$RUN_DIR"
  node "$PREFIX/node_modules/@anyswarm/core/examples/swarm-program/autoresearch-migration/offline-verify.mjs" \
    "$RUN_DIR/evidence.json" "$RUN_DIR/record.json"
)
```

The npm package includes this README, the TypeScript source, the compiled Program, and this verifier only for this example. It does not add a repository-wide Markdown or source allowlist.

This verifier is a new offline process. It imports no fixture or historical file, and runs no model or checker. It requires exactly the four expected research calls and one selector `done` append, and rejects a missing or mismatched run ID, deleted or duplicated calls, a substituted operation receipt, a missing version, a result change mismatch, or a change ID absent from the corresponding `medium.committed` Record fact. Each failure exits nonzero. It recomputes the highest stored train score (`56.900842 > 56.839828`) and reports C47, treats the counterexample as a warning, and keeps C52 final as unknown (`null`). Record `verify` proves consistency and the report fields only. Business recomputation proves the whitelist rule over this sample. Neither proves omitted raw payloads, model messages, or an official final for C52.

## 中文使用说明

这是一个一次性的离线迁移示例。四个本地脚本分别扮演两个作者、一个审阅者和一个选择者，向受管 `Medium` 写入 C47、C52、脱敏的 C47 反例和选择结果，然后导出 `Record`。它不会启动模型、实验轨迹或官方判分器，也不会改变核心 API 或默认值。

先在仓库根目录执行 `npm run build`，再运行 `RUN_DIR=$(mktemp -d /tmp/anyswarm-autoresearch-migration-run.XXXXXX)
node dist/examples/swarm-program/autoresearch-migration/index.js "$RUN_DIR"`。命令先创建空的临时目录，再把 `record.json` 和 `evidence.json` 写入其中。程序会检查目录为空，因此并发运行不会覆盖他人的临时输出。后一个文件只保存同一次运行的 `runId`、公开操作回执（operation ID、change ID、游标版本）、候选分值和脱敏反例摘要，便于独立核验。

不启动 Host 的核验命令如下。

```sh
node examples/swarm-program/autoresearch-migration/offline-verify.mjs \
  "$RUN_DIR/evidence.json" \
  "$RUN_DIR/record.json"
```

全新 npm 前缀也可以直接执行已安装的 Program 和核验器，不需要仓库 checkout。

```sh
(
  set -e
  PREFIX=$(mktemp -d)
  archive='/absolute/path/to/anyswarm-core-0.8.0.tgz'
  npm install --prefix "$PREFIX" --offline --ignore-scripts --no-audit --no-fund "$archive"
  RUN_DIR=$(mktemp -d /tmp/anyswarm-autoresearch-migration-installed.XXXXXX)
  node "$PREFIX/node_modules/@anyswarm/core/dist/examples/swarm-program/autoresearch-migration/index.js" "$RUN_DIR"
  node "$PREFIX/node_modules/@anyswarm/core/examples/swarm-program/autoresearch-migration/offline-verify.mjs" \
    "$RUN_DIR/evidence.json" "$RUN_DIR/record.json"
)
```

npm 包仅为这个示例收录 README、TypeScript 源码、编译后的 Program 和核验器，不会扩大整个仓库的 Markdown 或源码白名单。

核验会检查 `Record` 哈希、运行关联，以及每个 operation ID、change ID、操作类型和版本是否对应 Record 中的 `medium.committed` 事实。缺少或伪造 `runId`、删减或重复四个 research calls、替换 operation 回执、缺失 version、错配 change ID，或 done append 与结果不一致，都会被拒绝并以非零状态退出。选择依据是 `56.900842 > 56.839828` 的已存 train 分值，分值本身不能说明因果关系。C52 的终评仍是未知（`null`）。示例中的 `selector` 是为展示当前 Program/Medium/Record 形状而重建的脚本角色，不是历史事实。历史报告只记载 Host 曾选择 C47，Host 的历史选择与本地脚本角色必须分开理解。

`Record.verify()` 只能证明 Record 的一致性。这个白名单核验只能证明本示例保留下来的候选、审阅和选择引用，无法恢复被省略的原始模型消息、完整轨迹或 C52 的官方终评。

## Open engineering decisions

The fixture does not settle whether reviewed counterexamples become a hard selection gate, how no-change polling should stop, how queue/cancel reasons should be represented, or how much cross-member evidence is exported. Those choices require owner review before any public API or product default changes.
