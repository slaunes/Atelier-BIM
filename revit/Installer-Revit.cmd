@echo off
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Installer-Revit.ps1" %*
set INSTALLED_BIM_EXIT=%ERRORLEVEL%
pause
exit /b %INSTALLED_BIM_EXIT%
