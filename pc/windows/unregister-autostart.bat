@echo off
chcp 65001 >nul
schtasks /Delete /TN "EARTH TERRARIUM PC" /F
echo 自動で始める設定をやめました。
pause
