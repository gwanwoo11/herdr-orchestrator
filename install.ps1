# Install herdr-orchestrator (templates, neon-orchestrator skill, restore_screen, and Herdr session mods) on Windows.
#   -All        also install the official herdr-core global skill via npx skills
#   -SkipMods   skip installing/updating herdr-revive and herdr-session-hub mods
param(
  [switch]$All,
  [switch]$SkipMods
)
$ErrorActionPreference = 'Stop'

$root = $PSScriptRoot
$appHome = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME '.config\herdr-app' }

function Ensure-RestoreScreen([string]$ConfigPath) {
  New-Item -ItemType Directory -Force -Path (Split-Path $ConfigPath) | Out-Null
  if (Test-Path -LiteralPath $ConfigPath) {
    $raw = Get-Content -LiteralPath $ConfigPath -Raw
    if ($raw -notmatch '(?m)^\s*restore_screen\s*=') {
      [System.IO.File]::WriteAllText($ConfigPath, ($raw.TrimEnd() + "`nrestore_screen = true`n"), (New-Object System.Text.UTF8Encoding($false)))
      "updated: $ConfigPath (added restore_screen = true)"
    } else {
      "kept: $ConfigPath (restore_screen already configured)"
    }
  } else {
    [System.IO.File]::WriteAllText($ConfigPath, "restore_screen = true`n", (New-Object System.Text.UTF8Encoding($false)))
    "created: $ConfigPath (restore_screen = true)"
  }
}

function Merge-GlobalKey([string]$KeysPath, [string]$Key, [string]$Action) {
  if (-not (Test-Path -LiteralPath $KeysPath)) { return }
  $keys = Get-Content -LiteralPath $KeysPath -Raw | ConvertFrom-Json
  if (-not $keys.PSObject.Properties['global']) {
    $keys | Add-Member -NotePropertyName 'global' -NotePropertyValue ([pscustomobject]@{})
  }
  if (-not $keys.global.PSObject.Properties[$Key]) {
    $keys.global | Add-Member -NotePropertyName $Key -NotePropertyValue $Action
    [System.IO.File]::WriteAllText($KeysPath, ($keys | ConvertTo-Json -Depth 10) + "`n", (New-Object System.Text.UTF8Encoding($false)))
    "bound key: $Key -> $Action"
  }
}

# 1. Install herdr-core templates (%APPDATA%\herdr-core\templates)
$tplDst = Join-Path $env:APPDATA 'herdr-core\templates'
New-Item -ItemType Directory -Force -Path $tplDst | Out-Null
Get-ChildItem -LiteralPath (Join-Path $root 'templates') -Filter '*.md' -File | ForEach-Object {
  $target = Join-Path $tplDst $_.Name
  Copy-Item -Force -LiteralPath $_.FullName -Destination $target
  "installed template: $target"
}

# 2. Enable restore_screen = true in %APPDATA%\herdr-core\config.toml
Ensure-RestoreScreen (Join-Path $env:APPDATA 'herdr-core\config.toml')

# 3. Install global skill (~/.agents/skills/neon-orchestrator)
$agentsSkills = Join-Path $HOME '.agents\skills'
$skillDst = Join-Path $agentsSkills 'neon-orchestrator'
New-Item -ItemType Directory -Force -Path $agentsSkills | Out-Null
if (Test-Path -LiteralPath $skillDst) {
  Remove-Item -Recurse -Force -LiteralPath $skillDst
}
Copy-Item -Recurse -LiteralPath (Join-Path $root 'skills\neon-orchestrator') -Destination $skillDst
"installed skill: $skillDst"

# 4. Link into Antigravity global skills (~/.gemini/config/skills/neon-orchestrator)
$agySkills = Join-Path $HOME '.gemini\config\skills'
New-Item -ItemType Directory -Force -Path $agySkills | Out-Null
$linkPath = Join-Path $agySkills 'neon-orchestrator'
if (Test-Path -LiteralPath $linkPath) {
  $item = Get-Item -LiteralPath $linkPath -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    cmd /c rmdir "$linkPath" | Out-Null
  } else {
    Remove-Item -Recurse -Force -LiteralPath $linkPath
  }
}
New-Item -ItemType Junction -Path $linkPath -Target $skillDst | Out-Null
"linked antigravity skill: $linkPath -> $skillDst"

# 5. Optionally install official herdr-core skill globally
if ($All) {
  npx -y skills add herdrdev/herdr-core --skill herdr-core -g -y
}

