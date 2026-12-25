#!/bin/zsh
# 由仓库源码和 videos/ 重建 data/ 下被 .gitignore 排除的派生数据。
# 不会改动个人学习记录（study.json、universe-edits.json、course-scores/、score-book/）。
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if [[ ! -d videos ]] || ! ls videos | grep -q '\.mp4$'; then
  print -u2 "未找到 videos/*.mp4。视频不随仓库分发，请先按 README 放入 videos/ 后重试。"
  exit 1
fi
for tool in ffmpeg ffprobe; do
  if ! command -v "$tool" >/dev/null; then
    print -u2 "缺少 $tool（生成索引和缩略图需要，可用 brew install ffmpeg 安装）。"
    exit 1
  fi
done

mkdir -p data/thumbs data/SRT
print "1/4 生成课程索引与缩略图（catalog.py）"
python3 catalog.py
print "2/4 重建课程大脑快照（build_universe.py）"
python3 build_universe.py
print "3/4 重建逐句精读快照（deep_read.py）"
python3 deep_read.py
print "4/4 导出 SRT、检查表与字幕快照（export_subtitles.py）"
python3 export_subtitles.py
print "完成。data/study.json 是个人学习记录，首次启动自动创建，可从备份恢复。"
