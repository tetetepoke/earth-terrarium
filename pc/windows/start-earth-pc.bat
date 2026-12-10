@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js が見つかりません。自動でインストールします（数分かかります）...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  if errorlevel 1 (
    echo 自動でインストールできませんでした。開いたページから「LTS」をインストールして、もう一度このファイルをダブルクリックしてください。
    start https://nodejs.org/ja
    pause
    exit /b 1
  )
  set "PATH=%PATH%;%ProgramFiles%\nodejs"
)
rem 計算エンジンを小さくしたウィンドウで動かし、操作画面（ブラウザ）を開く。すでに動いていれば操作画面だけを開く
start "EARTH TERRARIUM PC 計算エンジン（閉じると計算が止まります）" /min powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0run-earth-pc.ps1" %*
