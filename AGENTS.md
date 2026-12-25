# AGENTS.md

弦间 · 小提琴练习室：本地 macOS 应用（Python 标准库 HTTP 服务 + 浏览器前端 + Swift WKWebView 壳），配套 310 节小提琴课程视频。本文件写给在不同电脑上接手本项目的 AI 助手（Codex 直接读取本文件，Claude Code 通过 `CLAUDE.md` 的 `@AGENTS.md` 引入）；领域术语见 `CONTEXT.md`，用户使用说明见 `README.md`。

## 运行与目录

- 启动：双击 `弦间.app` 或 `启动弦间.command`（内部调用 `launch.sh`，服务监听 `127.0.0.1:18310`，日志 `data/server.log`，进程号 `data/server.pid`）。停止用 `停止本地服务.command`。
- `server.py` 启动时即读取 `data/library.json`，并把 `data/study.json` 作为个人学习记录（不存在时自动创建默认值）。开发服务器：`VIOLIN_PORT=18311 VIOLIN_STATE=data/test.json python3 server.py`。
- `static/` 前端资源；`static/score-v3/` 是乐谱校对 V3 模块（默认关闭，`VIOLIN_SCORE_V3_PREVIEW=1` 开启预览）。
- `knowledge/*.txt` 是课程大脑的人工整理底稿；`knowledge/reading/NNN.txt` 是逐句精读底稿（格式见 `knowledge/reading/README.md`）。
- `omr/` 本地 Page-OMR 乐谱识别，使用独立 `omr/.venv` 与上游克隆，说明见 `omr/README.md`。

## Git 管理约定（2026-12-25 建立）

- 远程：<https://github.com/GuojinTseng/violinvideo>，分支 `main`。
- **入库**：源码、测试、文档、`static/`、`knowledge/`、`docs/`、`omr/` 除上游外的文件、以及 `data/bailian/qwen3-asr-flash-filetrans/`（310 课字幕 JSON，约 3 MB，重新生成需付费阿里云百炼 API，因此特意入库）。
- **忽略且不提交**：`videos/`（约 11 GB，由用户自行准备）、`engine/` 下的二进制与模型（仅保留 `whisper.LICENSE` 与 `setup-engine.sh`）、`data/` 其余内容、`macos/build/`、根目录 `*.app`、`omr/upstream/`、`omr/.venv/`、`omr/.cache/`、`omr/results/`、缓存与 `.DS_Store`。
- **个人数据，不可从仓库恢复，只能靠备份**：`data/study.json`、`data/universe-edits.json`、`data/course-scores/`、`data/score-book/`。
- `data/video-health*.json` 与 `data/视频健康检查.md` 是一次性诊断报告，不在运行或构建流程中。

## 恢复脚本（别人 pull 后）

- `./setup.sh`（`--skip-omr` 可跳过 Page-OMR）：依次执行 `macos/build.sh` → `engine/setup-engine.sh` → `omr/setup-page-omr.sh` →（存在 `videos/*.mp4` 时）`restore-data.sh`。
- `macos/build.sh`：编译 `macos/build/弦间.app`，并安装到根目录 `弦间.app`；用 `osacompile` 由 `launcher.applescript` 重新生成 `弦间-旧启动器.app`。
- `engine/setup-engine.sh`：从 whisper.cpp `v1.8.2` 编译静态 CPU 版 `whisper-cli`；下载 `ggml-small-q5_1.bin` 并校验 SHA-256 `ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb`；用临时 venv 的 pip 安装 `opencc-python-reimplemented==0.1.7` 到 `engine/deps`。**`BUILD_SHARED_LIBS=OFF` 生成独立可执行文件；`GGML_METAL=OFF` 固定 CPU 推理 —— 实测开启 Metal 时在 Intel 的 AMD Radeon Pro 5500M 上转写结果为乱码，与 README 的「CPU 版」一致。**
- `restore-data.sh` 数据管线（需要 `videos/` 与 ffmpeg/ffprobe）：`catalog.py`（→ `data/library.json`、`data/thumbs/`）→ `build_universe.py`（→ `data/course-brain.sqlite3`、`data/universe.json`）→ `deep_read.py`（→ `data/deep-reading.sqlite3`）→ `export_subtitles.py`（→ `data/SRT/`、`data/字幕检查.csv`、`data/弦间-Qwen3字幕*.zip`）。本地 Whisper 逐段转写用 `transcribe.py`（写 `data/sub/`，需要 `engine/` 与 `videos/`）。
- 注意：`restore-data.sh` 和 `build_universe.py`、`deep_read.py`、`export_subtitles.py` 会重建/覆盖 `data/` 下的派生文件。**不要把整套数据脚本当作测试直接跑在用户现有数据上**；验证脚本请用临时副本，或通过 `VIOLIN_STATE` 等环境变量隔离。

## 双架构（Intel Mac 与 M 芯片 MacBook）

- 目前只在 Intel Mac（x86_64）上完成整机验证；Apple Silicon（arm64）相关脚本已适配，但**尚未实机验证**。
- 恢复脚本统一把 `/opt/homebrew/bin`（Apple Silicon Homebrew）与 `/usr/local/bin`（Intel）加入 PATH；`launch.sh` 原本就包含两者。
- `macos/build.sh`、`engine/setup-engine.sh` 均在本机原生编译；Whisper 模型、字幕数据跨架构通用。
- Page-OMR 要求 Python 3.11（`brew install python@3.11`）；`omr/constraints.txt` 固定的 torch 2.2.2 / torchvision 0.17.2 / numpy 1.26.4 在 PyPI 上都有 macOS arm64 cp311 wheel。
- Homebrew Python 受 PEP 668（externally-managed）限制，向项目目录装包用临时 venv 的 pip 加 `--target`，参见 `engine/setup-engine.sh`。

## 测试

- Python：`python3 -m unittest test_course_brain test_studio`；`python3 -m unittest test_score_api`；其余 `test_*.py` 可单独运行（部分依赖 `data/library.json` 等派生数据）。
- Node：`node --test test_monitor.mjs` 等单个 `test_*.mjs`；`node --test test_score_editor.mjs test_score_planning.mjs test_score_playback.mjs`。
- 契约检查：`python3 docs/score-v3/check_contract.py`（依赖 jsonschema 4.x）。
- 更多说明：`README.md`（使用与恢复）、`CONTEXT.md`（领域术语）、`docs/`、`knowledge/reading/README.md`。

## 协作偏好

- 用简体中文回复；注释与文档沿用项目既有风格。
- 不要为「干净」而删除用户数据或被忽略的文件；提交、推送、删除、覆盖类操作先确认。
- 报告结果要如实：未实测的内容（如 Apple Silicon 整机运行）明确标注。
