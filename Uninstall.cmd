@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "guardEntry=%~dp0installer\manage.mjs"
set "guardAction=uninstall"
set "guardLogs=%LOCALAPPDATA%\PlaywrightPointerLockGuard-logs"
if not exist "%~dp0installer\launch.cmd" goto :missing
"%~dp0installer\launch.cmd" %*

:missing
set "guardIssue=Missing installer/launch.cmd. Extract the complete package."
set "guardBatch="
if /i "%~1"=="--yes" set "guardBatch=1"
echo FAILED: %guardIssue% Exit=1.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; try { if($env:guardLogs -notmatch '^[a-z]:[\\/]'){throw 'Log path'}; $dir=[IO.Directory]::CreateDirectory($env:guardLogs); if($dir.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Link'}; $name='guard-'+[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+'-bootstrap-'+[guid]::NewGuid()+'.log'; $p=Join-Path $dir.FullName $name; $msg=[DateTime]::UtcNow.ToString('o')+' FAILED: '+$env:guardAction+' startup. '+$env:guardIssue+' Exit=1'; [IO.File]::WriteAllText($p,$msg); Write-Host ('Local log: '+$p); Get-ChildItem -LiteralPath $dir.FullName -File | Where-Object { $_.Name -cmatch '^guard-\d{13}-[a-z-]+-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.log$' -and !$_.LinkType } | Sort-Object Name -Descending | Select-Object -Skip 20 | ForEach-Object { [IO.File]::Delete($_.FullName) } } catch { Write-Host 'Check local log storage and permissions.' }; if(!$env:guardBatch -and !$env:CI -and ![Console]::IsInputRedirected -and ![Console]::IsOutputRedirected){ [Console]::Write('Press Enter to close. '); [void][Console]::ReadLine() }"
exit /b 1
