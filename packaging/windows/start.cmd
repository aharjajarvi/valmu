@echo off
rem Valmu launcher (T-018). Double-click to start Valmu and open it in the browser.
rem "start.cmd --help" lists the options. Close this window or use the tray icon's "Quit" to stop.
setlocal
set "HERE=%~dp0"
"%HERE%runtime\node.exe" "%HERE%app\launcher.mjs" %*
set "RC=%errorlevel%"
if not "%RC%"=="0" if not "%RC%"=="1" (
  echo.
  echo Valmu stopped with exit code %RC%. See the messages above, and the log files in the data directory.
  if not defined VALMU_NO_PAUSE pause
)
exit /b %RC%
