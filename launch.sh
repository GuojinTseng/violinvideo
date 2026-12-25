#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
url=http://127.0.0.1:18310
ready() { curl --max-time 3 -fsS "$url/init" -o /dev/null 2>/dev/null; }
if ! ready; then
  python3 - <<'PYTHON'
import subprocess, sys
from pathlib import Path
with open("data/server.log", "ab") as log:
    service = subprocess.Popen([sys.executable, str(Path("server.py").resolve())],
        stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    Path("data/server.pid").write_text(str(service.pid))
PYTHON
  for trial in {1..60}; do
    if ready; then break; fi
    sleep .2
  done
  ready || { echo "未能启动弦间，请查看 data/server.log"; exit 1; }
fi
if [[ "${1:-}" != "--no-open" ]]; then
  if [[ -d '/Applications/Google Chrome.app' ]]; then
    open -na 'Google Chrome' --args --app="$url/" --window-size=1440,940
  else
    open "$url/"
  fi
fi
