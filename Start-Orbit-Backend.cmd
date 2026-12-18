@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
if not exist "tmp" mkdir "tmp"
if not exist "logs" mkdir "logs"
set "TMP=%CD%\tmp"
set "TEMP=%TMP%"
set "WRANGLER_LOG_PATH=%CD%\logs"
set "WRANGLER_SEND_METRICS=false"
node --version >nul 2>&1
if errorlevel 1 (
  echo 找不到可用的 Node.js，请安装 Node.js 24 并重新打开此脚本。
  pause
  exit /b 1
)
node scripts/local.mjs --no-watch
if errorlevel 1 (
  pause
  exit /b 1
)
timeout /t 4 /nobreak >nul 2>&1
exit /b 0
