@echo off
chcp 65001 >nul
cd /d "%~dp0"
if "%~1"=="" (
    python server.py
) else (
    python server.py "%~1"
)
pause
