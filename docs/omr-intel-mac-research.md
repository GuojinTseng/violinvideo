# 弦间 — Intel Mac 本地 OMR 可行性调研

日期：2026-12-23。目标：小提琴印刷五线谱图片/PDF → 可校正的音符、节奏及 MusicXML/JSON，供后续跟谱音准练习。以下是依赖和硬件兼容性判断，而非本机模型识别实测。

## 实际环境

通过 uname、sw_vers、system_profiler、df、Python 实测得到：x86_64 macOS 26.7.3；2.3 GHz、8 核、16 GB RAM；Intel UHD 630、AMD Radeon Pro 5500M 4 GB；可用磁盘约 42 GiB（96% 已使用）；Python 3.11.7、Java 20.0.2、Node 26.0.0、uv 已安装。PyTorch 2.2.2、torchvision 0.17.2、NumPy 1.26.4、Pillow 10.4、OpenCV 4.10.0.84 已存在；PyTorch CPU 矩阵运算成功，当前会话 MPS、CUDA 均不可用。sysctl 受限故精确 CPU 型号未确认。直接 curl PyPI DNS 失败，未下载模型或安装任何包。

## 方案表

| 项目 | Intel 适配判断 | 模型与输出 | 重要限制 |
|---|---|---|---|
| Score Reader 0.2.5 | 首选；Python 3.11 + Java 17+；精确依赖有对应 wheels | v4 U-Net 约 1.95M 参数/3.9MB TFLite；全页/照片/PDF，MusicXML、MIDI、带坐标 JSON | Alpha；开发者评测并非本机及小提琴专门评测；TensorFlow 包本身 236.5MB，完整安装明显大于权重 |
| NOTELIA OMR Line | ONNX Runtime 1.23.2 + Pillow + NumPy，适合 CPU | 4.9M、20MB、ONNX opset 17；音符 token | 需预先裁单行谱；双音只保留最高音；CC BY-NC 4.0 |
| Oemer 0.1.8 | macOS setup.py 使用 onnxruntime，尝试锁 1.23.2 | 图像分割+规则，MusicXML | 较旧，scikit-learn 等依赖和 checkpoint 仍需实测；作者报告 GPU 3–5 分钟，不可用于推断本机 CPU 耗时 |
| homr 1.0.0 | 当前 CPU extra 要求 ORT>=1.24.1，而该版 PyPI 无 x86_64 macOS wheel；不直接装 | 分割+Transformer，MusicXML；模型版本随程序变化 | 0.5/0.6历史版 Python 3.11 可匹配，但精确历史依赖未核实；需要 dry-run 或独立 Linux 容器 |
| pdf2music webapp | 浏览器 WebAssembly CPU；可回避原生 ORT wheel | homr ONNX 模型约125MB，MusicXML/MIDI | 项目报告浏览器比 CLI 慢；须配置模型本地代理/缓存；AGPL-3.0 |
| Page-OMR | 研究原型；现有 torch 满足声明的 >=2.0，但默认示例 half()，需验证 CPU float32 路线、锁兼容 transformers | 184M 参数，checkpoint 737MB；Kern/ABC | 需要额外转换；无法保证旧 torch 代码完整兼容，较重 |
| LEGATO | 不建议本地部署 | Llama 3.2 11B Vision 衍生，ABC | 大模型显存/RAM/运行时约束；需接受基础模型授权；在线演示可供测试 |

## 证据

- Score Reader 项目、0.2.5 精确依赖：<https://github.com/Luckolite/Score-Reader/blob/main/pyproject.toml> 。numpy>=1.23.5,<2，Pillow>=10,<13，TensorFlow==2.15.1，RapidOCR==3.9.2，ORT==1.23.2，ai-edge-litert 仅 Windows AMD64；PDF extra pypdfium2>=4.30,<5。Wheel 13.9 MB：<https://pypi.org/project/score-reader/0.2.5/>。包含模型、Java decoder；模型卡 <https://github.com/Luckolite/Score-Reader/blob/main/models/MODEL_CARD.md> 。代码和权重 Apache-2.0。
- TF 2.15.1 cp311 macosx_10_15_x86_64 wheel 236.5MB：<https://pypi.org/project/tensorflow/2.15.1/#files>；ORT 1.23.2 cp311 macosx_13_0_x86_64 wheel 19.2MB：<https://pypi.org/project/onnxruntime/1.23.2/#files>。ORT 1.24.1 无对应 Intel Mac wheel：<https://pypi.org/project/onnxruntime/1.24.1/#files>。
- Score Reader v0.2.3 作者报告 30 页 Windows CPU 全页中位耗时 85 秒、exact-note F1 87.27%；v0.2.4 decoder replay F1 89.31%，不代表新整页推理或小提琴独立准确率：<https://pypi.org/project/score-reader/0.2.5/>。
- NOTELIA 模型卡、输入输出、限制及作者评测：<https://huggingface.co/HMSOFT/notelia-omr-line>。17 首小提琴 Mutopia 数据报告 v2 pitch 77.3、precision 89.4、rhythm 74.6、note-to-note timing 91.0；重复段/MIDI标注差异影响比较，不可认为简单乐谱也只有77.3%。
- Oemer macOS ONNX 依赖：<https://github.com/BreezeWhite/oemer/blob/main/setup.py>；推理与下载说明、对 homr 的推荐：<https://github.com/BreezeWhite/oemer>。
- homr 当前依赖 <https://github.com/liebharc/homr/blob/main/pyproject.toml>；GPU provider <https://github.com/liebharc/homr/blob/main/homr/onnx_providers.py>；版本发布和许可 <https://pypi.org/project/homr/>；旧版 <https://pypi.org/project/homr/0.5.0/>、<https://pypi.org/project/homr/0.6.0/>。当前1.0.0模型权重许可 CC BY-SA 4.0，推理代码 AGPL-3.0 带额外许可；旧版本须按对应许可证核查。
- PDF2Music Web WASM 版约125MB，作者提示较慢：<https://github.com/pllopis/pdf2music>。
- Page-OMR README 和依赖 <https://github.com/tobiashornbogen/page-omr>、<https://github.com/tobiashornbogen/page-omr/blob/main/pyproject.toml>；权重 <https://huggingface.co/tobiashornbogen/page-omr-a1-kern/tree/main>。作者报告 SMB 零样本 MCR 6.38%，是修正代价指标而非音符错误率。PyTorch 官方 Intel Mac 2.2.x 为最后正式支持版本：<https://pytorch.org/blog/pytorch2-2/>；Transformers 4.56 文档测试 torch 2.2+：<https://huggingface.co/docs/transformers/v4.56.0/installation>，不保证 Page-OMR 兼容。
- LEGATO 模型卡和基础模型要求：<https://huggingface.co/guang-yang/legato>。

## 推荐实测流程（未执行）

先在项目外/独立目录建立 Python3.11 venv，不更新系统 Python。运行 pip install --dry-run --only-binary=:all: 'score-reader[pdf]==0.2.5' 验证全部依赖；成功后安装并用单页清晰乐谱生成 JSON/MusicXML，先校对调号、升降号和四分/八分时值。再以 NOTELIA 做单行谱对照。避免一开始装音频合成额外组件、训练依赖或整套深度学习开发环境。对相同 10–20 页素材按干净/手机图/密集双音分组，人工标注或使用已知 MusicXML 真值，统计音符 pitch+onset+duration F1、漏识/多识、临时升降号错误和每页耗时，记录内存及人工修正时间。先校对识别数据，再交给音准台，不能以预测乐谱代替真实目标音。
