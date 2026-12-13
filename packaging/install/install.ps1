# Installs or upgrades gomfeed for the current user on Windows, without administrator rights:
#
#   irm https://gomfeed.example.com/install.ps1 | iex
#
# (gomfeed.example.com stands for your hub: its web serves this script.)
#
# It downloads the release zip and SHA256SUMS.txt, checks the zip's SHA-256, unpacks it into
# %LOCALAPPDATA%\gomfeed-agent\app and adds that folder to the user PATH. A running background agent
# finishes its job first and is started again afterwards. The data folder (login, profiles, logs) is never
# touched, not even when uninstalling.
#
# To uninstall: set $env:GOMFEED_UNINSTALL = '1' before the line above, or download the script and run
#   powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall
#
# Environment:
#   GOMFEED_VERSION        the version to install (default: the latest release)
#   GOMFEED_DOWNLOAD_URL   where the releases are (default: https://releases.gomfeed.com);
#                          zips are read from <url>/download/v<version>/ and <url>/latest/download/
#   DO_NOT_TRACK=1         send no anonymous install count (GOMFEED_NO_TELEMETRY=1 too); only the copy
#                          gomfeed.com serves sends one, on a new install and on uninstall
#
# Only functions are defined until the last line, so a download cut short runs nothing. Settings such as
# $ErrorActionPreference stay inside the function and never leak into the shell that ran `iex`.

function Write-GomfeedStep {
  [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingWriteHost', '', Justification = 'Progress lines for a person running the script in a console.')]
  param([string]$Message)
  Write-Host "gomfeed: $Message"
}

function Test-GomfeedReparsePoint([IO.FileSystemInfo]$Item) {
  return ($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0
}

# The unpacked tree must hold only plain files and folders: a junction or link could point anywhere.
function Assert-GomfeedNoLink([string]$Path) {
  $item = Get-Item -LiteralPath $Path -Force
  if (Test-GomfeedReparsePoint $item) { throw "$Path is a junction or link; nothing was installed." }
  if ($item -is [IO.DirectoryInfo]) {
    foreach ($child in @(Get-ChildItem -LiteralPath $Path -Force)) { Assert-GomfeedNoLink $child.FullName }
  }
}

# Deletes a file or folder without following links (Remove-Item -Recurse in Windows PowerShell 5.1 walks
# into junctions); only real folders are descended.
function Remove-GomfeedEntry {
  [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '', Justification = 'A helper of an installer that is itself the change; -WhatIf is not offered.')]
  param([IO.FileSystemInfo]$Item)
  $isLink = Test-GomfeedReparsePoint $Item
  if ($Item -is [IO.DirectoryInfo]) {
    if (-not $isLink) {
      foreach ($child in @(Get-ChildItem -LiteralPath $Item.FullName -Force)) { Remove-GomfeedEntry $child }
    }
    [IO.Directory]::Delete($Item.FullName, $false)
  }
  else {
    if (-not $isLink -and ($Item.Attributes -band [IO.FileAttributes]::ReadOnly)) {
      $Item.Attributes = $Item.Attributes -band (-bnot [IO.FileAttributes]::ReadOnly)
    }
    [IO.File]::Delete($Item.FullName)
  }
}

function Remove-GomfeedPath {
  [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '', Justification = 'A helper of an installer that is itself the change; -WhatIf is not offered.')]
  param([string]$Path)
  if (Test-Path -LiteralPath $Path) { Remove-GomfeedEntry (Get-Item -LiteralPath $Path -Force) }
}

