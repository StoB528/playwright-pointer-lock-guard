@echo off
set "guardNode="
set "guardIssue=Check the Windows system directory and permissions."
cd /d "%SystemRoot%" || goto :missing
for %%N in (node.exe) do set "guardNode=%%~$PATH:N"
set "guardIssue=Node.js missing. Install Node.js 22 or later with npm and check PATH."
if not defined guardNode goto :missing
set "guardIssue=Missing command entry point. Extract the complete package."
if not exist "%guardEntry%" goto :missing
for %%F in (diagnostics.mjs dependencies.mjs files.mjs recovery.mjs shell.mjs) do (
  set "guardIssue=Missing installer/%%F. Extract the complete package."
  if not exist "%~dp0%%F" goto :missing
)
set "guardIssue=Missing package.json. Extract the complete package."
if not exist "%~dp0..\package.json" goto :missing
rem Parse without printing the contents or an exception containing private paths.
"%guardNode%" -e "if(Number(process.versions.node.split('.')[0])<22)process.exit(1);try{const p=JSON.parse(require('node:fs').readFileSync(process.argv[1]));if(!p.version||!p.peerDependencies.playwright)process.exit(2)}catch(e){process.exit(2)}" "%~dp0..\package.json" 2>nul
if not errorlevel 1 goto :ready
if errorlevel 2 goto :badPackage
set "guardIssue=Check Node.js 22 or later with npm and PATH."
goto :missing

:badPackage
set "guardIssue=Unreadable or invalid package.json. Extract the complete package."
goto :missing

:ready
set "guardIssue="
if /i not "%guardAction%"=="uninstall" goto :normal
if exist "%~dp0..\Install.cmd" goto :normal
rem Release the batch file before removing an installed copy. Preserve the child status.
(goto) 2>nul & cd /d "%SystemRoot%" && "%guardNode%" "%guardEntry%" "%guardAction%" %*

:normal
"%guardNode%" "%guardEntry%" "%guardAction%" %*
exit /b %errorlevel%

:missing
set "guardBatch="
if /i "%~1"=="--yes" set "guardBatch=1"
echo FAILED: %guardIssue% Exit=1.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; try { if($env:guardLogs -notmatch '^[a-z]:[\\/]'){throw 'Log path'}; $dir=[IO.Directory]::CreateDirectory($env:guardLogs); if($dir.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Link'}; $name='guard-'+[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+'-bootstrap-'+[guid]::NewGuid()+'.log'; $p=Join-Path $dir.FullName $name; $msg=[DateTime]::UtcNow.ToString('o')+' FAILED: '+$env:guardAction+' startup. '+$env:guardIssue+' Exit=1'; [IO.File]::WriteAllText($p,$msg); Write-Host ('Local log: '+$p); Get-ChildItem -LiteralPath $dir.FullName -File | Where-Object { $_.Name -cmatch '^guard-\d{13}-[a-z-]+-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.log$' -and !$_.LinkType } | Sort-Object Name -Descending | Select-Object -Skip 20 | ForEach-Object { [IO.File]::Delete($_.FullName) } } catch { Write-Host 'Check local log storage and permissions.' }; if(!$env:guardBatch -and !$env:CI -and ![Console]::IsInputRedirected -and ![Console]::IsOutputRedirected){ [Console]::Write('Press Enter to close. '); [void][Console]::ReadLine() }"
exit /b 1
