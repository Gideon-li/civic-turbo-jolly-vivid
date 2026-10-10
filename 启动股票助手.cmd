@echo off
setlocal
cd /d "%~dp0"
node scripts\local-server.mjs start --open
if errorlevel 1 pause
