# Tray icon of the Valmu launcher (T-018 O3). Windows PowerShell 5.1 and Windows Forms, both part
# of Windows; nothing is installed or compiled. The launcher (app\launcher.mjs) starts this script
# hidden and reads one command per line from its output: "open", "console", "autostart on",
# "autostart off" or "quit". The script ends by itself when the launcher process ends.
#
# Smoke test of the real tray on a desktop session (not run by the automated suites):
#   powershell -NoProfile -ExecutionPolicy Bypass -File app\tray.ps1 -SelfTest
param(
  [string]$Url = '',
  [string]$Version = '',
  [int]$ParentPid = 0,
  [string]$StartupFile = '',
  [string]$StartCmd = '',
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
$console = $menu.Items.Add('Show console')
$autostart = $menu.Items.Add('Start at login')
[void]$menu.Items.Add('-')
$quit = $menu.Items.Add('Quit Valmu')
$tray.ContextMenuStrip = $menu

# Start at login is on when the Startup file starts this package, not another version's folder.
function Test-Autostart {
  if (-not $StartupFile -or -not $StartCmd) { return $false }
  try { $text = [System.IO.File]::ReadAllText($StartupFile, [System.Text.Encoding]::UTF8) } catch { return $false }
  return $text.IndexOf('"' + $StartCmd + '"', [System.StringComparison]::OrdinalIgnoreCase) -ge 0
}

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
$console.add_Click({ Send 'console' })

# The state is read each time the menu opens, because "start.cmd --autostart" changes it too.
$menu.add_Opening({ $autostart.Checked = Test-Autostart })
# The launcher writes the file. One second later the balloon says what the state is, so a blocked write is seen.
$confirm = New-Object System.Windows.Forms.Timer
$confirm.Interval = 1000
$confirm.add_Tick({
  $confirm.Stop()
  $state = if (Test-Autostart) { 'Valmu starts when you sign in to Windows.' } else { 'Valmu does not start when you sign in to Windows.' }
  $tray.ShowBalloonTip(3000, 'Valmu', $state, [System.Windows.Forms.ToolTipIcon]::Info)
})
$autostart.add_Click({
  if (Test-Autostart) { Send 'autostart off' } else { Send 'autostart on' }
  $confirm.Start()
})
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
