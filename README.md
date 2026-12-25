# 弦间 · 小提琴练习室

在本项目目录双击 **启动弦间.command** 或 **弦间.app**。默认在 macOS 原生窗口内打开内嵌播放器，也可以在服务启动后通过浏览器访问 [本地练习室](http://127.0.0.1:18310/)。应用需与同级文件一起留在项目目录中。原生窗口由 macos/main.swift 构建，双击应用时会启动本机服务。建议一次只开一个窗口，避免两个窗口修改同一份学习记录。

## 本地乐谱识别

[乐谱校对 V3 分阶段实施计划](docs/score-v3/implementation-plan.md) · 模型兼容与保护、算法与工程架构、验收及回退。

点击右上角「乐谱识别」，选择图片或 PDF 指定页。Page-OMR 在本地 CPU 全精度推理，并列呈现原谱及音符列表；核对后可导出结构化 JSON，另可下载模型原始 Kern。识别结果需要人工校对，尚未接入自动跟谱或音准评分。安装和示例验证见 `omr/README.md`。如果旧服务仍在运行，先退出弦间、双击停止本地服务.command，再重新打开弦间.app。

## 课程大脑 · 第一阶段

打开「知识宇宙」进入当前课。输入三位课号（例如 019）、技能或曲名，在左侧选择课程。顶部列出目标、建议先学与任务。关系图中的课程连线表示所属主题，技能连线表示建议先修，曲目连线表示相关技术。

- 第 019 课选「错误演示」，看 04:30 前后手腕和弓杆的关系。选「纠错」查可能原因和练习方法。
- 第 223 课选「自测」，先想一想二指揉弦受阻怎么办，展开答案，再点「核对本段字幕」。对照第 042 课，留意是否在揉弦。
- 第 258 课比较 06:38 和 11:21 两次不同的揉弦选择。「回到原课」从卡片起点进入播放器。

**整理范围**　逐课目标、问题和参考答案来自本次整理及已有课程资料，训练任务和先修关系含编辑建议。字幕定位通过定位词和上下文匹配，可能只是相关片段。指定片段由编辑指定时间。标记「字幕初筛」的类型由规则判断，尤其是错误演示可能只有语言描述。「抽帧观察」只核对标题所标时刻的静帧和相邻字幕。无字幕超过或等于五秒的区间列为待核实。整课示范按标题归类，可能含片头、讲话、结束语。所有时间均为原视频秒数。部分转写仍有同音字等错误。

**数据与备份**　`data/course-brain.sqlite3` 是本地分析快照，`data/universe.json` 是播放器读取的同次构建结果。编辑节点或卡片的改动保存在 `data/universe-edits.json`，优先于生成节点显示，不自动写回 SQLite。请另行备份该文件、`knowledge/` 和学习记录。界面里的「备份」导出节点和卡片，不含逐句数据库。

在项目目录执行 `python3 build_universe.py` 可离线重建两个生成文件。构建读取 study.json 的字幕校对，不修改视频、转写原件或用户编辑。若校对改变了定位词，更新 `knowledge/lessons.txt` 对应行再重建。重新加载页面后查看。执行 `python3 -m unittest test_course_brain test_studio` 校验。

| SQLite 表 | 用途 |
| --- | --- |
| lesson | 课号、文件名、目标、任务、自测、参考片段及定位方式 |
| cue | 零起始序号、原始字幕和构建时校对文本 |
| segment | 连续时间轴，逐句类型与无字幕间隔 |
| node、relation | 节点及有方向的先修、主题和技术关联，引用课例供回查 |
| card、review | 全部卡片与自测视图，同一内容可同时挂在课程、技能和曲目下 |
| correction、observation | 问题、可能原因、纠正方法及抽帧观察记录 |

可在终端按课号查询，例如 `sqlite3 -header data/course-brain.sqlite3 'SELECT lesson,start,end,problem,possible_cause,action FROM correction WHERE lesson=223;'`。

## 第一遍练习

1. 在课程目录选择视频。播放时会定期保存位置，暂停或切换时也会保存。播放到结尾自动学完，也可手动标记。学习记录统计实际播放时间。
2. 点「同步字幕」中的一句回听。点铅笔可以改错字。课程库里的「搜全库字幕」可以从已转写的课里直接定位到某一句。
3. 选 0.75× 可降速保调，适合观察弓法。
4. 按 N 写下要点。笔记保存时间和速度，到「我的笔记」点时间即可回到对应位置。右上角键盘图标列出其他快捷键。
5. 点视频进度条右端的放大镜可放大 2 倍，移动鼠标查看琴弓或手指，再点一次恢复原大。Mac 菜单栏的「练习工具」中可打开记笔记、节拍器、定音、音准台和声音趋势，快捷键依次为 ⌘⌥1 到 ⌘⌥5。重复启动可打开多个独立浮窗。浏览器版使用页面右上方的练习工具菜单。课程卡片右下角可收藏或标为学完。「定音」提供四根空弦的参考音，按第 5 课默认以 A4 = 442 Hz 为基准，按纯五度定弦，可切换至 440 Hz。「节拍器」可以选 2、3、4、6 拍，第一拍为重音。

### 声音趋势（⌘⌥5）

在「练习工具 → 声音趋势」开启麦克风，选择「同时显示」「音量」或「音准」，可查看最近 10、20 或 30 秒的滚动曲线。音量为麦克风输入的 RMS 相对电平（dBFS），0 dBFS 是数字满刻度，低于 −70 dBFS 的值在图中贴底显示；请保持距离、输入增益及环境一致，不能当作校准后的声压级。音准为相对当前选定参照的音分偏差，绿区为 ±16 音分，纵轴 ±50 音分，超出图表范围的值贴边显示；无法识别稳定单音时断线，不把无声当作准确。可锁定目标音以观察持续音的稳定性。停止监听保留曲线，清空后可重新练习。与音准台共享麦克风输入，最后一个监听工具关闭时停止采集。

### 外接耳机麦克风与录音

1. 在 macOS 蓝牙中连接 AirPods（或连接带麦克风的耳机），在系统设置 → 声音 → 输入确认耳机麦克风可用。
2. 打开「声音趋势」「音准台」或「跟谱练习」，在「录音输入」选择耳机；若浏览器暂未显示名称，先开启麦克风并授权，然后停止监听、刷新设备列表。也可选择系统默认麦克风，使用 macOS 的输入设置。
3. 三个工具共享输入。切换前先停止所有监听，显式选择的设备不可用时不会静默改用另一支麦克风。
4. 在「声音趋势」开启麦克风后，点击「开始录音」，可同时分析单音音准与相对电平。点击「结束录音」后可回听、导出（格式由浏览器支持情况决定）或丢弃。停止监听也结束该次录音。单次录音最长 30 分钟；音频仅保存在当前窗口内存，关闭或刷新前务必导出，不会自动上传或归档。
5. 软件请求关闭回声消除、自动增益及降噪，但蓝牙耳机与系统可能仍会处理声音；AirPods 适合便捷练习记录，不是经校准的声压或录音设备。回听时建议停止监听，以免回放声音进入分析。

### 跟练音准台

练习工具中打开「音准台」并开启麦克风。拖动浮窗标题栏可以移动它，表盘指针往左表示偏低，往右表示偏高，中央绿区为 ±16 音分。跟视频拉奏时建议用耳机。音准台监听稳定单音，在本机比较实测频率和目标频率，显示偏差方向和音分。

- 默认使用「全音域 · 半音纯律」，自动匹配最近的半音和八度，覆盖小提琴常用音域。这一模式采用以 A4 = 442 Hz 为锚点的一套固定纯律比例。
- 空弦模式从 A4 = 442 Hz 以纯五度计算 G3、D4、A4、E5。
- 大调与自然小调模式先选主音，再按纯律音阶比例计算目标。调内有 A 音时对齐 A4 = 442 Hz；没有 A 音时，通过纯五度从 A 推算主音。转调时要手动换调。
- 自动模式显示离实测音最近的参照；要判断练习指定的音，先锁定目标音。当前不读取乐谱，也不把双音或视频伴奏当作单音分析。

## AI 问答

练习室右侧的「AI 问答」可问当前课或全部课程。回答使用本机字幕、逐句精读、跨课对照及课程目标和任务作为依据，并列出可跳回原视频的时间点。「包含我的笔记」需单独勾选。提问和选中的文字依据会发送给阿里云百炼；原始视频和音频不会发送。当前版本不分析画面动作、演奏音色或实时麦克风，因此不能凭字幕判断指法、弓法是否真正做对。

问答使用 `qwen-plus`，可通过 `VIOLIN_QA_MODEL` 更换。可在问答面板填入百炼 API Key，密钥只保留在当前窗口内存中；也可通过 `DASHSCOPE_API_KEY` 环境变量或字幕工具已使用的 macOS 钥匙串条目配置。未配置密钥或模型暂时不可用时，界面仍会显示本地检索到的材料。服务本身仍只依赖 Python 标准库。

## 离线字幕

- 310 节课全部在本机读取，299 节共 40,828 条原始字幕，另有 11 节演奏示范未检测到讲话。播放器无需联网、API Key 或转写引擎。
- 按 C 开关字幕。在「同步字幕」中跟读、校对或导出本课 SRT。校对保存在学习记录中，全库搜索和单课导出会使用校对后的文字。
- 播放器里的字幕、放大属于窗口内的显示效果，系统画中画通常只显示原始视频。
- `data/弦间-Qwen3字幕.zip` 是生成时的字幕快照。后续校对请以播放器和单课导出为准。

## 数据和服务

- `videos/` 的原始 MP4 和清单只读。目录固定为 001–310。索引和缩略图分别在 `data/library.json` 和 `data/thumbs/`。
- `data/study.json` 包含进度、笔记、收藏、字幕校对和偏好。`data/bailian/qwen3-asr-flash-filetrans/` 保存播放器使用的本地字幕。备份时请同时保存这两项。学习记录页还可以单独导出记录和 Markdown 笔记。
- 恢复时先关闭播放窗口，再双击「停止本地服务.command」，用备份替换对应数据并重新打开应用。
- 启动器在独立会话中运行本地 Python 服务，进程号保存在 `data/server.pid`，仅监听 127.0.0.1:18310。关闭窗口不停止服务。双击「停止本地服务.command」可退出。诊断日志在 `data/server.log`。
- 启动器从 /opt/homebrew/bin、/usr/local/bin 或系统路径查找 Python 3，建议使用 3.11 及以上。前端使用浏览器 HTML5 视频和 Web Audio。开发时可在项目根目录执行 `VIOLIN_PORT=18311 VIOLIN_STATE=data/test.json python3 server.py`，此时字幕目录仍与正式应用共享。

## 从源码恢复（新机器）

`videos/` 不随仓库分发，请自行放入。其余被 `.gitignore` 排除的内容都能下载、编译或用脚本重建。

环境：macOS（Intel 与 Apple Silicon 均可，脚本在本机编译原生架构）、Xcode 命令行工具（`swiftc`）、Python 3.11（Page-OMR 要求 3.11，可用 `brew install python@3.11`；其余脚本 3.11 及以上）、`ffmpeg`/`ffprobe`、`git`；首次恢复引擎和 Page-OMR 还需 `cmake` 与网络。脚本会自动把 Homebrew 的 `/opt/homebrew/bin`（Apple Silicon）与 `/usr/local/bin`（Intel）加入 PATH。在项目根目录执行：

```sh
./setup.sh            # 编译启动器、准备转写引擎、安装 Page-OMR；videos/ 已就位时重建派生数据
./setup.sh --skip-omr # 暂不安装 Page-OMR
```

各步骤也可单独运行：

| 被忽略的内容 | 恢复方式 |
| --- | --- |
| `弦间.app`、`弦间-旧启动器.app`、`macos/build/` | `zsh macos/build.sh` 用 `macos/main.swift` 与 `launcher.applescript` 重新编译并安装到根目录 |
| `engine/whisper-cli`、`engine/model.bin`、`engine/deps/` | `zsh engine/setup-engine.sh` 从 whisper.cpp v1.8.2 编译命令行、从 Hugging Face 下载并校验 `ggml-small-q5_1.bin`（SHA-256）、用 pip 安装 OpenCC 0.1.7 |
| `omr/upstream/`、`omr/.venv/`、`omr/.cache/`、`omr/results/` | `bash omr/setup-page-omr.sh --sample` 克隆上游、安装依赖、下载权重并跑示例，见 `omr/README.md` |
| `data/library.json`、`data/thumbs/` | `python3 catalog.py`（需要 `videos/*.mp4` 与 ffmpeg） |
| `data/course-brain.sqlite3`、`data/universe.json` | `python3 build_universe.py` |
| `data/deep-reading.sqlite3` | `python3 deep_read.py` |
| `data/SRT/`、`data/字幕检查.csv`、`data/弦间-Qwen3字幕*.zip` | `python3 export_subtitles.py` |
| `data/sub/`（本地 Whisper 逐段转写） | `python3 transcribe.py`（需要 `videos/` 与 `engine/`） |
| `data/study.json`、`data/universe-edits.json`、`data/course-scores/` | 个人学习记录，不入库也不可重建；首次启动自动创建 `study.json`，其余请从备份恢复 |
| `data/server.log`、`data/server.pid`、各类缓存 | 运行时自动生成 |

芯片适配：`macos/build.sh` 与 `engine/setup-engine.sh` 都在本机编译原生架构（Apple Silicon 生成 arm64，Intel 生成 x86_64），Whisper 模型与字幕数据与架构无关；Page-OMR 固定的依赖均有 arm64 wheel。目前整机恢复只在 Intel Mac 上验证过，Apple Silicon 尚未实测。

`data/bailian/qwen3-asr-flash-filetrans/` 是播放器使用的 310 课字幕（约 3 MB），重新生成需要付费的阿里云百炼 API，因此保留入库，拉取后无需联网即可显示字幕。依赖视频的派生数据在放入 `videos/` 后运行 `zsh restore-data.sh` 一次重建；该脚本不会覆盖个人学习记录。`data/video-health*.json` 与 `data/视频健康检查.md` 是一次性检查报告，不在运行或构建流程中使用。

## 开源组件

除 Lucide 外，以下组件仅用于前期制作和整理。播放器的本地服务只依赖 Python 标准库。

- [whisper.cpp v1.8.2](https://github.com/ggml-org/whisper.cpp/tree/v1.8.2) 本地编译的 CPU 版 whisper-cli，配合 [Whisper small 多语言量化模型](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-small-q5_1.bin)。
- [OpenCC Python](https://github.com/yichen0831/opencc-python) 0.1.7 进行简繁转换。
- [FFmpeg](https://ffmpeg.org/) 提取音频、读取视频元数据和生成缩略图。
- [Lucide](https://lucide.dev/) 0.468.0 提供界面图标。

## 逐句精读

进入「知识宇宙 → 逐句精读」，切换「按课阅读」「跨课对照」「知识实体」。点实体可追踪双向关系，在每组笔记下展开对应原始字幕。页首按实际覆盖计数。此处的课程观点、错误原因和练习条件来自逐段阅读，与旧版的字幕初筛分开保存。阅读进度、原文证据和重建方法见 [精读说明](knowledge/reading/README.md)。
