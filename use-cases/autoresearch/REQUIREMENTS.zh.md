# AutoResearch 需求与配置提示

用户选择 backend、模型、人数和预算后，同一份配置用于预检、准备和运行。成员平级，各自在独立 Sandbox 研究，可以分享候选、完整读取并互评。官方 train 反馈可用于搜索，final 只进入宿主结果。

## 首次设置

1. 准备 Linux x86-64 控制端、Node.js 24 LTS、Git、Git LFS、Python 3、Docker 和 Buildx。新 Debian 13 VM 请从 Docker 官方 apt 仓库安装 Docker Engine 29 和 Buildx 插件。Debian 自带的 Docker 26 即使通过镜像存储检查，Pumpkin 给新构建的镜像打标签时仍可能报 `No such image`。`docker info --format '{{ .DriverStatus }}'` 必须显示 `io.containerd.snapshotter.v1`，Pumpkin 才能按 digest 找到镜像。请在 AnySwarm setup 之前打开这个镜像存储。切换会隐藏旧存储中的容器和镜像，共享主机请先选择合适的 Docker context。其他依赖和命令见 [README](README.md#1-install-and-choose-your-backend)、[Docker 安装文档](https://docs.docker.com/engine/install/debian/) 和 [镜像存储文档](https://docs.docker.com/engine/storage/containerd/)。
2. 按 [SDK 准备](../README.md#run-an-example-from-its-directory) 从当前源码打包并安装候选 archive。当前 `use-cases/` 布局必须与候选包一致，已发布版本使用随包文档。先安装所选执行器。Pi 可用 `npm install -g @earendil-works/pi-coding-agent` 安装。安装 AnySwarm 后运行 `anyswarm setup --backend pi` 或 `anyswarm setup --backend codex`。已有 OpenSandbox 时使用 `--mode existing`，配置 Lifecycle 地址、鉴权、匹配的 Worker 镜像、`dns+nft` 和可达的回调。用 `anyswarm doctor --smoke` 检查连接及 Worker。
3. `anyswarm eject autoresearch --dir ./research-demo`，进入导出目录执行 `npm install`。编辑 `frontiercs2-config.ts`。模板所需的模型设置是 `ANYSWARM_MODEL_PROVIDER`、`ANYSWARM_MODEL_ID` 和请求 URL `ANYSWARM_MODEL_URL`。路由需要凭证时设置 `ANYSWARM_MODEL_TOKEN`。Pi 的 Chat Completions 路由需要另设 `ANYSWARM_MODEL_PROTOCOL=chat-completions`。也可直接传入普通 `ModelConfig`，并按模型目录填写推理与工具能力。
4. `npm exec -- anyswarm run ./prepare-demo.ts --config ./frontiercs2-config.ts --check`。先处理 `ACTION` 行，再去掉 `--check` 准备固定材料。首次准备执行独立的官方无模型 reference。重复准备复用已验证材料和镜像。导出的模板由用户选择模型和预算，预检不代替真实推理验收。
5. `npm exec -- anyswarm run ./project.ts --config ./frontiercs2-config.ts --prompt '运行 FrontierCS-2 任务' --output-dir ./runs`。模板默认 2 Peer、12 分钟、4 次 train 和 128 次团队新模型请求。修改 `budget` 会同时影响准备计划和实际运行。完整命令、资源表和自定义评测入口见 [README](README.md)。

## 结果与验收

固定使用 FrontierCS-2 `7e48965c7cef2a567c2669c8e2f10b06386289c9` 的 `binary_fuse_filter` 和原有 Pumpkin 评测。Worker 只获得干净 starter 和公开 train 反馈。应用侧 train 上限、官方 grant 和团队模型预算分别记录。

在运行中或结束后执行 `npm exec -- anyswarm trace --root ./runs`。用候选 ID 或 patch SHA-256 找到同一次 Run 的候选、完整读取、具体 review、train 回执、最终选择和 final。若声称采用另一 Peer 的贡献，用实际 patch 差异核实改动。按 Model 泳道中的请求区间核对真实并行。合法低分、无效候选、终验未达业务目标和未确认结果独立记录。清理保留 Runtime 和评测器各自的状态与待核对资源。

验收从仓库外固定候选包开始。记录任务版本、候选包及 hash、真实 backend 和模型、用量、耗时、候选关系和两类清理。正式评测以 Pumpkin 原始回执为准。应用范围见 [#337](https://github.com/AnySwarm/anyswarm/issues/337)，宿主入口见 [#351](https://github.com/AnySwarm/anyswarm/issues/351)。
