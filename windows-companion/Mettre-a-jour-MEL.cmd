@echo off
setlocal
cd /d "%~dp0"
if not exist "Update-MEL-Computer-Companion.ps1" (
  echo ERREUR : le script de mise a jour manque dans ce dossier.
  pause
  exit /b 1
)
if not exist "MEL-Companion.exe" (
  echo ERREUR : le Companion natif manque dans ce dossier.
  pause
  exit /b 1
)
set "WT_EXE=%LOCALAPPDATA%\Microsoft\WindowsApps\wt.exe"
if not exist "%WT_EXE%" (
  for %%I in (wt.exe) do set "WT_EXE=%%~$PATH:I"
)
if not defined WT_EXE (
  echo ERREUR : Windows Terminal est requis pour isoler la confirmation de mise a jour.
  pause
  exit /b 2
)
echo MEL Companion - mise a jour native de ce PC
echo L'identite et la configuration existantes seront conservees.
echo Une confirmation explicite sera demandee dans une nouvelle fenetre PowerShell dediee.
"%WT_EXE%" -w new powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Update-MEL-Computer-Companion.ps1"
set "exitCode=%errorlevel%"
if not "%exitCode%"=="0" echo Impossible d'ouvrir la fenetre de mise a jour. Code : %exitCode%.
exit /b %exitCode%
