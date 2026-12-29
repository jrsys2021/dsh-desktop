# DSH Desktop 安装指南

本文说明正式安装包的获取、安装、首次启动、升级和卸载。开发环境与本地打包见[开发指南](development.md)，日常数据维护和故障处理见[运维指南](operations.md)。

## 1. 安装前确认

DSH Desktop 是 Electron 桌面宿主，运行 DeepSeek Harness 及其 Web UI。应用自带 Office 处理所需的 Python 和依赖，不需要单独安装 Node.js、Python 或 Office。使用远程模型时仍需在应用内配置模型提供方和 API 凭据。

支持范围：

| 平台 | 架构 | 安装包 | 说明 |
| --- | --- | --- | --- |
| macOS | Apple Silicon、Intel | 已签名并公证的 DMG/ZIP | 使用官方分发的安装包 |
| Windows | x64 | 已签名的 NSIS 安装程序 | Windows ARM64 暂不支持 |
| Linux | x64 | 未签名的 `.deb` | 仅支持手动升级，不支持应用内自动更新 |

Harness 包含目标平台原生依赖，每种正式安装包都在对应操作系统与架构上原生构建，不能用其他平台产物替代。安装包统一从[官方网站](https://www.dshdesktop.com/zh/)获取。

## 2. macOS 安装

1. 下载与 Mac 架构匹配的 DMG 或 ZIP（Apple Silicon 与 Intel 分开提供）。
2. 打开 DMG，将 DSH Desktop 拖入“应用程序”；若下载的是 ZIP，解压后同样放入“应用程序”。
3. 首次启动时确认来自已验证开发者，并允许系统完成安全校验。正式包已签名并通过公证。
4. 应用会在首次启动时创建自己的用户数据目录。升级时替换应用本身即可，用户数据不会被覆盖。

仅在使用语音输入时，系统才会请求麦克风权限。应用不会申请摄像头或屏幕录制权限。若麦克风被拒绝，可在“系统设置 → 隐私与安全性 → 麦克风”中重新允许后重试。

## 3. Windows 安装

1. 下载 Windows x64 的 NSIS 安装程序。
2. 运行安装程序，按向导选择安装目录。安装器支持自定义目录、桌面快捷方式和开始菜单快捷方式，完成后可直接启动。
3. 安装器会为应用目录配置所需的读取权限，并清理旧进程遗留的桌面服务会话标记，以支持升级时替换正在运行的应用。
4. 升级时请保留原有用户数据目录；选择不同安装目录会形成一份独立安装，安装器不会自动卸载旧目录下的版本，需要自行清理不再使用的旧安装。

Windows ARM64 当前不支持。若企业环境限制下载或执行安装程序，请由管理员按组织策略放行已签名的官方安装包。

## 4. Linux 安装

Linux x64 提供未签名的 `.deb` 安装包，在 Ubuntu 24.04 x64 环境构建。

```bash
sudo apt install ./dsh-desktop-linux-x64-<version>.deb
```

安装后可从应用菜单启动，或在终端运行：

```bash
dsh-desktop
```

注意事项：

- Linux 包未签名，安装系统可能提示包未验证；请仅使用官方网站分发的文件并自行核对下载来源。
- 不提供应用内自动更新或应用回滚。升级时下载新版本 `.deb` 后再次执行 `sudo apt install ./dsh-desktop-linux-x64-<version>.deb`。
- UOS V20 x86_64 使用该系统时，需确保系统执行策略允许构建工具、应用和随附原生程序运行；保持 Chromium sandbox 开启，不要用 `--no-sandbox` 或关闭系统安全设置规避问题。
- Linux 上的 Office/PPT 使用随包提供的 LibreOffice Kit WASM 引擎，不使用系统 `soffice`。不支持 Linux ARM64 或 musl 环境。

## 5. 首次启动与数据目录

正式版使用独立的应用身份和用户数据目录，默认位于系统应用数据目录下的 `dsh-desktop`；开发构建使用 `dsh-desktop-dev`，两者互不共享 Profile 和会话。应用首次启动会创建：

- `launch-root/`：Harness 子进程的中立工作目录；
- `harness/`：`DSH_HOME`，包含 `profiles/`、`sessions/`、`settings.yaml` 及插件数据；
- `bin/`：桌面辅助程序缓存；
- 应用日志目录中的 `harness.log`。

可通过 `--data-dir <目录>` 或 `DSH_DESKTOP_DATA_DIR` 指定桌面数据根目录；可执行文件旁存在 `portable.dat` 时也可启用便携存储。具体优先级、目录布局、日志位置和备份方法见[运维指南](operations.md)。

## 6. 升级与卸载

### 升级

- **macOS / Windows**：安装版会检查更新。发现新版本后先提示用户，只有用户同意后才下载，并由用户选择“重启并安装”。可跳过一个版本，后续版本仍会提示。也可以从官网下载新安装包覆盖安装。
- **Linux**：按上一节重新安装新版本 `.deb` 完成手动升级。

应用升级不会替换 `profiles/`、`sessions/`、插件数据、工作区和模型配置。仍建议在重大升级或手动清理前，先退出应用并备份整个用户数据目录。

### 卸载

- **macOS**：退出应用，将 DSH Desktop 从“应用程序”移到废纸篓。
- **Windows**：在“设置 → 应用”或控制面板中卸载 DSH Desktop。
- **Linux**：

```bash
sudo apt remove dsh-desktop
```

卸载程序通常只移除应用文件，用户数据目录可能保留，以便重新安装或手动备份。确认不再需要后，再按组织的数据保留策略处理用户数据目录；不要用删除 Profile 作为常规排障步骤。

## 7. 开发包与本地安装

需要自行构建或验证安装包时，请使用[开发指南](development.md)中的 `npm run package:*` 命令。`package:dev:*` 生成带开发身份的未签名测试包，不应作为正式分发版本；正式 macOS/Windows 包由对应原生平台完成签名与发布，Linux x64 包由发布流程原生构建。

安装或卸载验证应使用独立测试账号或临时数据目录，不要覆盖真实用户配置。
