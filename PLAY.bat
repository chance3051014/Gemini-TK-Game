@echo off
cd /d "%~dp0"
echo Starting PSION server...
timeout /t 1 /nobreak >nul
start "" http://localhost:3000
node serve.js
echo.
echo Server stopped. You can close this window.
pause
