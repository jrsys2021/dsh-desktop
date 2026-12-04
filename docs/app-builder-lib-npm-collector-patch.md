# electron-builder npm 依赖收集补丁

目标：`app-builder-lib@26.15.3`。兼容补丁为 `patches/app-builder-lib+26.15.3.patch`。

## 问题

Windows 打包时 collector 通过 `powershell.exe -EncodedCommand` 执行 `npm list`。PowerShell 会把自身工作目录的盘符规范成大写（`e:\dsh-desktop` 变成 `E:\dsh-desktop`），而 npm 11/12 按磁盘上的实际大小写解析项目树：只有与磁盘一致的大小写能解析，盘符换一种写法时根依赖全部返回 `{missing: true}`。collector 把这些条目转成 `<pkg>@undefined` 节点并从 `app.asar` 中丢弃，afterPack 的 `verify-packaged-harness` 随即以 `Packaged dependency @deepseek-ai/cordis is missing` 失败。同一命令只是把 cwd 的盘符换一种写法就会复现，与依赖本身无关；npm 11.21.3 与 12.x 均能复现。

本机项目位于 `e:\dsh-desktop`，因此只要打包入口经过 PowerShell 就会命中。上游把 `.cmd` 交给 PowerShell 是为了规避 CVE-2024-27980 和 shell 注入，这一点保持不变。

## 补丁内容

仅在同时满足以下条件时改变 spawn：`process.platform === "win32"`、命令名为 `npm`、命令同级的 `node_modules/npm/bin/npm-cli.js` 存在。此时改用 `process.execPath` 直接执行该 CLI，参数原样传递，并把 cwd 的盘符改为小写；其余情况（pnpm/yarn/bun、非 npm 调用、定位不到 CLI 的 npm 安装）继续走原有 PowerShell 包装，cwd 不做改写。直接执行 `.js` 入口不经过 `.cmd`，也不经过 shell，因此不重新引入 CVE-2024-27980 的注入面。

补丁不改 collector 的依赖合并、忽略列表、stderr 归类和 `npm list` 退出码 1 的处理。

## 回归

- `test/app-builder-lib-collector-patch.test.mjs`：断言补丁文件名与已安装版本一致；在子进程里把 platform 固定为 win32 并替换 `spawn`，验证 npm 分支选择 `process.execPath`、参数为 `[npm-cli.js, ...args]`、cwd 盘符被小写；定位不到 CLI 时退回 `powershell.exe -EncodedCommand` 且 cwd 不变。测试依赖已安装的 `node_modules` 和执行过 postinstall 的补丁。
- `npm run package:win` 的 afterPack `verify-packaged-harness` 是端到端回归：补丁失效时它以缺包失败，而不是继续产出缺依赖的安装包。

## 移除条件

上游不再用 PowerShell 包装 npm 调用，或通过其他方式保证传给 npm 的 cwd 与磁盘大小写一致，并且 `verify-packaged-harness` 覆盖这一场景后删除补丁。升级 `app-builder-lib` 时先判断该方法是否变化，不机械调整上下文。
