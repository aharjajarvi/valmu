@echo off
rem T-003 spike launcher. Double-click to start; close the window to stop.
setlocal
set "HERE=%~dp0"
"%HERE%runtime\node.exe" "%HERE%app\server.js"
set "RC=%errorlevel%"
if not "%RC%"=="0" (
  echo.
  echo The server stopped with an error. See the messages above.
  if not defined VALMU_NO_BROWSER pause
)
exit /b %RC%
