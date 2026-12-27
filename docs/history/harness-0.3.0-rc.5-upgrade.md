# Harness 0.3.0-rc.5 升级记录

这一节记录从 `0.2.2-rc.5` 升到 `0.3.0-rc.5` 的依赖、补丁、桌面适配和本机验收。安装包、Windows/macOS、签名公证、企业网关、插件市场和手机桥接还没有验证。

## 上游变化

本次把根目录全部 223 个 `@deepseek-ai/dsh*` 精确版本升到 `0.3.0-rc.5`，并跟随上游把 Cordis 从 `4.1.0` 升到 `4.2.1`、React 从 `18.3.1` 升到 `19.3.1`。桌面壳继续复用 Harness runtime 和 Web UI，没有新建业务 runtime。

升级中需要适配的主要上游接口变化：

- 客户端包使用 `/client` 子路径导出和 `exports.native` 契约，测试与桌面插件发现按 0.3 的实际入口更新；客户端模块还引入了 `import.meta`、`structuredClone` 等浏览器环境假设。
- 布局和设置改为 slot factory 体系：`renderFactorySlot`、`settings.section.view`、`useSidebarOccupied`、`useDocumentPortal`/`useMobile` 等参数进入 UI；设置页导航、模型选择、侧栏导航、工作台和技能展示随之更新。
- Host 启动结果提供 `authenticationCookie`；桌面端改用该字段，并新增 `src/host/authentication.ts`、`src/main/shell/backend/parent-authentication.ts` 以及对应 Host 认证测试，替换旧的 `authenticateWebHost` 调用。
- 输入框的引用/命令 chip 选择、删除逻辑在 0.3 的 conversation UI 中发生变化，桌面兼容补丁重新实现 `selectReferenceBeforeDelete` 的选区保护行为。
- 本地文件链接、会话删除、会话截断（rewind）、损坏会话容错、设置存储、提示词与输入准入、插件已验证安装等补丁按 0.3 源码重新生成或调整。
- Office 相关依赖继续跟随上游：`@deepseek-ai/libreoffice-kit` 由 `0.2.3` 升到 `0.2.5`，`@earendil-works/pi-ai` 由 `1.3.0` 升到 `1.9.0`；`office_template` 返回的 `skill` 改为 `office`，Excel 编辑工具由 `office-xlsx` 改为 `document_convert`，与新 Office skill 入口一致。

## 依赖

根 `package.json` 中 223 个 `@deepseek-ai/dsh*` 全部是精确版本 `0.3.0-rc.5`。直接依赖和 overrides 的主要变化：

- `@deepseek-ai/cordis`：`4.1.0` → `4.2.1`；`cordis-plugin-group/hmr/include/loader`：`1.1.0` → `1.2.1`；`cordis-plugin-timer`：`1.2.0` → `1.3.1`；`cosmokit`：`1.9.0` → `1.10.1`。
- `react`：`18.3.1` → `19.3.1`；`electron` 仍为 `44.7.0`。
- overrides：`@deepseek-ai/libreoffice-kit` `0.2.3` → `0.2.5`，`@earendil-works/pi-ai` `1.3.0` → `1.9.0`，`koffi` 保持 `3.1.5`。

`package-lock.json` 随依赖升级更新。本次接管的是已完成安装的工作树，没有重新执行 `npm ci`；补丁与版本匹配改由原始 npm 包逐个重放验证。

## 补丁

`patches/` 现在有 47 个 `.patch`：

- 39 个 Harness 包补丁改为 `0.3.0-rc.5`。
- 新增 `cordis-plugin-loader` 1.2.1、`libreoffice-kit` 0.2.5、`pi-ai` 1.9.0、`pnpm` 11.28.5 补丁；`node-addon-system` 0.1.2、`node-pty` 1.2.0-beta.15、`sherpa-onnx-node` 1.13.8 按新环境更新。
- 删除 45 个旧版本补丁（含 `undici` 8.11.2 等），不再保留重复的 0.2.2 补丁文件。

2026-12-28 对 47 个补丁逐个执行 `npm pack` 原始包解包 + `git apply --check`，47/47 通过；对工作树已应用的 47 个补丁逐个 `git apply -R --check`，47/47 通过。

## 本机验收

环境是 Linux x64、Wayland、Node v26.15.1（`/opt/nodejs/bin/node`），分支 `main`，基线提交 `92f7f7f`。

- `npm run typecheck` 通过。
- `npm test` 通过：402 个文件通过、7 个跳过（共 409），3734 个用例通过、23 个跳过（共 3757），EXIT 0。
- `npm run build` 通过。`office:prepare` 生成 linux/x64、Python 3.12.14 的 Office 运行时，模板资源 `e5c37d17dedb`；`ppt:build` 与 electron-vite 构建成功。
- `node scripts/check-upstream-baseline.mjs` 通过：`upstream baseline 0.3.0-rc.5 与锁文件一致，已登记模块都在仓库里`。
- 真实窗口验收：以隔离数据目录启动构建产物（`DSH_DESKTOP_DATA_DIR` 指向临时目录），取消 `ELECTRON_RUN_AS_NODE` 后用本机 electron 运行。Host 在随机回环端口就绪，日志出现 `Harness is ready`、`renderer recovery: load-completed` 和 `budget-reset`；通过 Wayland portal 截屏确认 DSH Desktop Dev 窗口显示完整侧栏、工作区和首页输入框，首帧非空白、无窄带窗口。验收后已关闭隔离进程。
- 启动日志仍有 splash 阶段 `desktop-titlebar:set-theme` 无 handler 的报错；对应 handler 在 0.2.2 基线已存在，不是本次 0.3 升级引入，也不影响首屏加载。

测试需要使用系统 Node，不能使用 Desktop 注入的 `ELECTRON_RUN_AS_NODE` 包装器；该包装器会把 `process.execPath` 指向 Electron 可执行文件，导致依赖 Node 进程路径的回归文件失真。

## 未验证

- 没有构建和安装新的安装包，没有验证安装迁移、更新器、签名和公证。
- 没有在 Windows/macOS 验证，也没有验证 Windows junction/物理路径相关解析。
- 没有验证真实会话搜索、模型登录、企业网关、插件市场安装、手机桥接和浏览器内完整交互路径。
- 没有重新执行一次干净的 `npm ci`；当前依赖树来自接管时已完成的安装。
