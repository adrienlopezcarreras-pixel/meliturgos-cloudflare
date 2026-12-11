@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -STA -File "%~dp0MEL-Packaged-Local-Launch.ps1" -ChooseApp
set "MEL_EXIT=%ERRORLEVEL%"
if not "%MEL_EXIT%"=="0" pause
exit /b %MEL_EXIT%
