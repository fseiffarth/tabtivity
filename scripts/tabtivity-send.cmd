@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0lib\tabtivity-send.ps1" %*
exit /b %errorlevel%
