@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未找到 node。请先安装 Node.js 并勾选「Add to PATH」
  echo 下载: https://nodejs.org
  pause
  exit /b 1
)

echo.
echo 地震预览服务启动中...
echo 浏览器请打开: http://127.0.0.1:3000
echo 按 Ctrl+C 可停止服务
echo.

node server.js
if errorlevel 1 (
  echo.
  echo [错误] 启动失败，请检查上方报错信息。
  pause
)
