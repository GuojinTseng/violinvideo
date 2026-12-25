# V3 实施记录 · 独立 WKWebView 验收程序
日期：2026-12-24。续接 [本机浏览器验收记录](2026-12-24-s2-browser-acceptance.md)。
状态：**原生验收程序已开发、编译及签名验证通过；当前执行环境启动进程失败，实际 WKWebView 验收仍待完成。**

## 本轮实现

- `macos/v3-acceptance.swift`：独立 AppKit/WKWebView 测试程序，固定访问 127.0.0.1:18311 的测试页，仅使用随机 `xianjian.score.v3.test.native-UUID` 测试数据库。独立 bundle ID `local.violin.xianjian.v3.acceptance`，不修改现有弦间 App、原生启动器、旧稿或 18310 服务。
- 正常模式：调用现有存储验收页执行七项检查；两个独立 NSWindow/WKWebView 共享该测试程序的站点数据存储，各自暂存同一基础版本的不同修订，并发发布只允许一个成功，检查失败暂存保留及旧版本仍能打开。随后在实际 WKWebView 中检查六个小节的 SVG 符头计数、字段映射和 viewBox；这不是逐像素视觉验收。
- 中断模式：先为随机测试数据库提交第 0 版本、完成第 1 版本暂存，再让专用测试进程自身通过 _exit(86) 非正常终止（不影响生产 App）；恢复模式在全新进程打开同一测试库，确认第 0 版本仍为当前头及第 1 版本暂存存在，验证恢复提交，再清理仅本次测试数据库。
- `macos/run-v3-acceptance.sh`：编译/签名独立测试 App 后按 normal、interrupt、recover 运行，检查中断退出码。失败保留测试库名称供诊断。对编译成功且未修改源的程序复用可执行文件。编译器临时模块缓存已清理，避免额外占用约 248 MB。

## 验证结果

- macOS 26.7.3 / Intel x86_64；Swift 6.3.3，Swift 5 语言模式。
- Swift 原生编译成功。生成的测试程序为 Mach-O 64-bit x86_64，codesign 验证有效。
- zsh 和独立 JS 探针语法检查通过。
- 原有 102 项回归仍全部通过（6 Python、8 协议、88 JS），日志 `s2-native-regression.txt`。
- 当前执行环境直接启动专用测试程序，进程退出码 **134**，未输出任何 WKWebView 测试结果。无法据此判定实际应用行为或精确启动失败原因；本轮不标记 WKWebView 测试为通过。
- 18311 服务仍在监听。旧 App 未重启、更换或修改。此轮未改变服务器路由及业务代码，不需要重启测试服务。

## 本机执行方法

保持原来运行 18311 服务的终端窗口，在另一个正常终端执行：

```sh
cd ~/Guojin-Dev/ViolinVideo && zsh macos/run-v3-acceptance.sh
```

正常完成应分别打印 `WKWebView storage: PASS`、`WKWebView cross-window race: PASS`、`WKWebView render: PASS`、`NATIVE ACCEPTANCE PASS`、`INTERRUPTION READY`、`PROCESS REOPEN RECOVERY PASS`，具体结果以实际输出为准。失败需保留终端输出及测试数据库 UUID。退出码 86 仅在脚本的 interrupt 子进程是预期，不会终止正式 App。

**边界**：这是本地 WKWebView、独立窗口和应用进程重开测试；没有物理断电、正在提交时杀死 WebKit 数据进程或真实磁盘配额验证。不能为了耗尽配额大量写文件、耗尽用户磁盘。S0/S1 余留及 S2.3–S2.5 正式勾选仍以实际验收证据为准。

## 本机首次运行反馈与修复

用户在正常终端运行验收程序后，收到 `WKErrorDomain Code=4`、`Test page script not initialized`。说明验收执行到了 WKWebView JavaScript 检查，但页面的测试按钮处理器尚不可用；不能由此判定 IndexedDB 或 V3 存储失败，也不能断定原因必然是时序。

修订 `macos/v3-acceptance.swift`：
- 在 documentStart 收集模块加载错误及未捕获 Promise 异常。
- 等待实际 onclick 初始化（最多 10 秒），不在导航结束后直接认定脚本已就绪。
- 若仍未就绪，只允许显式导入当前测试页面唯一、已知、同源的模块 URL；如导入失败，输出模块异常及页面 URL、标题、readyState、模块路径和捕获错误。如显式导入后功能测试通过，单独标记 `explicit-module-import`，不将声明式初始化视为通过。
- 独立窗口探针的动态模块导入改为同源绝对 URL，规避原生 JavaScript 调用的相对路径基准歧义。

Swift 语法及五个 JS 片段语法检查、脚本语法检查均通过；通过服务端内存 HTTP 请求复查固定页面、入口 JS、主要依赖、schema 及 fixture 均为 200，JavaScript MIME 正确。未修改服务端、生产 App 或用户数据；18311 不须重启。仍需正常终端复验，若失败请保留完整诊断。

修订版原生程序重新编译和签名验证通过，待用户正常终端复验。

## 修订版本机复验：通过

证据：用户在正常终端执行修订后的测试程序所提供的完整结果，见 `s2-native-user-terminal.txt`。本次 storage 与 render 的 initialization 均为 normal，没有发生显式模块导入回退。用户环境报告 AppleWebKit/605.1.15，XianjianV3Acceptance/1.0，Intel Mac。User Agent 不用于推断实际 macOS 版本：系统版本字符串可能因兼容性固定。

| 实际验收 | 结果 |
|---|---|
| WKWebView 页面声明式模块初始化 | 正常 |
| 真实原生 IndexedDB 七项检查 | 通过 |
| 两个独立测试窗口同基准竞争 | 通过，仅一次提交、另一暂存保留 |
| 六小节静态 SVG、字段对照、viewBox | 通过，44/44 符头及字段，14 条符梁边、1 条连音线、1 个节奏确认 |
| 专用测试 App 强制退出后新进程打开 | 通过，已提交基础版本及暂存保留，恢复提交成功 |

决策：S2.3 独立持久化基础验收完成（五个存储仓方案，不额外拆出重复证据仓；编辑命令正逆历史按 S3 实施）。S2.4 原子提交、恢复和双窗口竞争基础验收完成，但完整历史备份须随 S3.4 补齐，真实配额与写入中途异常中断未验证；S2.5 只读单向对照的固定样本功能验收完成，更多复杂谱面及逐项人工视觉仍待检查。S0 文件选择、下载等余留与 S1.1 扩展契约余留照旧列账。暂不把整个 S2 标为所有条件已通过，不开启生产写路径。已达到进入 S3 离线编辑事务开发所需的存储和恢复基础；后续仍以固定副本验证，没有真实用户稿写授权。
