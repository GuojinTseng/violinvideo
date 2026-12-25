# Page-OMR 真实小提琴谱测试

日期：2026-12-23。测试电脑：Intel Mac，CPU FP32；模型：`tobiashornbogen/page-omr-a1-kern`，在本地运行现有识别 worker。模型不知道参考答案。

## 测试材料

- J. S. Bach：BWV 1006，第三号无伴奏小提琴组曲，Menuet I。
- 来源：[Mutopia 1472](https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1472)。PDF 来自 [ibiblio 镜像](https://www.ibiblio.org/mutopia/ftp/BachJS/BWV1006/bwv-1006_4/bwv-1006_4-let.pdf)，原始 LilyPond 文件来自 [Mutopia](https://www.mutopiaproject.org/ftp/BachJS/BWV1006/bwv-1006_4/bwv-1006_4.ly)。
- 排印者 Hajo Dezelski（2008），Bach-Gesellschaft Edition 1879 Band 27.1；CC BY-SA 3.0。PDF、LY 及其裁切预览按相同许可保留。<https://creativecommons.org/licenses/by-sa/3.0/>
- 34 小节、3/4 拍、E 大调，单谱表三声部，含双音、三音、临时升降号、休止符及装饰音。

## 全页结果

由独立 LY 原稿生成参考音符事件（214 个，反复段仅计书写一次，装饰音作为零长度事件）。模型给出 215 个。按小节、起音位置、实际 MIDI 音高、时值进行多重集合匹配；不要求谱表内不同声部的编号相同。重复音事件不重复给分。下面不是官方 MCR，也不是所有符号的准确率。

| 匹配要求 | 正确匹配 | 召回率 | 精确率 | F1 |
|---|---:|---:|---:|---:|
| 同小节、同 MIDI 音高（不要求顺序及节拍位置） | 214 | 100.00% | 99.53% | 99.77% |
| 同小节、同 MIDI 音高、同起音 | 211 | 98.60% | 98.14% | 98.37% |
| 同小节、同 MIDI 音高、同起音、同时值 | 210 | 98.13% | 97.67% | 97.90% |

谱号、调号和拍号一致，全部 34 小节识别，无截断提示；推理 71.13 秒，另加载模型 11.5 秒。33/34 小节所有音符事件完全匹配。

误差集中于第 18 小节：高声部 C#5 的附点四分音符被识别成普通四分音符，之后 E5、D#5、F#5 提前半拍（0.5 个四分音符）；G#4 多生成一个重复附点四分音符。没有发现其他小节的 MIDI 音高/起音/时值差异。模型可以提供高质量初稿，但不能直接信任节奏与多声部结构。没有对弓法、表情、休止符、反复结构进行全量逐项评估；不能称整份乐谱 100% 准确。

## 复现

```bash
omr/.venv/bin/python omr/recognize_score.py omr/benchmark/bach-bwv1006-menuet1.pdf > omr/benchmark/bach-bwv1006-menuet1.result.json
python3 omr/benchmark/evaluate_bach_menuet.py
```

`evaluate_bach_menuet.py` 是仅针对该 LY 源文件的独立解析器：相对音符、升降号、继承时值、跳过休止/占位、装饰音、和弦；校验三声部各 34 小节且每小节时值合计三个四分音符。不能用它直接评估任意 LilyPond 乐谱。

## 局部二次识别实验

将原 PDF 第三行谱（第 14–19 小节）从高分辨率渲染中裁出，独立识别；按原始小节编号对齐。参考 45 个音符，整页输出在这 6 小节为 46 个，裁切输出 44 个。

| 区域 | 全页识别严格 F1 | 裁切单行识别严格 F1 |
|---|---:|---:|
| 第 14–19 小节 | 90.11%（41/45 正确匹配） | 89.89%（40/45 正确匹配） |
| 第 18 小节 | 30.77%（2/6） | 83.33%（5/6） |

裁切使第 18 小节的附点、节拍位置与重复音问题得到修正，但把 G#4 识别成 G4；还在其他小节引入新错误。因此不能简单用裁切结果替换全页结果，适合作为交叉校验候选。单行推理 19.11 秒。文件 `bach-bwv1006-menuet1-system3.png`、`*-system3.result.json`、`*-system3.evaluation.json` 保留输入和输出。

结论：真实复杂乐谱的第一次验证结果很好，但证据仅为一份正式排印谱；还需不同作曲家、字体、扫描/拍摄条件及多页真实小提琴谱做独立测试。
