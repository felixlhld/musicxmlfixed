#!/bin/bash
# 手动启动脚本（宝塔面板请用「Node 项目」，不需要这个）
set -e
cd "$(dirname "$0")"
export PORT="${PORT:-5171}"
export HOST="${HOST:-0.0.0.0}"
echo "启动 musicxml-fix-web，端口 $PORT"
exec node server.js
