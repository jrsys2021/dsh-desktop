# DSH Desktop 运维指南

本文面向本机使用者和运维人员，说明 DSH Desktop 的数据目录、日志、备份、更新、手机连接以及故障恢复边界。安装步骤见[安装指南](installation.md)，开发与打包见[开发指南](development.md)，内部实现见[运行架构](architecture.md)。

## 1. 运行模型

DSH Desktop 由 Electron 主进程管理一个隔离的 Harness 进程；Harness 在随机的 `127.0.0.1` 端口提供 Web UI，桌面窗口通过受控 IPC 和认证代理访问它。应用同时管理：

- Profile、插件和会话数据；
- 手机配对 Bridge 及可选的公网隧道；
- 安装版的更新检查与下载；
- 启动恢复、安全模式和崩溃诊断。

应用是单实例进程。普通启动会复用已有窗口；不要通过删除用户数据或绕过单实例锁来“修复”启动问题。应用不会自动替换用户 Profile、会话或模型配置。

## 2. 数据目录与配置

默认应用数据目录为系统 `appData` 下的：

- 正式版：`dsh-desktop`
- 开发版：`dsh-desktop-dev`

存储根目录按以下优先级确定：

1. 命令行 `--data-dir <目录>`
2. 环境变量 `DSH_DESKTOP_DATA_DIR`
3. 可执行文件旁的 `portable.dat`（便携存储）
4. 系统默认 `appData`

实际 `userData` 是 `<存储根>/<应用身份目录>`。若指定的非默认目录不可写，应用回退到默认目录并记录警告；此时日志目录会明确指向 `<userData>/logs`。

典型目录布局：

```text
<userData>/
├── launch-root/          Harness 子进程的中立工作目录
├── harness/              DSH_HOME
│   ├── profiles/         普通 Profile、插件与安全模式 Profile
│   ├── sessions/         会话状态
│   ├── settings.yaml     Harness 设置
│   └── dsh-runtimes/     Office/PPT 等首次使用时复制的运行时
├── bin/                  桌面辅助程序缓存
├── update-skip.json      已选择跳过的更新版本
├── gpu-fallback.json     GPU 降级记录
├── window-state.json     窗口状态
├── keybindings.json      快捷键配置
├── mobile-pairing-pin.json  用户同意保存的长效手机连接密码
├── desktop-service/      桌面服务会话状态
├── recovery/             恢复状态
└── plugin-operations/    插件操作状态
```

开发版额外支持 `DSH_DEV_PROFILE`、`DSH_DEV_HARNESS_PORT` 和 `DSH_DEV_MOBILE_PORT`，仅在开发环境生效。生产版忽略这些变量。

## 3. 日志与诊断

日志位于 Electron 的 `logs` 目录：

- `harness.log`：桌面启动日志、Harness stdout/stderr、恢复与诊断记录；
- `crash-<时间>-<host|web-boot|renderer|main>.log`：本地崩溃或启动诊断；
- `harness/fatal-report.json`：致命错误报告；
- `harness/` 下的 Profile、插件和恢复状态是故障定位的重要证据。

诊断信息可能包含本地路径、版本、退出码、GPU 状态和内存情况。提交 Issue 前请先移除 API Key、token、Cookie、账号信息和敏感文件路径。正式版只有在用户同意后才会把崩溃报告尾部 JSON 上传到 `https://dshdesktop.com/crash`；本地 `harness.log` 和诊断文件仍应妥善保管。

若需要收集问题信息：

1. 先记录发生问题的操作步骤、时间、应用版本和平台。
2. 退出应用后复制整个日志目录和必要的用户数据目录副本；不要在运行中直接删改日志。
3. 只在可信渠道提交脱敏后的日志，不要提交真实凭据或完整用户数据。

## 4. 升级与更新运维

- **macOS / Windows 安装版**：启动后不久、每隔约 6 小时以及长时间休眠恢复后会检查更新。发现版本后先提示，用户同意后下载，用户选择“重启并安装”后才安装。用户可跳过一个版本，后续版本仍会继续提示。
- **Linux x64**：没有应用内自动更新，升级需手动安装新 `.deb`。
- 更新元数据和安装包由原生发布流程生成。下游产品可在安装包顶层 `package.json` 中通过 `dshDesktopUpdates` 配置更新源；更新根地址必须是 HTTPS，策略可选 `policy` 或 `feed`，具体约束见[产品更新源配置](desktop-update-configuration.md)。
- 更新失败时先检查网络、代理、系统时间、签名校验和更新源配置，不要手工替换已安装目录中的 `app.asar`。需要回退时优先安装上一个官方版本；Linux 没有应用级自动回滚。

## 5. 安全模式与启动故障

### 第三方插件导致无法启动或渲染

优先从 `Harness` 菜单选择“以安全模式重启…”。安全模式会启动独立的官方核心 Profile，屏蔽第三方插件，但保留 Agent、会话、模型配置和工作区。

无法进入界面时，可用命令行启动安全模式。macOS 示例：

```sh
open -a "DSH Desktop" --args --safe-mode
```

进入后：

