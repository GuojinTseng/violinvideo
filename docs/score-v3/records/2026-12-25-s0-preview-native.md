# S0 旧稿隔离预览补验 · 2026-12-25

## 范围

在外部临时目录提供合成 `data/library.json`，以 `VIOLIN_PORT=18311 VIOLIN_SCORE_V3_PREVIEW=1 VIOLIN_STATE=data/test.json` 启动服务。本轮只使用仓库内固定样本 `fixtures/old-autosave.json`；没有读取 18310 的浏览器存储、用户草稿或正式数据。

`/score-v3` 的读取、表格展示、翻页与备份仍不调用旧编辑器。页面现在明确显示来源：当前浏览器的 origin 或所选文件名。旧版 `/` 入口保留；新版预览开关仍默认关闭。当时旧版 `score.js` 自身的载入、翻页与 `persist()` 仍耦合；后续已按 [S0.3 补验](2026-12-25-s03-read-save.md)拆分。

## 实测

- `zsh macos/run-v3-acceptance.sh`：通过。新增的 `WKWebsiteDataStore.nonPersistent()` 窗口先写入固定测试字符串，再进入 `/score-v3` 读取、上一小节/下一小节、生成备份 Blob、以 `File` 事件重开副本；每步对照旧键原字符串，最后只删除该临时窗口中的测试键。原有存储、跨窗口竞争、只读渲染、五步校对、进程中断恢复与编辑历史验收一并通过。
- `node --test test_score_v3_preview.mjs`：5/5。固定样本摘要、只读存储、旧版与未知版本处理通过。
- `python3 -m unittest test_score_v3_server`：2/2。开关关闭时 `/score-v3` 为 404，旧入口为 200；开启后显式白名单与缺文件路径通过。
- 隔离端口直接 HTTP 检查：`/score-v3` 和 `/score-v3/preview.js` 均为 200、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`；JS 为 `text/javascript; charset=utf-8`。

## 尚未覆盖

自动测试用 `File` 事件和截获的备份 Blob 核对了读取、序列化内容；没有操作者使用系统文件选择器和真实下载保存面板的记录，也没有真实用户旧稿所在的原始 WKWebView 容器。此记录完成时 S0.3–S0.5 均未勾选；后续 S0.3 已完成。真实下载文件重开与旧稿来源清单仍待处理。
