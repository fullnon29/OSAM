@echo off
rem osamcare.com + guide app (APK) one-click release. Double-click to run.
chcp 65001 >nul
cd /d "%~dp0"
node scripts\release-guide.mjs
echo.
pause
