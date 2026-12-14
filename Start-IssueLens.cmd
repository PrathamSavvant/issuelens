@echo off
setlocal
cd /d "%~dp0"
title IssueLens
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" 2>nul
if errorlevel 1 (
  echo Please install Node.js 24 or later from https://nodejs.org/ and reopen this file.
  goto failed
)
if not exist "node_modules\.bin\vite.cmd" (
  echo Installing dependencies from the lockfile...
  call npm.cmd ci
  if errorlevel 1 goto failed
)
call npm.cmd run build
if errorlevel 1 goto failed
node server/demo.ts %1
if errorlevel 1 goto failed
exit /b 0

:failed
echo IssueLens could not start. Check the message above.
pause
exit /b 1
