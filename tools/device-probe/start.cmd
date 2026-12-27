@echo off
rem Runs probe.ps1 with the PowerShell that ships with Windows. Installs nothing.
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0probe.ps1" %*
echo.
pause
