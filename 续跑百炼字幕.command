#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin"
echo "将使用百炼 Qwen3-ASR-Flash 处理未完成的课程，上传音频并按账户标准计费。"
echo "已有结果会跳过。遇到账户欠费时停止新提交。"
mkdir -p data/bailian
rm -f data/bailian/pause
set -o pipefail
result=0
caffeinate -i nice -n 5 python3 -u generate_library.py 2>&1 | tee -a data/bailian/batch.log || result=$?
python3 export_subtitles.py
echo "字幕包和检查清单已保存至 $PWD/data"
exit "$result"
