@echo off
setlocal EnableExtensions
cd /d "%~dp0"

rem All JDK detection is performed in PowerShell to avoid fragile batch labels.
rem PowerShell is built into supported Windows versions.
if not exist "%~dp0tools\build-apk.ps1" (
    echo [ERROR] Missing tools\build-apk.ps1. Please unpack the complete ZIP.
    pause
    exit /b 1
)

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\build-apk.ps1"
set "RESULT=%ERRORLEVEL%"
if not "%RESULT%"=="0" (
    echo.
    echo [ERROR] APK build was not completed. Review the message above.
    pause
    exit /b %RESULT%
)

echo.
echo APK build completed.
pause
exit /b 0