1. 查看恢复页面列出的故障插件、兼容更新和诊断信息；
2. 停用问题插件或升级兼容版本，再以正常模式重启验证；
3. 停用不会删除插件文件、会话或用户数据，问题解决后可以重新启用。

不要通过直接删除整个 `profiles/` 或 `harness/` 目录来排障。若必须手工恢复 Profile，请先退出应用并复制备份，只替换确认损坏的文件。

### 渲染进程异常、GPU 与内存故障

应用会有限重试渲染进程加载，并在日志中记录加载失败、重试、超时和健康重置。GPU 设备丢失或内存压力触发恢复流程时，可能切到软件渲染或提示重启；这些策略不会自动重载页面来掩盖故障。持续崩溃时：

- 查看 `harness.log` 和 `crash-*.log`，记录退出码、GPU 状态和系统内存；
- 确认是否为特定插件、显卡驱动或系统策略问题；
- 在测试环境验证启动恢复流程，不要把清理真实 Profile 当作默认操作。

## 6. 手机连接运维

- 入口在 `Harness` 菜单的“连接手机…”，手机通过扫码配对。
- WiFi 局域网连接不需要公网隧道；互联网连接还需输入电脑上显示的 6 位连接密码。
- 默认密码有效 5 分钟且只保存在内存；只有用户在“连接手机”窗口明确勾选同意后，才会生成持久化密码并保存到 `mobile-pairing-pin.json`。
- Cloudflare Quick Tunnel 是常态远程通道；Cloudflare 启动失败时会尝试 Pinggy，免费 Pinggy 通常约 60 分钟后失效。
- 若已显示 Cloudflare 配对链接但手机无法打开，可在配对页点击“扫码打不开？换一条线路”切换线路。
- 开发环境可用 `DSH_TUNNEL_FORCE_PINGGY=1 npm run dev` 验证降级路径；该变量只影响当前开发进程，不用于生产。
- 断开桌面端连接后手机会话失效；若怀疑密码或隧道泄露，退出应用并移除 `mobile-pairing-pin.json` 后在界面重新生成。

手机服务不会把 Harness 主端口直接暴露到公网，公网隧道只转发配对后的手机界面。

## 7. Office / PPT 运行时

桌面端自带 Office 处理依赖，不需要安装系统 Python 或 Office：

- 打包版从 `Resources/office-runtime/primary-runtime` 使用运行时，首次调用会复制到 `DSH_HOME/dsh-runtimes/`；
- 未打包开发版默认使用仓库 `.build/office-runtime/primary-runtime`，可用 `DSH_DESKTOP_PRIMARY_RUNTIME_DIR` 指向其他运行时；
- Linux 使用 LibreOffice Kit WASM，不调用系统 `soffice`；
- 个人 PPT 模板和转换记录位于配置目录的 `personal-templates/` 下，删除模板不会删除已经生成的会话项目。

若 Office/PPT 生成失败，先确认磁盘空间、首次运行时是否复制成功、日志中的原生进程或 LibreOffice 错误，再在测试 Profile 中复现。不要用系统 `soffice` 覆盖内置运行时，也不要删除 `.build` 之外的未知缓存来“重置”应用。

## 8. Linux 特殊事项

Linux x64 的 `.deb` 未签名、仅支持手动升级。若已打包工具在初始化前退出，可能是系统执行策略阻止了下载工具或本地 ELF 执行，而不是应用逻辑错误。保持 Chromium sandbox 开启；不要通过 `--no-sandbox` 或关闭系统安全策略让应用启动。

可使用以下只读探测脚本收集执行策略证据：

```bash
python3 scripts/verify/probe-linux-exec-policy.py /path/to/tool /bin/ls
```

若只读映射成功、映射为可执行时返回 `EPERM`，而系统可信 ELF 可执行，说明存在执行策略边界。此时应联系管理员按组织流程审批工具链并保留审计证据，不要复制其他程序的安全属性或关闭 ELF 验证。

## 9. 备份、迁移与清理

- 备份：退出应用后复制整个 `<userData>` 目录，至少包含 `harness/`、`launch-root/` 以及必要的日志；恢复到同平台、同身份或兼容版本。
- 迁移：把数据复制到新机器对应身份的用户数据目录，确认模型凭据和插件依赖也在允许迁移的范围内；跨平台迁移前先在测试环境验证。
- 清理：不要删除 `profiles/`、`sessions/`、`settings.yaml` 作为常规操作。可优先通过应用界面移除单个工作台、停用插件或删除个人模板。
- 重置：仅在确认已有备份、且问题可由测试 Profile 复现时，才使用独立临时目录或开发 Profile 做隔离验证，不要覆盖真实用户数据。

## 10. 运维检查清单

日常发布或排查后至少确认：

- 应用版本、平台和架构与问题描述一致；
- `harness.log` 中有明确的启动阶段或失败原因；
- 安全模式能启动，且问题插件可在不删除数据的前提下停用；
- 手机配对状态、隧道线路和持久化密码是否符合预期；
- 更新流程只在用户同意后下载和安装，Linux 使用手动升级；
- 未在日志、Issue 或截图中泄露 API Key、token、Cookie 或用户文件路径；
- 备份已完成，真实用户数据目录未被当作测试环境清理。
