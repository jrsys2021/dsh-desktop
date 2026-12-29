# DSH Desktop 开发指南

本文覆盖本地开发、验证、补丁维护和各平台原生打包。运行架构见[运行架构](architecture.md)，正式发布流程见[发布手册](release-runbook.md)，安装与运维分别见[安装指南](installation.md)和[运维指南](operations.md)。

## 环境要求

- Node.js 22 或更高版本
- npm
- macOS（Apple Silicon 或 Intel）、Windows x64 或 Linux x64

当前基线固定使用 `@deepseek-ai/dsh@0.3.0-rc.5`。Windows 和 Linux 安装包通过 Electron 的 Node 模式运行 Harness，macOS 使用 Electron UtilityProcess；它们都不依赖开发命令所使用的独立 Node.js。

## 本地开发

```bash
git clone https://github.com/dataelem/dsh-desktop.git
cd dsh-desktop
npm ci
npm run dev
```

`npm ci` 会执行仓库的 `postinstall` 钩子：重放受版本控制的 `patch-package` 补丁，把 DSH 品牌资产安装到固定版本的 Harness 前端，并安装 Electron。

`npm run dev` 会依次准备 Office 运行时和模板、准备 PPT 运行时，然后启动 Electron 壳和 Host。未打包开发版默认使用仓库下的 `.build/office-runtime/primary-runtime`（由 `office:prepare` 生成）；`DSH_DESKTOP_PRIMARY_RUNTIME_DIR` 只在需要测试其他运行时时使用。已安装的正式包始终使用 `Resources/office-runtime/primary-runtime`，会忽略这个开发覆盖变量。

开发构建使用单独的应用名 `DSH Desktop Dev` 和单独的用户数据目录 `dsh-desktop-dev`，不会复用正式版 DSH Desktop 的数据。多个开发 worktree 默认仍共享这个开发 Profile；测试 Profile、插件、迁移或恢复流程时不要同时启动多个 worktree。

需要并行运行另一个 worktree 时，设置不同的 `DSH_DEV_PROFILE` 目录名，并使用未占用的回环端口 `DSH_DEV_HARNESS_PORT`、`DSH_DEV_MOBILE_PORT`。例如在 macOS 上：

```bash
DSH_DEV_PROFILE=dsh-desktop-dev-workbench DSH_DEV_HARNESS_PORT=43132 DSH_DEV_MOBILE_PORT=43133 npm run dev
```

PowerShell 中请先设置同名环境变量 `$env:DSH_DEV_PROFILE`、`$env:DSH_DEV_HARNESS_PORT` 和 `$env:DSH_DEV_MOBILE_PORT`，再执行 `npm run dev`。Profile 必须是独立目录名，不能使用 `dsh-desktop`；端口必须是 1024 到 65535 之间互不相同的整数。生产构建会忽略这些覆盖变量。默认值仍为 `dsh-desktop-dev`、Harness 端口 43130 和手机端口 43128。

## 工作台包生命周期

工作台市场解析审核通过的目录条目，但把包安装、更新、选择切换、移除和运行时协调交给 Plugin Manager。安装记录只描述目录来源，不代表插件正在运行。库存接口返回 Plugin Manager 的 bundle 和插件快照；客户端在收到 `plugin-manager/changed` 后刷新，而不是把保存的侧栏条目或已安装包文件当作激活证据。

目录安装要求 generation 后端提供已验证安装能力。后端在发布前检查预期的包名、版本和 registry 完整性；Release 下载继续执行 SHA-256 校验。不支持该能力的后端会拒绝已验证安装，而不是回退到未经校验的 pnpm。更新只替换预期包，并保留 Manager 的保护与回滚机制。

实际应用结果决定下一步动作：`applied`、`restart-required`、`failed`、`cancelled` 或 `overridden`。不使用静态客户端/服务端包分类器决定这些路径。打包版 HMR 回退报告 `module-comparison`，不会假称完成了模块替换。这不增加未发布的本地工作台身份支持；注册和面板挂载仍是两个独立验收阶段。

## 验证

提交改动前至少运行：

```bash
npm test
npm run typecheck
npm run build
```

静态检查不能替代运行时验证。涉及启动、Profile、插件、原生对话框、更新、手机访问或打包的改动，还必须在真实应用流程中验证。

如果在不干扰本机网络的情况下验证 Cloudflare 到 Pinggy 的降级路径，可以带故障模拟启动开发版：

```bash
DSH_TUNNEL_FORCE_PINGGY=1 npm run dev
```

