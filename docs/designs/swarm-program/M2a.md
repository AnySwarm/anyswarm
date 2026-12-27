# M2a · 真实进程执行与停止证明

对应 [Issue #401](https://github.com/AnySwarm/anyswarm/issues/401)，依赖 [M1 #400](https://github.com/AnySwarm/anyswarm/pull/400) 的 [程序及适配器契约](https://github.com/AnySwarm/anyswarm/blob/02bfe88941811b6961239b7df8949c7563c4ac20/docs/architecture/30-swarm-program.md)。本阶段由 [PR #405](https://github.com/AnySwarm/anyswarm/pull/405) 实现。运行机制见[架构手册](../../architecture/30-swarm-program.md#m2a-process-execution)。下文的“必须”是验收标准。实际提交对应的测试结果以该 PR 的 CI 和实验记录为准。

## 1. 哪个问题必须由系统解决

假设程序声明两个常驻成员，共享一个执行许可。A 在执行期间启动命令，命令再启动后台进程。此时授权被撤销，宿主要求 A 停止。即使第一层命令已退出，后台进程仍可能写文件。若系统立刻让 B 取得该目录，B 会读到变化中的输入。若系统直接清理目录，也可能损坏尚未完成的写入。

M2a 要求执行器交出**所有受管后代都已退出的证据**，Provider 再决定能否释放本地资源。检查依据来自 Linux 内核和部署侧持久记录。模型回复、命令 stdout、发送终止信号、超过超时时间都没有资格单独声明已经停止。观察结果无法确认时，必须保留占用并报告未决。

| 层 | M2a 负责 | 仍由上层或部署负责 |
| --- | --- | --- |
| Program | 保持 M1 的挂载、成员、授权、订阅及结束语义 | 选择谁做任务、是否追加验证和结果是否有价值 |
| Executor | 按活动启动真实命令，代理有限的工具调用，收束命令及后代 | 命令版本、命令内部策略，以及是否允许模型读取输入 |
| Provider | 保存租约和实例身份，查找原资源，拒绝错误释放 | 部署根目录、磁盘容量、成果持久化策略 |
| Host | 只给当前活动的 AgentPort，分别汇报业务、执行与资源结果 | 重启时判断旧宿主是否已退出，M2b 负责独占接管 |
| Analysis | 用同一种记录检查终态、实际提交与活动 | 进程清单和部署目录是独立证据，单靠应用日志无法证明操作系统隔离 |

## 2. 入口与部署条件

新子路径为 `@anyswarm/core/process`。导入 Build、Run 或 Analysis 无需创建这个部署。实现入口见 [index.ts](../../../src/process/index.ts)，租约见 [store.ts](../../../src/process/store.ts)，监护器见 [supervisor.py](../../../src/process/supervisor.py)。

- Linux，Node.js 22.19 或更新版本，系统自带的 `/usr/bin/python3` 至少 3.9，含标准库 sqlite3、ctypes、pidfd 和 waitid 支持。内核及部署需要允许子进程领养、pidfd 信号和读取本命名空间的 procfs。能力不可用时，命令启动失败或保留未决，禁止退回仅检查 PID 的实现。
- 使用部署所有者的私有本地目录，建议权限 0700。使用规范的绝对路径，避免路径中的符号链接。Provider 与 Executor 使用同一路径。旧执行器切换到新目录不会因此取得旧资源。
- 适用于可信本地程序。命令仍有宿主用户的操作系统权限。应用、命令、适配器和存储管理员必须遵守约定，不得篡改租约库或把任务交给监护树之外的服务。跨机器作业、已经打开文件的其他进程和外接存储需要自己的停止、冻结及结果核对。这里没有文件系统、网络、CPU、内存或恶意代码隔离，不声明 `isolatedWrites` 或 `managedEgress`。

### 2.1 同一 Program 使用两种执行器

```ts
import { createHost } from '@anyswarm/core/run';
import { directoryProvider, processExecutor, codexExecutor } from '@anyswarm/core/process';

const root = '/srv/anyswarm/private/workers';
const provider = directoryProvider({ root });
const command = processExecutor({
  root, command: process.execPath, args: ['/srv/anyswarm/trusted/worker.mjs'],
  maxBytes: 1_048_576, maxCalls: 64, graceMs: 150, stopMs: 1_500,
});
const host = createHost({
  profiles: { worker: { provider, executor: command, requires: ['boundedStop'] } },
});

// 仅在部署已经允许真实模型调用、安装 CLI 且授权所需主题后使用。
const codex = codexExecutor({ root, medium: 'board', topic: 'out' });
```

[可执行的 Program](../../../test/m2a/fixture.ts) 只知道 `worker` 这个 Profile。L03 使用同一份程序和同一个目录 Provider，分别接入脚本与真实子进程。两条路径都要通过当前绑定才可以向受管 Medium 写入。更换执行器不改变协作策略。程序回收前如有要保留的文件，应配置独立 ArtifactSink。目录后端默认删除本方临时目录。

### 2.2 租约、代次与失败语义

`directoryProvider({ root })` 在私有根目录建立 `leases.sqlite`。数据库保存随机 deployment 身份。成员按 Run、Agent、generation 三元组区分，分配请求 ID 取自原来的 allocation 操作。每笔租约另有随机 resourceKey。实际工作目录以该键命名。分配前先记 `creating`，创建目录后记录设备、inode 与创建时间，再进入 `active`。同一身份的同一分配请求取回相同租约，其他请求发生冲突。创建期间异常退出导致证据不完整时保留记录，不能猜测残留目录归属。

1. `find(agent, { requestId })` 按原身份查找。无记录或确认释放返回空数组，有确切记录返回单个租约，无法核对返回 `unknown`。恢复方必须先比对保存的 deployment，避免把新数据库的空清单解读为原资源已经消失。
2. `open(agent, lease)` 核对工作目录并取得唯一 session。每轮启动前先把唯一 writer 身份持久化。其他实例无法在旧 session 上加入新写者。旧实例在授权被回收后不能再获取执行资格。
3. `interrupt` 请求当前活动退出。`stop` 关闭该成员的新派发，再等待当前写者停止。调用的等待窗口有上限。窗口耗尽返回 `unknown`，后续可以核对。能力 `boundedStop` 的边界是有期限地报告确认或未知，内核中不可中断的进程仍可能延迟退出。
4. `stopWriters(agent, lease)` 给恢复管理方使用。恢复方必须先独占 Run。只在身份匹配且没有在途 writer 时清除旧 session，允许原租约再打开。仍有未确认写者时返回 `unknown`，不会拿旧 PID 去杀其他进程。若监护器被异常杀死，或宿主在登记 writer 后、监护器启动前退出，可能永远缺乏完成证明。此类残留需要独立的运维核对。
5. `release(lease, request)` 核对提供方、部署、资源键、代次、目录身份及没有 session、writer。先持久化 `deleting`，再核对并递归删除目录，最后记录 `released`。已处于删除阶段而目录消失可继续收尾。活跃阶段目录消失、符号链接替换或代次不符一律拒绝报告成功。终态记录保留，重复清理可查，并防止旧分配请求重新创建资源。部署者需计划长期存储与归档。

### 2.3 受控命令协议

`processExecutor` 以工作目录为 cwd，通过绝对路径和显式参数启动命令，无 shell 展开。命令只继承基础 PATH 与部署显式传入的 env。控制信息经单独的私有管道发送，启动帧上限 64 KiB。命令看不到这条管道。控制管道断开或收到终止通知将开始清理。监护器本身使用独立的最小环境。

- stdin 首行是 JSON 对象，携带 `self`、`activation`、`cause`、`bindings`。接下来每行是一条响应。stdout 每行必须恰好给出一个 JSON 工具调用，例如 `{"method":"bindings","args":[]}`。命令按次序读取响应，日志使用 stderr。
- 宿主逐项交给 M1 的 `dispatchTool`，调用者身份由当前活动的端口确定，工具请求不能更改该身份。返回 `{ok:true,value}` 或 `{ok:false,code,...}`。没有可用的任意 shell、挂载、管理员 stop 工具。受管提交依然要通过 Core 最后的版本检查。
- stdin、stdout、stderr 每方向每轮默认各 1 MiB，上限可调至 16 MiB。默认最多 64 次工具调用，配置上限 1024。无效 UTF-8、未结束的帧、超额输出或请求次数会结束本轮。超出额度前已提交的操作仍然有效。对一个执行器的每次派发都要遵守 M1 的活动期限与并发上限。
- 监护器先注册为 Linux subreaper，再启动任务。任务退出、宿主失联或收到中断时，监护器对直属子进程使用 pidfd 和 waitid 核实归属，发送 TERM，并在默认 150 ms 后升级到 KILL。父进程离开后，已创建新会话的后代也由它领养。直到 `waitpid(-1)` 表明没有子进程，才按本次 session 和 writer 清除占用。由宿主在数据库再次核实证据，等待上限默认 1500 ms。超时不会解除受保护的占用。

### 2.4 Codex 限定输出

`codexExecutor` 使用显式 binary 或 PATH 中绝对目录下的 codex。命令固定为 `codex exec --skip-git-repo-check --ephemeral --sandbox read-only --color never --output-schema <schema> -`。CLI 环境仅从当前部署选取 HOME、PATH 和 CODEX_HOME。只有显式 start 或 input 中的非空字符串作为提示原样经 stdin 发出，不拼入 Agent 身份、租约、目录或其他绑定。该适配器不负责消费订阅。

宿主先检查当前成员有权追加到指定的 Medium 和主题。CLI 正常退出后，宿主再解析符合[输出结构](../../../src/process/intent.schema.json)的单一 `value` 字符串，使用当前活动 ID 衍生的请求 ID 经 `dispatchTool` 提交。输出不能指定新目标、操作或管理员权限。额外字段、缺少权限、错误格式或非零退出码均不得产生该笔提交。只读参数约束 CLI 的执行模式，模型服务的可用性、出站授权和费用仍由实际部署负责。

## 3. 验收与真实实验

[进程测试](../../../test/m2a/process.test.ts) 和[发行包探针](../../../test/m2a/archive.test.ts) 均应在没有模型凭据的本地环境及 CI 执行。每个编号须有实际执行并通过的测试。真实 Codex 调用单列，不计入离线通过率。

| 编号 | 注入条件 | 必须观测到的结果 |
| --- | --- | --- |
| L01 | 新 Provider、重发、不同部署和代次 | 同一租约，错误释放被拒绝，已释放请求不复活 |
| L02 | 把目录换成指向另一目录的符号链接 | 标记文件仍在，核对及释放保持未知 |
| L03 | 同一 Program 分别运行脚本与真实进程，真实命令请求管理员操作和未获准的写入 | 两个请求被拒绝，分别只有一次正确提交，导出结果可核对 |
| L04 | stdout、stderr 洪泛，截断帧，非法编码，超出调用次数 | 活动失败并确认回收 |
| L05 | 主命令与创建独立会话的后代都忽略 TERM | 先拒绝释放。声明停止后两者在 procfs 都已消失 |
| L06 | SIGKILL 旧宿主，新客户端重新打开同一部署 | 旧会话未确认时拒绝接管，旧后代消失后才可在原租约上重新运行 |
| L07 | 注入一条没有完成证据的 writer 记录 | 新客户端不能报告停止、删除或打开 |
| L08 | 可控 CLI 进程检查真实命令行和输入，分别返回合法值、带越权字段的值、畸形响应 | 只有合法响应被提交，公开记录不包含提示或回复 |
| L09 | 在旧 Executor 仍在内存时关闭旧 session 并重新打开 | 旧实例的下一次派发被拒绝，旧实例不能清除新 session |
| L10 | 中断等待只有 1 ms，命令收到 TERM 后试图再调用工具 | 超时保留占用，迟到调用次数为零，后续真实退出后可清理 |
| L11 | 在仓库外解包同一发行候选，调用公开入口 | 真实子进程完成一次提交、停止和回收，离线核验一致 |

### 实验 A · 独立检查写者是否真正停止

在 Linux 的干净 checkout 中执行以下命令。L05 和 L06 将启动短寿命命令与后代，宿主中断与停止目标均为测试自身创建的进程。测试依靠内核进程信息和部署目录交叉核对。附加的重复运行用于发现调度竞争，不能用平均值掩盖单次残留。

```sh
npm ci --no-audit --no-fund
npm run build
npm run test:m2a
for i in 1 2 3 4 5; do
  node --test --test-name-pattern='^L(05|06|10)' dist/test/m2a/process.test.js || exit 1
done
```

必须核对独立进程清单、实际写入次数、未决项和资源终态。要重现 CI 的特定候选，可同时设置 `ANYSWARM_TEST_PACKAGE_ARCHIVE`、`ANYSWARM_TEST_PACKAGE_SHA256` 后执行 `npm run test:m2a`。L11 消费经过核验的发行字节。

### 实验 B · 真实 Codex 端到端单次写入

仅在已获模型使用授权、CLI 已正常登录且其运行目录可用的机器上执行。该探针向 CLI 送出一次短请求，不装载项目、历史运行或用户数据。模型回合内是否有服务端重试取决于 CLI 和供应商。

```sh
codex --version
codex login status
npm run build
ANYSWARM_M2_CODEX=1 CODEX_BIN="$(command -v codex)" node dist/test/m2a/codex-probe.js
```

[探针](../../../test/m2a/codex-probe.ts) 的提示是 `Do not use any tools. Return exactly {"value":"SWARM_OK"}.`。限制为 1 个成员、1 次活动、90 秒活动期限与 100 秒总期限。成功条件是实际写入 1 次，业务 completed，执行 stopped，资源 released，离线验证 consistent。只记录状态、调用计数、耗时与版本，不能把 CLI 登录成功或模拟输出通过当成模型端验收。

当前工作环境的首次真实探针使用已登录的 Codex CLI，默认运行目录只读，app-server 初始化遇到文件系统错误 30。实际写入为 0，已确认资源释放。此结果只能证明失败路径的处理，真实模型成功路径仍待带有可写运行目录的服务器复验。无需复制凭据到工作区或放宽命令权限。

### 实验 C · 真实 CLI 与本地固定响应

```sh
npm run build
CODEX_BIN="$(command -v codex)" node dist/test/m2a/codex-loopback.js
```

[本地协议探针](../../../test/m2a/codex-loopback.ts) 在独立空目录运行真实 Codex 二进制，只向本机临时 HTTP 端口请求 Responses 事件流。使用临时 HOME 和 CODEX_HOME，配置项目文档读取上限为 0，避免为固定输入加载项目上下文。保留只读沙箱、受限目标和进程回收。上游响应固定，不能据此评估推理或线上账户。检查服务端恰好收到 1 个请求、宿主只提交 1 次、执行停止、资源释放和记录一致。CLI 版本变化可能改变事件协议，应保留版本与报告。

### 合入 M1 后的复验记录

合入主线 02bfe88 后，Node 24.24.0 的 M1 共 77 个测试、M2a 共 12 个测试（11 项契约）、10 个打包与仓库检查通过。L07 也检查注册表短暂不可读后能重新查证停止。实验 C 以 Codex 0.172.0-alpha.2 重跑，用时 5,496 ms，1 次请求、1 次提交，执行停止、资源释放、离线核验一致。该时间含 CLI 启动、固定响应与回收，仅作单次观测。实验 B 仍待复验。
