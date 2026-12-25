# Page-OMR 本地识别试部署

目标：准确率优先，使用官方 MIT 权重 `tobiashornbogen/page-omr-a1-kern`，在 macOS（Intel 与 Apple Silicon）上运行 CPU FP32 推理。第一阶段已接入弦间的「乐谱识别」浮窗：导入单张图片或 PDF 指定页，显示原谱和识别音符，人工编辑并导出核对后的 JSON。识别完全在本机进行。

## 安装

在项目根目录的终端运行：

```sh
bash omr/setup-page-omr.sh --sample
```

脚本使用 `omr/.venv`（要求 Python 3.11，Apple Silicon 可用 `brew install python@3.11` 安装），可读取已有系统 Python 的 Torch 2.2.2 / torchvision 0.17.2，但其他包安装到项目独立环境，不修改系统 Python。`constraints.txt` 固定的 Torch 2.2.2、torchvision 0.17.2、NumPy 1.26.4 均提供 macOS arm64 cp311 wheel，Apple Silicon 可按同样步骤安装；整机运行验证目前只在 Intel Mac 上完成。只检查 Page-OMR 相关依赖，避免被系统中无关旧包阻断。源码和权重缓存位于 `omr` 内，不下载训练数据。安装阶段需要访问 GitHub、PyPI、Hugging Face；已安装的源码、依赖和权重会重复使用。`--sample` 下载缺失权重后，识别上游附带的示例图片，按官方 MCR 指标与附带的标准 kern 文件比较；输出位于 `omr/results/`（识别结果和 JSON 评估报告）。不加 `--sample` 仅检查模型加载。

## 首次识别

命令行工具支持一张清晰的单页五线谱图片；软件界面额外支持 PDF 指定页：

```sh
omr/.venv/bin/python omr/run_page_omr.py /path/to/page.png --output /path/to/result.krn
```

输出是未校正的 Humdrum kern 候选。软件中的音符编辑只修改导出的校对 JSON，Kern 下载保留模型结果，尚未实现 MusicXML 导出、自动跟谱、调号编辑及休止符编辑。若生成达到长度上限，结果可能截断，需额外复核。

## 当前验证状态

- 本机 Python 3.11.7、PyTorch 2.2.2、torchvision 0.17.2，独立 venv 中 CPU FP32 矩阵运算已验证。
- 用户从本机终端已成功下载源码、安装相关依赖和 Page-OMR（737 MB）、DINOv2（346 MB）权重。2026-12-23 官方示例复现：模型加载 9.8s、识别 5.7s，3 小节、双谱表，27 个音符事件全匹配，MCR=0、F1=1。报告：`results/sample-20261223-152021.krn.metrics.json`。单个样本并不代表所有小提琴乐谱准确率。
- 新的识别 worker 对原示例 PNG 实际识别 7.36s，MCR=0；同一示例封装成 PDF，通过 `score_api.recognize` 识别 8.03s，MCR=0。4 个 API 单元测试通过。当前执行环境禁止绑定本地 HTTP 端口，尚不能验证浏览器端到端交互；需要重启弦间后在本机验证。

上游：<https://github.com/tobiashornbogen/page-omr>；模型：<https://huggingface.co/tobiashornbogen/page-omr-a1-kern>。
