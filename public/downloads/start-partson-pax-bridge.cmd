@echo off
rem PartsON: bridge between the "Zmina" admin panel and the PrivatBank PAX terminal.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0partson-pax-bridge.ps1"
pause
