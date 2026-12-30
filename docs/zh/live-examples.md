---
title: 后台工作示例与真实历史回归
description: 复现清理重试缺陷并复用同一个有界入口
section: 快速开始
order: 3
---

所有示例使用[候选包后台入口](live-swarm.md)、共享当前项目和用户批准的有限预算，不预设成员分工。保留初始 dirty 基线、实际检查结果和未完成工作，不自动提交。

一个真实历史回归是 #424 修复前的一次性 `EBUSY` 清理失败。它不同于 T12 明确预置的两个超时回归。在 `fee0e022692f1285505d9ff9689722aa3744997f`，相同独立测试在文件系统恢复后仍得到 pending；修复后的 `b44e8b27fc89f5d02f3627222e6c6694647b958f`，私有目录和 writer 目录两种重试均 released。测试文件 SHA-256 为 `f498c412c0de645caef1bac7321bd7a028c8f80e2d904089b9ee87a336b11ef8`。

| 源码 | 一次性私有目录故障 | 一次性 writer 目录故障 |
| --- | --- | --- |
| 历史 fee0e022 | pending，未达到 released | pending，未达到 released |
| 修复 b44e8b27 | released | released |

对每个 revision 使用**一次性独立源码副本**，仅复制修复版的独立测试，再安装、构建、运行同一命令。这个结果证明真实历史代码中的故障与修复；它使用故障注入，不是一次真实模型修复演示。

```sh
git show b44e8b27:test/cutover/workspace/host.test.ts > /path/to/disposable/test/cutover/workspace/host.test.ts
cd /path/to/disposable
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node --test --test-name-pattern 'retry EBUSY' dist/test/cutover/workspace/host.test.js
```

人工走读可在历史副本中打开 Codex，只解释一次问题：让当前对话转移“修复两个固定 EBUSY 测试暴露的瞬时清理重试缺陷，保留我的编辑与 checker，不提交；先复现再修源码，重跑测试并报告 writer/resources”。从当前会话启动有界团队，退出后重接，按观察到的 revision 调整范围，最后独立执行固定检查。native turn 成功不能替代最终验证。真实签入模型的走读仍属于 R10，与上述历史复现分别记录。

较短目标仍用 `anyswarm swarm start --goal '...' --time-ms ...`：

| 工作 | 目标与证据 |
| --- | --- |
| 构建 | 构建当前包、复现失败 example，保留 dirty 文件，记录确切命令、退出码和剩余失败。显式配置足够 turn-ms，并测试取消后后代停止。 |
| 研究 | 用第一手来源回答已批准问题，保存 URL、访问时间、不确定性和 blocker。默认本地登录禁网；需要来源访问时选择明确批准的部署。 |
| 优化 | 对固定基线和 checker 改进已批准热点；保留原始时间、机器限额和正确性检查，不凭一次观测宣称因果加速。 |
| 修复 | 复现固定 SDK timeout 缺陷、修复源码并独立全新构建；复用 T12 source/checker，不修改验收。 |

继续执行同时需要新证据与剩余工作。普通证据文件的 Remaining 段可点名 peer，Blockers 段立即暂停；成员声称完成仍要 owner 验证。受信任 deployment 可导出有界 `review({directory,members,phase,signal,inputSha256})`，返回具名检查退出码、verified/blocked/remaining 和逐成员后续任务。Program 只有在稳定输入上独立检查成功后正常完成。不执行模型从证据文件提供的任意命令。最终交接包括真实 git diff --check 和已配置的任务检查，未知/过期结果如实呈现。
