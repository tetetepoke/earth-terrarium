@echo off
chcp 65001 >nul
schtasks /Create /TN "EARTH TERRARIUM PC" /TR "\"%~dp0start-earth-pc.bat\" --background" /SC ONLOGON /RL LIMITED /F
if errorlevel 1 ( echo 登録できませんでした。 ) else ( echo パソコンにログインしたとき、計算エンジンが自動で起動し、計算の続きを始めるように登録しました。やめるときは unregister-autostart.bat をダブルクリックしてください。 )
pause
