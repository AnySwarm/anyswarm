---
title: 进程监督与产物
description: 进程监督与产物 · AnySwarm Program SDK
section: 开发指南
order: 8
---

可信 Linux 命令可以使用 `directoryProvider` 和 `processExecutor`。私有目录记录租约归属，无法强制禁止进程访问目录之外的文件和网络。用 `directoryArtifacts` 指定要在释放前导出的私有常规文件。进程监督需要 procfs、pidfd 和 Python 3。终止未确认时保留资源供后续核对。详见[进程执行](../architecture/30-swarm-program.md#m2a-process-execution)。

[原生会话](expressiveness.md)可选择可信的本地 Git worktree，也可使用预先构建镜像的 Docker 或 OpenSandbox。[执行环境手册](../architecture/35-execution-environments.md)列出了资源归属、停写确认和网络边界。
