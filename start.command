#!/bin/bash
# 地震预览服务启动脚本（含自动重启 + 崩溃通知）
cd "$(dirname "$0")" || exit 1

# ─── 配置 ───────────────────────────────────────────────
PORT=3000
MAX_RESTARTS=5       # 最多自动重启次数（超过后弹通知并退出）
RESTART_DELAY=3      # 每次重启前等待秒数
# ────────────────────────────────────────────────────────

notify() {
  # macOS 系统通知
  osascript -e "display notification \"$2\" with title \"$1\" sound name \"Basso\"" 2>/dev/null || true
}

if ! command -v node &>/dev/null; then
  notify "地震预览" "未找到 node，请先安装 Node.js：https://nodejs.org"
  echo "[错误] 未找到 node，请先安装 Node.js：https://nodejs.org"
  read -r -p "按回车关闭…"
  exit 1
fi

echo ""
echo "==========================================="
echo "  地震预览服务  http://127.0.0.1:${PORT}"
echo "  按 Ctrl+C 停止服务"
echo "==========================================="
echo ""

# 启动成功后自动打开浏览器（延迟 1.5 秒等服务就绪）
(sleep 1.5 && open "http://127.0.0.1:${PORT}") &

restart_count=0

while true; do
  echo "[$(date '+%H:%M:%S')] 正在启动服务…"
  node server.js
  exit_code=$?

  # Ctrl+C（SIGINT）退出码为 130，正常退出为 0 ── 不重启
  if [ "$exit_code" -eq 0 ] || [ "$exit_code" -eq 130 ]; then
    echo ""
    echo "[$(date '+%H:%M:%S')] 服务已正常停止。"
    break
  fi

  restart_count=$((restart_count + 1))
  echo ""
  echo "[$(date '+%H:%M:%S')] 服务异常退出，exit_code=${exit_code}，第 ${restart_count}/${MAX_RESTARTS} 次重启…"

  if [ "$restart_count" -ge "$MAX_RESTARTS" ]; then
    notify "地震预览：服务崩溃" "已连续崩溃 ${MAX_RESTARTS} 次，请检查日志后手动重启。"
    echo "[错误] 已连续崩溃 ${MAX_RESTARTS} 次，停止自动重启。"
    break
  fi

  notify "地震预览：服务重启" "服务异常退出 (exit=${exit_code})，${RESTART_DELAY}s 后自动重启（第 ${restart_count} 次）"
  sleep "$RESTART_DELAY"
done

echo ""
read -r -p "按回车关闭窗口…"
