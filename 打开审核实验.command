#!/bin/zsh
cd -- "${0:A:h}" || exit 1
port="${THESISLAB_EXPERIMENT_PORT:-43174}"
url="http://127.0.0.1:$port/"
ready() {
  /usr/bin/curl -qfsS --noproxy '*' --max-time 1 "${url}_thesislab/health" 2>/dev/null | /usr/bin/grep -Fxq '{"runtime":"local-import-v1"}'
}
if ready; then
  open "$url"
  exit $?
fi
./mac/run-service.sh &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null; wait "$server_pid" 2>/dev/null' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for n in {1..40}; do
  kill -0 "$server_pid" 2>/dev/null || exit 1
  if ready; then
    print -r -- "审核实验已启动：$url （Control-C 停止）"
    open "$url"
    wait "$server_pid"
    exit $?
  fi
  sleep 0.2
done
print -u2 "未能启动审核实验，请检查本机端口 $port。"
exit 1
