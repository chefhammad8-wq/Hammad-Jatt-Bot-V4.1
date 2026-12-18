@echo off
title HAMMAD JATT BOT - V4.1 Pro Max
setlocal
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

if exist "%ROOT%\runtime\electron\electron.exe" (
  start "" "%ROOT%\runtime\electron\electron.exe" "%ROOT%"
  exit /b 0
)

set "NODE_EXE="
if exist "%ROOT%\runtime\node.exe" set "NODE_EXE=%ROOT%\runtime\node.exe"
if not defined NODE_EXE if exist "%ROOT%\node.exe" set "NODE_EXE=%ROOT%\node.exe"
if not defined NODE_EXE (
  for %%I in (node.exe) do if not "%%~$PATH:I"=="" set "NODE_EXE=%%~$PATH:I"
)
if not defined NODE_EXE (
  echo Node.js runtime was not found. Keep the runtime\node.exe folder next to this file.
  pause
  exit /b 1
)
"%NODE_EXE%" "%ROOT%\backend\server.js"
if errorlevel 1 pause
endlocal
