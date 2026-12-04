# Install herdr-orchestrator (templates, neon-orchestrator skill, restore_screen, session-deck mod, and herdr-revive) on Windows.
#   -All        also install the official herdr-core global skill via npx skills
#   -SkipMods   skip installing/updating session-deck and herdr-revive mods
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

function Set-GlobalKey([string]$KeysPath, [string]$Key, [string]$Action, [switch]$Force) {
  if (-not (Test-Path -LiteralPath $KeysPath)) { return }
  $keys = Get-Content -LiteralPath $KeysPath -Raw | ConvertFrom-Json
  if (-not $keys.PSObject.Properties['global']) {
    $keys | Add-Member -NotePropertyName 'global' -NotePropertyValue ([pscustomobject]@{})
  }
  if (-not $keys.global.PSObject.Properties[$Key]) {
    $keys.global | Add-Member -NotePropertyName $Key -NotePropertyValue $Action
    [System.IO.File]::WriteAllText($KeysPath, ($keys | ConvertTo-Json -Depth 10) + "`n", (New-Object System.Text.UTF8Encoding($false)))
    "bound key: $Key -> $Action"
  } elseif ($Force -and $keys.global.$Key -ne $Action) {
    $keys.global.$Key = $Action
    [System.IO.File]::WriteAllText($KeysPath, ($keys | ConvertTo-Json -Depth 10) + "`n", (New-Object System.Text.UTF8Encoding($false)))
    "updated key: $Key -> $Action"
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

# 6. Install Herdr mods (session-deck + herdr-revive) and layout
if (-not $SkipMods) {
  $modsDir = Join-Path $appHome 'mods'
  $layoutsDir = Join-Path $appHome 'layouts'
  $keysPath = Join-Path $appHome 'keys.json'
  New-Item -ItemType Directory -Force -Path $modsDir, $layoutsDir | Out-Null

  # 6a. session-deck (local + remote Antigravity/Claude/Codex sessions + Usage dashboard)
  $deckSrc = Join-Path $root 'mods\session-deck'
  $deckDst = Join-Path $modsDir 'session-deck'
  New-Item -ItemType Directory -Force -Path $deckDst | Out-Null
  Get-ChildItem -LiteralPath $deckSrc -File | Where-Object { $_.Name -notin 'gpui-kit.d.ts', 'jsconfig.json', 'CONTRACT.md' } | ForEach-Object {
    Copy-Item -Force -LiteralPath $_.FullName -Destination (Join-Path $deckDst $_.Name)
  }
  $layoutSrc = Join-Path $root 'layouts\session-deck.json'
  if (Test-Path -LiteralPath $layoutSrc) {
    $layoutDst = Join-Path $layoutsDir 'session-deck.json'
    if (Test-Path -LiteralPath (Join-Path $modsDir 'docview')) {
      Copy-Item -Force -LiteralPath $layoutSrc -Destination $layoutDst
    } else {
      $rawLayout = (Get-Content -LiteralPath $layoutSrc -Raw) -replace '"mod":\s*"docview"', '"mod": "files"'
      [System.IO.File]::WriteAllText($layoutDst, $rawLayout, (New-Object System.Text.UTF8Encoding($false)))
    }
    "installed layout: $layoutDst"
  }
  if (Get-Command herdr-app -ErrorAction SilentlyContinue) {
    herdr-app check $deckDst
    try {
      herdr-app do layout.switch --name session-deck 2>$null | Out-Null
      if ($LASTEXITCODE -eq 0) { "activated layout: session-deck" }
    } catch {}
  }
  Set-GlobalKey $keysPath 'ctrl-shift-h' 'mod.open:session-deck' -Force
  "installed mod: $deckDst"

  # 6b. dmazlum/herdr-revive (auto-resume agents after reboot + fork)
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
    Set-GlobalKey $keysPath 'ctrl-shift-r' 'mod.open:revive'
  } finally {
    if (Test-Path -LiteralPath $tmpRevive) { Remove-Item -Recurse -Force -LiteralPath $tmpRevive -ErrorAction SilentlyContinue }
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
