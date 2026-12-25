#!/bin/zsh
cd "${0:A:h}" || exit 1
launchctl remove local.violin.xianjian.server 2>/dev/null || true
if [[ -f data/server.pid ]]; then
  pid=$(cat data/server.pid)
  if [[ "$pid" == <-> && "$(ps -p "$pid" -o command=)" == *" $PWD/server.py" ]]; then
    kill "$pid" || exit 1
  fi
  rm -f data/server.pid
fi
echo '弦间服务已停止。双击「启动弦间.command」可重新启动。'