# Tells running programs (Explorer, new terminals) that the user environment changed.
function Send-GomfeedEnvironmentChanged {
  if (-not ('Gomfeed.Install.NativeMethods' -as [type])) {
    Add-Type -Namespace Gomfeed.Install -Name NativeMethods -MemberDefinition @'
[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
'@
  }
  $result = [UIntPtr]::Zero
  # HWND_BROADCAST, WM_SETTINGCHANGE, SMTO_ABORTIFHUNG, 5 s.
  [void][Gomfeed.Install.NativeMethods]::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
}

# Adds or removes a folder in the user PATH, keeping REG_EXPAND_SZ entries such as %USERPROFILE%.
function Set-GomfeedUserPath {
  [Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSUseShouldProcessForStateChangingFunctions', '', Justification = 'A helper of an installer that is itself the change; -WhatIf is not offered.')]
  param([string]$Dir, [bool]$Present)
  $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
  try {
    $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $parts = @($raw -split ';' | Where-Object { $_ -ne '' })
    $others = @($parts | Where-Object { $_.TrimEnd('\') -ine $Dir.TrimEnd('\') })
    $has = $others.Count -ne $parts.Count
    if ($Present -eq $has) { return $false }
    $next = if ($Present) { $parts + $Dir } else { $others }
    $key.SetValue('Path', ($next -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
  }
  finally {
    $key.Close()
  }
  Send-GomfeedEnvironmentChanged
  return $true
}

# gomfeed.com's build puts its PostHog project key here; every other copy keeps the placeholder and never
# sends a count. https://gomfeed.com/en/docs/command-line#install-statistics says what is sent.
function Get-GomfeedStatsKey { return '__GOMFEED_POSTHOG_KEY__' }

# Sends one anonymous count, cli_installed or cli_uninstalled, with the version given, unless this copy has
# no key or the user opted out. The id lives in the data folder, which the script never deletes, so a
# removal is counted against its install; one with no id (installed before the counts, or opted out) is
# not counted. It gives up after 5 seconds and never fails the script.
function Send-GomfeedCount([string]$DataDir, [string]$EventName, [string]$Version, [string]$Cpu) {
  try {
    $key = Get-GomfeedStatsKey
    if (-not $key -or $key.StartsWith('__')) { return }
    foreach ($optOut in @($env:DO_NOT_TRACK, $env:GOMFEED_NO_TELEMETRY)) {
      if ($optOut -and $optOut -ne '0' -and $optOut -ne 'false') { return }
    }
    $idFile = Join-Path $DataDir 'install-id'
    $id = ''
    if (Test-Path -LiteralPath $idFile -PathType Leaf) { $id = ([IO.File]::ReadAllText($idFile)).Trim() }
    if ($id -notmatch '^[0-9a-f-]{36}\z') {
      if ($EventName -ne 'cli_installed') { return }
      $id = [guid]::NewGuid().ToString()
      [IO.File]::WriteAllText($idFile, "$id`n")
    }
    $body = @{
      api_key     = $key
      event       = $EventName
      distinct_id = $id
      timestamp   = [DateTime]::UtcNow.ToString('o')
      properties  = @{ version = $Version; os = 'windows'; arch = $Cpu; '$process_person_profile' = $false; '$geoip_disable' = $true }
    } | ConvertTo-Json -Depth 3 -Compress
    Invoke-RestMethod -Method Post -Uri 'https://eu.i.posthog.com/i/v0/e/' -ContentType 'application/json' -Body $body -TimeoutSec 5 -UseBasicParsing | Out-Null
    Write-GomfeedStep 'sent an anonymous install count (set DO_NOT_TRACK=1 to skip it)'
  }
  catch { return }
}

# What `gomfeed daemon status` says about the background service: none (no task set up for this user),
# running or stopped.
function Get-GomfeedDaemonState([string]$Exe) {
  if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) { return 'none' }
  # Windows PowerShell 5.1 turns a native command's redirected stderr into a terminating error under Stop.
  $ErrorActionPreference = 'Continue'
  $status = (& $Exe daemon status 2>$null | Out-String)
  if ($status -notmatch '(?m)^autostart +(on|off)') { return 'none' }
  if ($status -match '(?m)^daemon +running') { return 'running' }
  return 'stopped'
}

function Get-GomfeedFile([string]$Url, [string]$OutFile) {
  if ($Url -notmatch '^https://' -and $Url -notmatch '^http://(127\.0\.0\.1|localhost)(:\d+)?/') {
    throw "refusing to download over a non-https URL: $Url"
  }
  try {
    Invoke-WebRequest -Uri $Url -OutFile $OutFile -UseBasicParsing
  }
  catch {
    throw "could not download ${Url}: $($_.Exception.Message)"
  }
}

function Invoke-Gomfeed([string]$Exe, [string[]]$Arguments) {
  & $Exe @Arguments
  if ($LASTEXITCODE -ne 0) { throw "gomfeed $($Arguments -join ' ') failed (exit $LASTEXITCODE)" }
}

function Uninstall-Gomfeed([string]$DataDir, [string]$App, [string]$Cpu) {
  $exe = Join-Path $App 'gomfeed.exe'
  $removed = ''
  $currentFile = Join-Path $App 'current'
  if (Test-Path -LiteralPath $currentFile -PathType Leaf) { $removed = ([IO.File]::ReadAllText($currentFile)).Trim() }
  if ((Get-GomfeedDaemonState $exe) -ne 'none') {
    & $exe daemon remove
    if ($LASTEXITCODE -ne 0) { Write-GomfeedStep 'could not remove the background service' }
  }
  foreach ($dir in @($App, "$App.new", "$App.old")) { Remove-GomfeedPath $dir }
  if (Set-GomfeedUserPath $App $false) { Write-GomfeedStep "removed $App from the user PATH" }
  # The login and logs are in the roaming folder; Chrome profiles and updates next to the app.
  $roaming = if ($env:APPDATA) { Join-Path $env:APPDATA 'gomfeed-agent' } else { '%APPDATA%\gomfeed-agent' }
  Write-GomfeedStep "uninstalled. Your login and logs are still in $roaming, your Chrome profiles in $DataDir; delete those folders to remove them too."
  if ($removed -match '^\d{1,4}\.\d{1,4}\.\d{1,6}(-[0-9A-Za-z.-]{1,32})?\z') { Send-GomfeedCount $DataDir 'cli_uninstalled' $removed $Cpu }
}

function Install-Gomfeed([string]$DataDir, [string]$App, [string]$Cpu) {
  $base = if ($env:GOMFEED_DOWNLOAD_URL) { $env:GOMFEED_DOWNLOAD_URL.TrimEnd('/') } else { 'https://releases.gomfeed.com' }
  $platform = 'win32-x64'
  $versionPattern = '^\d{1,4}\.\d{1,4}\.\d{1,6}(-[0-9A-Za-z.-]{1,32})?\z'
  $exe = Join-Path $App 'gomfeed.exe'

  $version = $env:GOMFEED_VERSION
  $release = if ($version) {
    if ($version -notmatch $versionPattern) { throw "GOMFEED_VERSION is not a version: $version" }
    "$base/download/v$version"
  }
  else { "$base/latest/download" }

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('gomfeed-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $sumsFile = Join-Path $tmp 'SHA256SUMS.txt'
    Get-GomfeedFile "$release/SHA256SUMS.txt" $sumsFile
    $sums = @{}
    foreach ($line in [IO.File]::ReadAllLines($sumsFile)) {
      if ($line -match '^([0-9a-f]{64}) [ *](\S+)$') { $sums[$Matches[2]] = $Matches[1] }
    }
    if (-not $version) {
      $zipName = "^gomfeed-(.+)-$platform\.zip$"
      $names = @($sums.Keys | Where-Object { $_ -match $zipName } | Sort-Object)
      if ($names.Count -gt 0) { $version = $names[0] -replace $zipName, '$1' }
      if (-not $version -or $version -notmatch $versionPattern) { throw "the latest release has no zip for $platform" }
    }

    $current = ''
    $currentFile = Join-Path $App 'current'
    if (Test-Path -LiteralPath $currentFile -PathType Leaf) { $current = ([IO.File]::ReadAllText($currentFile)).Trim() }
    if ($current -eq $version -and (Test-Path -LiteralPath $exe -PathType Leaf)) {
      if (Set-GomfeedUserPath $App $true) { Write-GomfeedStep "added $App to the user PATH" }
      Write-GomfeedStep "gomfeed $version is already installed"
      return
    }

    $file = "gomfeed-$version-$platform.zip"
    if (-not $sums.ContainsKey($file)) { throw "SHA256SUMS.txt does not list $file" }
    Write-GomfeedStep "downloading gomfeed $version for $platform"
    $zip = Join-Path $tmp $file
    Get-GomfeedFile "$release/$file" $zip
    # .NET rather than Get-FileHash, which some PowerShell sessions do not load.
    $sha = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($zip)
    try { $got = -join ($sha.ComputeHash($stream) | ForEach-Object { $_.ToString('x2') }) } finally { $stream.Dispose(); $sha.Dispose() }
    if ($got -ne $sums[$file]) { throw "$file does not match SHA256SUMS.txt (got $got); nothing was installed" }

    # Only relative paths inside the zip.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
      foreach ($entry in $archive.Entries) {
        $name = $entry.FullName -replace '\\', '/'
        if ($name -match '^/|^[A-Za-z]:|(^|/)\.\.(/|$)') { throw "$file has paths outside its folder" }
      }
    }
    finally {
      $archive.Dispose()
    }

    New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
    if (Test-GomfeedReparsePoint (Get-Item -LiteralPath $DataDir -Force)) { throw "$DataDir is a junction or link; nothing was installed." }
    if ((Test-Path -LiteralPath $App) -and (Test-GomfeedReparsePoint (Get-Item -LiteralPath $App -Force))) { throw "$App is a junction or link; nothing was installed." }
    $staged = "$App.new"
    Remove-GomfeedPath $staged
    # ZipFile, not Expand-Archive: no progress bar per file on Windows PowerShell 5.1, and it refuses entries
    # outside the folder itself.
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $staged)
    Assert-GomfeedNoLink $staged
    foreach ($need in @('launcher.exe', 'gomfeed.exe', 'current', "versions\$version\manifest.sig")) {
      if (-not (Test-Path -LiteralPath (Join-Path $staged $need))) {
        Remove-GomfeedPath $staged
        throw "$file has no $need"
      }
    }

    # Everything that can fail without touching the running agent happens before it is stopped.
    $old = "$App.old"
    try { Remove-GomfeedPath $old }
    catch { throw "could not delete $old (a file in it is in use): close every gomfeed window and run the install again" }

    $state = Get-GomfeedDaemonState $exe
    if ($state -eq 'running') {
      Write-GomfeedStep 'stopping the background agent (it finishes its current job first)'
      Invoke-Gomfeed $exe @('daemon', 'stop')
    }
    # From here on the agent is started again however the swap ends: with the new version, or the old one
    # moved back.
    try {
      if (Test-Path -LiteralPath $App) {
        # The launcher can take a moment to exit after the task ends; its folder cannot move until then.
        $moved = $false
        for ($try = 1; -not $moved; $try++) {
          try { Move-Item -LiteralPath $App -Destination $old; $moved = $true }
          catch {
            if ($try -ge 10) { throw "$App is in use: close every gomfeed window and run the install again" }
            Start-Sleep -Seconds 1
          }
        }
      }
      try {
        Move-Item -LiteralPath $staged -Destination $App
      }
      catch {
        if (Test-Path -LiteralPath $old) { Move-Item -LiteralPath $old -Destination $App }
        throw "could not move the new version into ${App}: $($_.Exception.Message)"
      }
      try { Remove-GomfeedPath $old } catch { Write-GomfeedStep "could not delete $old yet; the next install removes it" }

      $pathAdded = Set-GomfeedUserPath $App $true
      if (($env:Path -split ';') -notcontains $App) { $env:Path = "$env:Path;$App" }
    }
    finally {
      if ($state -eq 'running') {
        & $exe daemon start
        if ($LASTEXITCODE -ne 0) { Write-GomfeedStep 'could not start the background agent: run `gomfeed daemon start`' }
      }
    }

    & $exe --version | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'the installed gomfeed does not run' }
    if ($current) { Write-GomfeedStep "upgraded gomfeed $current -> $version" } else { Write-GomfeedStep "installed gomfeed $version in $App" }
    if ($pathAdded) { Write-GomfeedStep "added $App to the user PATH; other open terminals need restarting to see it" }
    if (-not $current) {
      Write-GomfeedStep 'next: gomfeed setup'
      Send-GomfeedCount $DataDir 'cli_installed' $version $Cpu
    }
  }
  finally {
    Remove-GomfeedPath $tmp
  }
}

function Invoke-GomfeedInstaller([string[]]$Arguments) {
  Set-StrictMode -Version Latest
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  # Windows PowerShell 5.1 does not offer TLS 1.2 by default.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $uninstall = $env:GOMFEED_UNINSTALL -eq '1'
  foreach ($arg in $Arguments) {
    if ($arg -eq '-Uninstall') { $uninstall = $true } else { throw "unknown option $arg (expected -Uninstall)" }
  }
  # A 32-bit PowerShell on 64-bit Windows reports x86 and keeps the real one in PROCESSOR_ARCHITEW6432.
  $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  if ($arch -ne 'AMD64' -and $arch -ne 'ARM64') {
    throw "there is no gomfeed package for $arch Windows"
  }
  if (-not $env:LOCALAPPDATA) { throw 'LOCALAPPDATA is not set' }
  $dataDir = Join-Path $env:LOCALAPPDATA 'gomfeed-agent'
  $app = Join-Path $dataDir 'app'
  $cpu = if ($arch -eq 'ARM64') { 'aarch64' } else { 'x86_64' }
  if ($uninstall) { Uninstall-Gomfeed $dataDir $app $cpu } else { Install-Gomfeed $dataDir $app $cpu }
}

Invoke-GomfeedInstaller $args
