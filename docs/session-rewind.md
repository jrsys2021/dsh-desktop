# 对话退回（Rewind）

对话退回把会话截断到某条用户消息发送之前：用户点该消息下的"退回"→确认"不可退回"→会话退回到该消息发送前的状态（含上下文）。这是**销毁式就地截断**，不是新建分支副本，被撤销的内容在磁盘上真正删除、不可恢复。

## 交互

- 每条 durable 用户消息的图标行在"复制""分支"之外新增"退回"按钮（图标 `IconRefreshOutlineRegular`）。仅在所属 `session/rewind` 权限时出现；`pending`/`echo` 气泡不提供。
- 点击弹出确认框：标题与正文提示"不可退回"，主按钮"退回"、次按钮"取消"。确认后调用控制器 `session/rewind`。
- 运行中的回合不允许退回（`session/rewind-busy`）；必须先停止当前回合。退回进行中按钮灰显（`rewindUnavailable`），失败原因以弹窗显示，`session/rewind-busy` 与 `session/rewind-unavailable` 有本地化文案。
- 未 seed 的普通会话退回第一条 durable 消息（`keep === 0`）时，删除会话并打开一个新的空会话，等价于"清空"。
- 退回成功后客户端重新加载该会话的投影（`manager.rewind` 清 projection store + `Session.resync()`），被退回的消息立即从对话流消失，无需重启。

## 后端语义（`dsh-api-session-controller`）

`rewind({ sessionId, atSeq })`，`atSeq` 为被点用户消息的 `user/message` 事件 seq：

1. `observeSession` 取得事件；`events[atSeq]` 必须是 `type==="user/message" && surfaceOp==="append"`，否则 `session/rewind-unavailable`。
2. 自 `atSeq` 向前找最近 `turn/start`，其 seq 即保留边界 `keep`；找不到 → `session/rewind-unavailable`。
3. 若日志末尾有未闭合回合（最后 `turn/start` 晚于最后 `turn/end`）→ `session/rewind-busy`。
4. seeded（fork 出来的）会话若 `keep < inheritedEventCount` → `session/rewind-unavailable`，绝不把 fork 继承前缀整段删掉。
5. `removes = !isSeeded && keep === 0`：`workspaceRegistry.forgetSession` → `persistence.delete` → 广播 `api-session/removed`，返回 `{keptEventCount:0,removed:true}`。否则 `disposeOwned` → 打开 write handle → `truncateFrom(keep)` → `flush`/`close`，返回 `{keptEventCount:keep,removed:false}`。
6. 截断后 `agents.resolveAgent(sessionId)` 重新激活会话（否则该会话永久停在 disposed，输入框显示"会话不可用"）。
7. 拆分后仍有 live agent/session → `session/rewind-busy`；其余异常 → `session/rewind-cleanup-failed`。

### `inheritedEventCount` 不是 fork 标记（重要）

`inheritedEventCount` 由日志里**最后一条** `session/end-seed` 推导（`dsh-session-persistence-jsonl` 的 `format.ts`），任何被 resume 过的会话都会把 resume 点当成继承前缀（例如本会话 resume 后为 1889）。早期实现用 `keep <= inheritedEventCount` 判断"退到继承前缀"，导致每次重启后再退回都误删会话（标题与工作区条目消失）；`truncateFrom` 中同理的无条件守卫会让 resumed 会话退回直接抛 `RangeError`。两处现在都只在 `isSeeded === true` 时生效。

所有文件以源码层方式修改对应包 `lib/*.js`、`lib/**.d.ts` 与生成的 typert/客户端 bundle，再由 patch-package 捕获。

## 五个补丁（Harness 0.2.2-rc.5）

| 包 | 改动 | 移除条件 |
| --- | --- | --- |
| `dsh-session-persistence` | `SessionHandle.truncateFrom(seq)` 契约 | 上游提供等价截断接口 |
| `dsh-session-persistence-jsonl` | `truncateFrom` 实现：定位 keep 结束字节、原子重写（POSIX rename / Win32 `MoveFileExW` REPLACE+WRITE_THROUGH）、下调 cursor/observedLength、丢弃 torn 尾、失败回滚 | 同上 |
| `dsh-api-session-controller` | `session/rewind` 命令、装饰器/包装、open-turn busy 校验；`SessionRewindRequest/Value`、错误码；`client.js`/`typert.host.js`/`typert.remote-client.js`/`*.d.ts` 契约 | 上游提供 rewind remote |
| `dsh-api-remotes` | 客户端聚合公开描述 `lib/client.js` 增加 `session/rewind` 条目（`ctx.remote.session.rewind` 的另一独立描述源） | 同上 |
| `dsh-client-ui-chat` | 退回按钮、确认框、`rewindAt` 透传、`apply` 接线、8 语言文案 | 上游 UI 提供 rewind 入口 |

## 派生数据一致性（无需额外补丁）

日志是唯一真相，其余基于 seq/文件标识派生：

- `dsh-session-query-sqlite`：以 `fileRevision`（`dev:ino:size:mtimeNs:ctimeNs`）判断变更；截断后文件 stat 标识改变，revision 变化 → 下次观察重新索引。
- `dsh-session-projection-cache` / `dsh-session-stats`：以 `restore()` 折回，`row.seq > endSeq` 的行在读取时被丢弃，从 0 重放（`baseSeq===0` 不抛错），并把修正后的 checkpoint 回写——不会残留被删事件产生的幽灵节点。
- `dsh-session-telemetry`：监听 `session/disposed` 退役条目，重新观察时按截断后事件重建。
- `dsh-session-title`：标题以 `session/title` 事件存储，退回至该事件之前会被一并截断，投影随之回退。

## 已知待完善（未在本补丁内实现）

- **附件 GC**：截断后不再被任何事件引用的独占附件未清理（共享附件亦未保留判定）。附件属 `dsh-attachment-local` 子系统，需要独立的引用扫描与独占/共享判定。
- **可选退回压缩**：需求 4 的"退回后按阈值触发一次 summary 压缩（origin=`rewind`）"未接线为默认关闭的设置项；当前退回只做纯截断。
- **多窗口广播**：宿主未新增 `api-session/rewound` 事件，只有发起退回的窗口会重新加载投影；其它窗口/其它客户端要重新打开该会话才能看到截断结果。
- **附件 GC** 与 **可选退回压缩** 同上，未实现。

## 回归

- `test/session-rewind-truncate.test.ts`（9）：真实 jsonl 持久化上的中段/空/重追加/只读拒绝/越界/torn 尾/无残留 temp/revision 变化。
- `test/session-rewind-command.test.ts`（7）：控制器命令体（中段截断并重新激活、首条删除、live 拒绝、非用户消息拒绝、open-turn busy、resumed 会话按截断处理、seeded 会话拒绝继承前缀内的 cut）。
- `test/session-rewind-client-contract.test.ts`（3）：客户端 rewind 路径（清投影并 `resync`、返回 removed、UI 不吞错误并在删除后开新会话）。
- `test/session-rewind-remote.test.ts`（2）：`ctx.remote.session.rewind` 契约与浏览器/standalone codec 对齐。
- 补丁可重放性：对 5 个包的 `npm pack @0.2.2-rc.5` 纯净副本执行 `git apply --check` 全部通过。

修改 UI 或客户端 bundle 后需重新打包安装（`D:\win-unpacked` 安装版不受 `E:\dsh-desktop\node_modules` 改动影响）。真实桌面端到端（点按钮→确认→视图回到发送前）须在重装后于 Windows 上验收。
