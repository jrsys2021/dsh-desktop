# electron-builder npm 依赖收集补丁

目标：`app-builder-lib@26.15.3`。兼容补丁为 `patches/app-builder-lib+26.15.3.patch`。

## 问题

Windows 打包时，collector 通过 `powershell.exe -EncodedCommand` 执行 `npm list`，PowerShell 会把自身工作目录的盘符统一改成大写。npm 解析项目树时，会把 cwd 和 `node_modules` 里 `file:` 依赖的 junction 目标做比较，而 junction 目标保留的是**执行安装时 cwd 的盘符写法**。两者大小写不一致时，`npm list` 会把一批根依赖报成 `{missing: true}`。collector 把这些条目转成 `<pkg>@undefined` 节点，然后静默地从 `app.asar` 里丢掉；afterPack 阶段的 `verify-packaged-harness` 接着以 `Packaged dependency @deepseek-ai/cordis is missing` 失败。

在本仓库实测：junction 目标为 `E:` 时，cwd 用 `E:` 缺 0 个、用 `e:` 缺 71 个；把 junction 改成 `e:` 后结果正好反过来。npm 11.21.3 与 12.x 都能复现。junction 的写法取决于在哪个终端执行 `npm ci`：Git Bash 和 PowerShell 一般是 `E:`，以 `e:\...` 打开的编辑器终端可能是 `e:`。所以 cwd 写死成哪种大小写，都会在另一种安装环境下出错。早期补丁固定改成小写，就是这样失效的。

上游把 `.cmd` 交给 PowerShell 执行，是为了规避 CVE-2024-27980 和 shell 注入，这一点保持不变。

## 补丁内容

仅在同时满足以下条件时改变 spawn：`process.platform === "win32"`、命令名为 `npm`、命令同级的 `node_modules/npm/bin/npm-cli.js` 存在。此时改用 `process.execPath` 直接执行该 CLI，参数原样传递；cwd 交给 `matchLinkDriveCase` 处理：在 `<cwd>/node_modules` 的顶层和 scope 目录中找第一个指向同一盘符的链接，按它目标路径的盘符写法改写 cwd 的盘符；找不到这样的链接时 cwd 保持原样。

其余情况（pnpm/yarn/bun、非 npm 调用、定位不到 CLI 的 npm 安装）继续走原有的 PowerShell 包装，cwd 不做改写。直接执行 `.js` 入口不经过 `.cmd`，也不经过 shell，因此不会重新引入 CVE-2024-27980 的注入面。

补丁不改 collector 的依赖合并、忽略列表、stderr 归类和 `npm list` 退出码 1 的处理。

## 回归

- `test/app-builder-lib-collector-patch.test.mjs`：
  - 断言补丁文件名与已安装的版本一致。
  - 在子进程里把 platform 固定为 win32 并替换 `spawn`，验证 npm 分支选择 `process.execPath`、参数为 `[npm-cli.js, ...args]`，没有链接时 cwd 不变；定位不到 CLI 时退回 `powershell.exe -EncodedCommand`，cwd 同样不变。
  - 仅在 Windows 上运行：用真实 junction 覆盖"链接目标小写、cwd 大写""链接目标大写、cwd 小写"和"scope 目录下的链接"三种情况。换回固定小写的实现时，这些用例会失败。
  - 这些测试依赖已安装的 `node_modules` 和执行过 postinstall 的补丁。
- `npm run package:win` 的 afterPack `verify-packaged-harness` 是端到端回归：补丁失效时它以缺包失败，而不是继续产出缺依赖的安装包。

## 移除条件

满足以下两点后删除补丁：

1. 上游不再用 PowerShell 包装 npm 调用，或者通过其他方式保证传给 npm 的 cwd 与 junction 目标的盘符写法一致。
2. `verify-packaged-harness` 覆盖了这一场景。

升级 `app-builder-lib` 时，先判断该方法是否有变化，不要机械地调整上下文让补丁勉强应用。