然后在手机连接页面启用临时公网隧道。隧道状态应显示 `pinggy`，生成的 URL 应使用 Pinggy 主机名。该变量只影响当前命令启动的进程；下次启动时不设置即可恢复默认的 Cloudflare 优先行为。

只有在 Cloudflare 启动失败时才会自动回退。若已经显示 Cloudflare 配对链接但手机无法打开，请在配对页点击“扫码打不开？换一条线路”/“Can't open? Try another link”切换到 Pinggy。

## 项目地图

```text
src/main/shell/          正式 Electron 主进程入口
src/host/                Harness 子进程，由 ELECTRON_RUN_AS_NODE 启动
src/main/profile/        Profile 复制、generation 投影和插件维护
src/main/recovery/       致命报告、安全模式 Profile 和修复状态
src/main/mobile/         手机配对 Bridge 和可选 Cloudflare 隧道
src/main/update/         安装版更新状态与生命周期
src/preload/app.ts       打包版 preload
src/shared/              共享契约和桌面菜单定义
packages/                随应用打包的桌面支撑包
patches/                 针对固定版本 Harness 包的可重放补丁
build/                   随包 HTML、图标、Office CLI 和 pnpm 调用入口
scripts/release/         打包、签名、公证和发布产物脚本
scripts/ppt/             PPT 运行时和模板生成
scripts/verify/          目标、打包和冒烟检查
test/                    单元测试和源码契约回归
.github/workflows/       原生 CI、签名、发布和上传工作流
```

## 维护上游补丁

桌面产品有意复用上游 Harness UI。桌面特有的模型提供方引导、Preset 传输、模型选择、工作区、品牌和布局改动都保存在 `patches/` 下，而不是作为 `node_modules` 中未跟踪的修改。