# 6. Install Herdr session persistence & history mods (herdr-revive + herdr-session-hub)
if (-not $SkipMods) {
  $modsDir = Join-Path $appHome 'mods'
  $keysPath = Join-Path $appHome 'keys.json'
  New-Item -ItemType Directory -Force -Path $modsDir | Out-Null

  # 6a. dmazlum/herdr-revive (auto-resume agents after reboot + fork)
  $reviveDst = Join-Path $modsDir 'revive'
  $tmpRevive = Join-Path $env:TEMP ("herdr-revive-" + [guid]::NewGuid().ToString('N'))
  try {
    git clone --depth 1 https://github.com/dmazlum/herdr-revive.git $tmpRevive
    if (Test-Path -LiteralPath $reviveDst) { Remove-Item -Recurse -Force -LiteralPath $reviveDst }
    Copy-Item -Recurse -LiteralPath (Join-Path $tmpRevive 'mods\revive') -Destination $reviveDst
    if (Get-Command herdr-app -ErrorAction SilentlyContinue) { herdr-app check $reviveDst }
    if (Get-Command node -ErrorAction SilentlyContinue) {
      node (Join-Path $reviveDst 'revive.mjs') install --pwsh --powershell
    }
    Merge-GlobalKey $keysPath 'ctrl-shift-r' 'mod.open:revive'
  } finally {
    if (Test-Path -LiteralPath $tmpRevive) { Remove-Item -Recurse -Force -LiteralPath $tmpRevive -ErrorAction SilentlyContinue }
  }

  # 6b. Skynettheone/herdr-session-hub (Windows x64 History & Usage panel; requires Python 3.14)
  $hasPy314 = $false
  if (Get-Command python -ErrorAction SilentlyContinue) {
    $pyVer = & python -I -c "import sys; print(f'{sys.version_info[0]}.{sys.version_info[1]}')" 2>$null
    if ($pyVer -eq '3.14') { $hasPy314 = $true }
  }
  if ($hasPy314) {
    $tmpHub = Join-Path $env:TEMP ("herdr-session-hub-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmpHub | Out-Null
    try {
      $zipUrl = 'https://github.com/Skynettheone/herdr-session-hub/releases/download/v0.1.0/herdr-session-hub-0.1.0-windows-x64-20261112112444.zip'
      $zipPath = Join-Path $tmpHub 'bundle.zip'
      $shaPath = Join-Path $tmpHub 'bundle.zip.sha256'
      Invoke-WebRequest -Uri $zipUrl -OutFile $zipPath -UseBasicParsing
      Invoke-WebRequest -Uri "$zipUrl.sha256" -OutFile $shaPath -UseBasicParsing
      $expected = ((Get-Content $shaPath -Raw).Trim() -split '\s+')[0].ToLower()
      $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash.ToLower()
      if ($expected -ne $actual) { throw "herdr-session-hub SHA256 mismatch" }
      $ext = Join-Path $tmpHub 'extracted'
      Expand-Archive -LiteralPath $zipPath -DestinationPath $ext -Force
      $bundleRoot = (Get-ChildItem -LiteralPath $ext -Directory | Select-Object -First 1).FullName
      python -I -B (Join-Path $bundleRoot 'scripts\verify-package.py') $bundleRoot
      if ($LASTEXITCODE -ne 0) { throw "herdr-session-hub integrity check failed" }

      $version = (Get-Content -LiteralPath (Join-Path $bundleRoot 'version.json') -Raw | ConvertFrom-Json).version
      $hubDst = Join-Path $modsDir 'session-hub'
      $runtimeRoot = Join-Path $appHome ("data\session-hub-runtime\" + $version + '-' + [guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Force -Path $runtimeRoot | Out-Null
      $venv = Join-Path $runtimeRoot 'venv'
      python -I -m venv $venv
      $runtimePython = Join-Path $venv 'Scripts\python.exe'
      & $runtimePython -I -m pip install --quiet --no-index --find-links (Join-Path $bundleRoot 'wheelhouse') --require-hashes -r (Join-Path $bundleRoot 'requirements-windows.lock')
      $staging = Join-Path $modsDir ('.session-hub-stage-' + [guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Force -Path $staging | Out-Null
      foreach ($name in @('main.js','model.js','ui.js','usage.js','tabs.js','mod.json')) {
        Copy-Item -LiteralPath (Join-Path $bundleRoot "mods\session-hub\$name") -Destination $staging
      }
      foreach ($dir in @('icons','assets','helper')) {
        Copy-Item -LiteralPath (Join-Path $bundleRoot "mods\session-hub\$dir") -Destination $staging -Recurse
      }
      $rtJson = (@{schema=1;python=$runtimePython;helper=(Join-Path $hubDst 'helper\hub.py');state=(Join-Path $appHome 'data\session-hub');base=$hubDst} | ConvertTo-Json)
      [System.IO.File]::WriteAllText((Join-Path $staging 'runtime.json'), $rtJson, (New-Object System.Text.UTF8Encoding($false)))
      if (Get-Command herdr-app -ErrorAction SilentlyContinue) { herdr-app check $staging }
      if (Test-Path -LiteralPath $hubDst) { Remove-Item -Recurse -Force -LiteralPath $hubDst }
      Move-Item -LiteralPath $staging -Destination $hubDst
      Merge-GlobalKey $keysPath 'ctrl-shift-h' 'mod.open:session-hub'
      "installed mod: $hubDst"
    } finally {
      if (Test-Path -LiteralPath $tmpHub) { Remove-Item -Recurse -Force -LiteralPath $tmpHub -ErrorAction SilentlyContinue }
    }
  } else {
    "skipped herdr-session-hub (Python 3.14 required on Windows)"
  }
}

# 7. Verify with hc templates
if (Get-Command hc -ErrorAction SilentlyContinue) {
  ""
  "Verifying with: hc templates"
  hc templates
} else {
  "Installed. Run 'hc templates' to verify."
}
