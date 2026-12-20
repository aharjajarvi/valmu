# Tray icon of the Valmu launcher (T-018 O3). Windows PowerShell 5.1 and Windows Forms, both part
# of Windows; nothing is installed or compiled. The launcher (app\launcher.mjs) starts this script
# hidden and reads one command per line from its output: "open" or "quit". The script ends by
# itself when the launcher process ends.
#
# Smoke test of the real tray on a desktop session (not run by the automated suites):
#   powershell -NoProfile -ExecutionPolicy Bypass -File app\tray.ps1 -SelfTest
param(
  [string]$Url = '',
  [string]$Version = '',
  [int]$ParentPid = 0,
  [switch]$SelfTest
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

function Send([string]$command) {
  [Console]::Out.WriteLine($command)
  [Console]::Out.Flush()
}

$runtime = Join-Path (Split-Path -Parent $PSScriptRoot) 'runtime\node.exe'
$icon = if (Test-Path -LiteralPath $runtime) { [System.Drawing.Icon]::ExtractAssociatedIcon($runtime) } else { [System.Drawing.SystemIcons]::Application }

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icon
$tray.Text = ("Valmu $Version").Trim()
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$open = $menu.Items.Add('Open Valmu')
$quit = $menu.Items.Add('Quit Valmu')
$tray.ContextMenuStrip = $menu

if ($SelfTest) {
  $tray.Visible = $true
  $shown = $tray.Visible
  $tray.Visible = $false
  $tray.Dispose()
  if (-not $shown) { [Console]::Error.WriteLine('TRAY SELF-TEST FAILED: the icon did not become visible'); exit 1 }
  Send 'TRAY SELF-TEST OK'
  exit 0
}

$open.add_Click({ Send 'open' })
$tray.add_DoubleClick({ Send 'open' })
$quit.add_Click({
  Send 'quit'
  $tray.Visible = $false
  [System.Windows.Forms.Application]::Exit()
})

# End with the launcher: check every 2 seconds that it still runs.
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 2000
$timer.add_Tick({
  if ($ParentPid -gt 0 -and -not (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue)) {
    $tray.Visible = $false
    [System.Windows.Forms.Application]::Exit()
  }
})
$timer.Start()

$tray.Visible = $true
if ($Url) { $tray.ShowBalloonTip(3000, 'Valmu', "Valmu is running at $Url", [System.Windows.Forms.ToolTipIcon]::Info) }
[System.Windows.Forms.Application]::Run()
$timer.Stop()
$tray.Dispose()
exit 0