`@deepseek-ai/dsh-host-open-in-app@0.2.1-rc.3` 补丁承接了 V0.12.2 对 [PR #709](https://github.com/dataelem/dsh-desktop/pull/709) 的适配（对应 [#686](https://github.com/dataelem/dsh-desktop/issues/686)，最初针对 `0.2.0-rc.2`）。外部独立应用启动会不区分大小写地移除继承的 `ELECTRON_RUN_AS_NODE`，再合并适配器显式传入的环境；GitHub Desktop 的 Windows CLI 适配器保留显式 Node 模式；共享子进程清理逻辑和内部 runner 不变。`test/open-in-app-environment.test.ts` 覆盖安装包、生成的 resolver 和 Host 路由；设置 `DSH_TEST_OPEN_IN_ELECTRON=1` 可加入使用临时数据目录且不打开窗口的原生 Electron 检查。请用独立 Node 运行这些测试，不要用 Electron Node 模式，因为其中的子进程 fixture 使用 `process.execPath`。当固定版本上游在两种产物中提供等价行为后移除该补丁。升级或退役补丁时请验证 Windows 原生 Open In。

升级 Harness 时按以下步骤执行：

1. 安装目标上游版本；
2. 核对 Settings、Credentials、Provider Directory、工作区和 Preset 契约；
3. 重新应用或改写每项桌面定制；
4. 重新生成对应的 `patch-package` 补丁；
5. 运行完整自动化测试；
6. 启动真实应用并验证每个受影响的用户流程。

`node-pty@1.2.0-beta.15` 的 helper 路径补丁在原有 #615/#646 修正和外部 helper 支持基础上，只把完整的 `app.asar` 和 `node_modules.asar` 路径段映射到解包副本，已经解包的路径保持不变。保留解析顺序：显式 `DSH_NODE_PTY_SPAWN_HELPER`、可执行文件同级、默认模块相对 helper。只有当固定版本上游保留这些行为并通过 `test/node-pty-helper-path.test.ts`（真实模块求值和记录原生调用）和 `test/node-pty-asar-layout.test.ts`（归档与已解包布局下真实 macOS PTY，包含默认和外部 helper）时，才移除补丁的该部分。路径测试不能替代原生或已安装应用测试。

## 打包

Harness 包含与架构相关的原生依赖。每种安装包必须在其运行的操作系统和架构上构建。

```bash
# macOS Apple Silicon，在 Apple Silicon Mac 或 runner 上执行
npm run package:mac:arm64

# macOS Intel，在 Intel Mac 或 runner 上执行
npm run package:mac:x64

# Windows x64 NSIS 安装包，在 Windows x64 机器或 runner 上执行
npm run package:win

# UOS V20 x86_64 / Linux x64 deb，在目标 Linux 机器上执行
npm run package:linux:x64

# 独立开发身份和 Profile
npm run package:dev:linux:x64
```

不要在 macOS 或 Linux 上调用 `electron-builder --win` 生成可分发的 Windows 包；目标验证脚本会主动拒绝宿主与目标不匹配。

本地未签名的开发包请使用对应的 `package:dev:*` 命令。安装包通过打包后的 Electron 运行时运行 Host 和包命令（macOS 为 Helper 的 Node 模式，Windows 为可执行文件的 Node 模式）；`app.asar.unpacked` 下不应存在独立的 `node_modules/node`。交付前需要验证打包后的原生模块、pnpm 和 Harness 冒烟测试，以及最终签名安装包的独立已安装应用冒烟测试。Office 准备步骤包含在 dev、build 和 test 中：它会将哈希锁定的原生 Python 和 wheel 下载到 ASAR 之外的 `.build/office-runtime`，不会携带第二套 Node 运行时。详见 [Office 运行时](office-runtime.md)。固定的 Electron 44.7.0 必须保持与原生加载器兼容：如果 Electron 在 Node 模式下无法加载它，`scripts/verify/verify-target.mjs` 会拒绝打包；更换 Electron 仍需重新完成 Windows 正式包验证。打包前可运行 `node scripts/verify/probe-electron-node-runtime.mjs`，它会通过 Electron Node 模式从仓库启动 Harness，使用临时 `DSH_HOME` 并检查认证 HTTP 响应；Windows CI 每次构建都会运行该检查。

Linux x64 在发布工作流中于 Ubuntu 24.04 原生构建，并作为未签名 `.deb` 和 `latest-linux.yml` 发布；签名测试上传会在 `target=all` 和 `target=linux` 时包含它，但不支持应用内自动更新或应用回滚。本地 Linux 打包仍是目标平台验证路径。UOS V20 必须允许下载的构建工具和本地构建的 ELF 在应用执行策略下运行。保持 Chromium sandbox 开启；不要使用 `--no-sandbox` 或关闭系统安全设置来让构建通过。如果已验证工具在初始化前退出，可用以下脚本收集只读映射证据：

```bash
python3 scripts/verify/probe-linux-exec-policy.py /path/to/tool /bin/ls
```

若只读映射成功、映射为可执行时返回 `EPERM`，而系统可信 ELF 可以执行，说明存在执行策略边界；脚本本身不能确定具体拦截策略。请让管理员按组织流程批准工具链并保留审计证据，不要复制可信程序的安全属性或修改 ELF 验证设置。

对于没有可用 GLES 上下文的虚拟机，可在桌面会话权限下运行可选的导航验证：

```bash
DISPLAY=:0 DSH_NAVIGATION_SOFTWARE_RENDERING=1 node scripts/verify/verify-desktop-navigation.mjs
```

该命令只额外加入 `--disable-gpu`，保留渲染进程 sandbox，验证的是软件渲染而不是默认 GPU 路径。默认 GPU 探测失败仍须如实报告。

Linux 使用与 Windows 相同的 40 DIP 标题栏、原生窗口控制覆盖层和应用/编辑菜单，`.deb` 需手动升级；自动更新和应用回滚仍不支持。固定的 LibreOfficeKit 在没有兼容原生引擎时使用随包的 WASM 引擎。验证时必须执行与打包版 Harness、终端、PPT 和 Office 相同的 afterPack 关卡，然后在一次性测试环境中安装并启动 `.deb`。仅生成 deb 不能证明 UI 激活或模型请求成功。

正式的 macOS/Windows 产物由 tag 工作流构建、签名并发布；Linux x64 包由同一工作流原生构建并以未签名形式发布。本地构建或 PR 检查不能替代正式发布证据。

## 贡献规范

- 不得在 Issue、日志、截图、fixture 或测试数据中包含真实 API Key。
- 保留工作区中无关的改动。
- 临时研究、本地报告和内部工作文档放在已忽略的 `doc/` 目录。
- 仓库只保留一份中文 `README.md`；修改用户可见功能、安装、开发或运维事实时，同步更新对应的中文文档和测试。

### 可选工作台壳审计

`@deepseek-ai/dsh-web-frontend@0.2.1-rc.3` 补丁承接 #762：壳审计只豁免记录在失败快照中的、manifest 声明为可选的工作台入口。必需入口和未知入口仍会导致失败，诊断信息保持可用。rc.3 壳仍会执行存在冲突的审计，因此 rc.2 补丁被移植到当前资产而不是退役。`test/client-shell-failure-isolation.test.ts` 使用真实 Cordis 依赖闭包执行固定版本壳的 boot、audit 和 mount 函数。当上游提供等价隔离和必需入口处理后再移除该补丁。
