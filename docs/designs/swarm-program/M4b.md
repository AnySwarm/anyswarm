# M4b · 避免写入结果时反复查询无关订阅

[需求 #409](https://github.com/AnySwarm/anyswarm/issues/409) · [M4 对照实验](M4.md) · [基线提交 d47b571](https://github.com/AnySwarm/anyswarm/tree/d47b57113f5df1c77ee2eaa701b04c28ac53d716)

## 1. 为什么单独做这个变更

M4 的 32 人广播下，每个成员只订阅 tasks，逐条提交到 answers。每条结果都触发一次全量刷新。4,096 次写入 × 32 个订阅就多出约 13 万次无关位置读取，工作规模不变时，增加读者还会放大开销。基线在本机正常场景中，自主 Program 耗时 6.48 秒，带 Controller 的 Program 耗时 7.58 秒。手写正对照用时 0.13 秒，缺少同等的授权、记录和资源检查。应先把同一 Program 在两个版本上运行，再判断改动的收益。

## 2. 改动范围

- [Supervisor](../../../src/core/supervisor/index.ts) 在受管事务成功后保留提交事实和 finishOn 的既有优先级，再把变化来源交给 [Scheduler](../../../src/core/activations/index.ts)。
- 内部 notify(source) 以完整引用和主题匹配。Run、Medium 类型、ID、代次与 topic 都须一致。仅匹配的订阅重新读取经授权的位置。没有匹配时无需访问存储。准备期仍刷新匹配位置，装配完成后才能派发。
- 一次通知至多请求一次既有调度循环。成员的独立确认位置、消费证明、缺口、重投预算、轮转顺序与活动上限沿用原契约。通知不能直接启动执行器。
- 开放、授权变化、定期核对以及回合结束仍然全量复查。派发前仍复查成员和选中的订阅。通知丢失后即便没有第二次写入，现存变化也能由定期核对重新发现。撤权后的旧订阅不得恢复。
- 没有新增公开 SDK 接口、持久化字段或部署选项。采用内存遍历，匹配成本仍随订阅总数线性增长。真正的广播仍要查询每位订阅者。本改动不缓存未验证的全局高水位，也不消除 SQLite 写入和记录导出的成本。

## 3. 合并条件

| 编号 | 需要独立验证的行为 |
| --- | --- |
| F09 | 四个读者已登记。在装配屏障内交替提交同 Medium 异主题、异 Medium 同主题共六次，位置查询增量每次为零。开放后提交一次目标输入，四人各消费并确认一次 |
| F10 | 丢失即时通知，定期核对仍能发现未消费输入且无重复派发。撤权后不得重新激活 |
| F11 | 同 ID 错 Run 或代次不得触发位置读取。正确来源继续刷新并遵守订阅契约 |

M4 的原 F01–F08、工作负载、故障注入和离线核验器均保持不变。CI 运行 M1 至 M4 的完整契约测试。禁止跳过以上断言。不得使用固定毫秒阈值判断构建是否合格。

## 4. 真实复验

在 Linux、Node 24、同一文件系统上分别检出基线和此 PR 的最终提交。各自安装锁定依赖并构建。先运行 [M4 第 5 节](M4.md) 的两种小规模条件，然后在两份工作区执行相同命令。保留原始报告在本地忽略目录。

```sh
set -eu
npm run build
npm run test:m4
mkdir -p experiments/m4
npm run --silent eval:infra -- --readers 32 --changes 128 --permits 8 --slow-ms 5 --trials 1 > experiments/m4/limit.json
npm run --silent eval:infra -- --verify experiments/m4/limit.json > experiments/m4/limit-checked.json
```

所有配置都须通过离线核验，最大规模正常条件有效结果为 4,096 行，实际峰值不超过 8，撤权后为 3,968 行合法结果。要求故障检测灵敏度不降低，控制组 A 依旧分别暴露一次重复、十六条漏读、一次撤权后写入。B 和两个 Program 均不得出现这三类错误。

另开独立进程统计整场实验中 Media.position 的调用次数。此计数含周期、开场和结算等合法复查，受事件循环时序影响。该插桩只在本地计数命令中生效，时间数据取自上面的无插桩矩阵。

```sh
node --input-type=module <<'JS'
import { Media } from './dist/src/media/index.js';
import { runSample } from './dist/test/m4/subjects.js';
import { inspect } from './dist/test/m4/report.js';
const original = Media.prototype.position;
let positions=0;
Media.prototype.position=function(...args) {positions++;return original.apply(this,args);};
for(const variant of ['C-autonomous','C-controlled']){
  positions=0;
  const c={readers:32,changes:128,permits:8,slowMs:5,trials:1};
  const sample=await runSample(c,variant,'clean',0);
  const r=inspect(c,sample);
  console.log(JSON.stringify({variant,positions,results:r.durableResults,failures:r.failures,peak:r.peak}));
  if(r.failures.length||r.durableResults!==4096)process.exitCode=1;
}
JS
```

报告时列明两个提交、配置、实际位置调用总数、正常条件总耗时和失败条件。将单次本机观测与服务承诺分开。稳定判据是 F09 的无关查询为零、全部正确性检查通过。实测数字和最终 CI 链接保存在本阶段 PR 描述中。
