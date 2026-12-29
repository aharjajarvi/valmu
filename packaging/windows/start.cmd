@echo off
rem Valmu launcher (T-018). Double-click to start Valmu and open it in the browser.
rem This window closes when Valmu runs, and stays open when the start fails. The tray icon's menu
rem stops Valmu, shows its log and turns start at login on. "start.cmd --help" lists the options.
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
