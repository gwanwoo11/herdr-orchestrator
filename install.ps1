# Install herdr-orchestrator (templates, neon-orchestrator + docview-render skills,
# restore_screen, session-deck + docview + herdr-revive mods, and session-deck layout) on Windows.
#   -All        also install the official herdr-core global skill via npx skills
#   -SkipMods   skip installing/updating Herdr desktop mods and layout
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

function Sync-HerdrMod([string]$Name) {
  $src = Join-Path $root "mods\$Name"
  $dst = Join-Path $appHome "mods\$Name"
  New-Item -ItemType Directory -Force -Path $dst | Out-Null
  Get-ChildItem -LiteralPath $src -File -Recurse | Where-Object {
    $_.Name -notin 'gpui-kit.d.ts', 'jsconfig.json', 'CONTRACT.md' -and $_.Name -notmatch '^v[0-9]'
  } | ForEach-Object {
    $rel = $_.FullName.Substring($src.Length + 1)
    $target = Join-Path $dst $rel
    New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
    if (-not (Test-Path -LiteralPath $target) -or (Get-FileHash -LiteralPath $_.FullName).Hash -ne (Get-FileHash -LiteralPath $target).Hash) {
      Copy-Item -Force -LiteralPath $_.FullName -Destination $target
      "updated mods\$Name\$rel"
    }
  }
  Get-ChildItem -LiteralPath $dst -File -Recurse | Where-Object {
    $_.Name -notin 'gpui-kit.d.ts', 'jsconfig.json', 'CONTRACT.md' -and $_.Name -notmatch '^v[0-9]'
  } | ForEach-Object {
    $rel = $_.FullName.Substring($dst.Length + 1)
    if (-not (Test-Path -LiteralPath (Join-Path $src $rel))) {
      Remove-Item -Force -LiteralPath $_.FullName
      "removed mods\$Name\$rel"
    }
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

# 3. Install global skills (~/.agents/skills/*) and junction-link into Antigravity (~/.gemini/config/skills/*)
$agentsSkills = if ($env:AGENTS_SKILLS_DIR) { $env:AGENTS_SKILLS_DIR } else { Join-Path $HOME '.agents\skills' }
$agySkills = Join-Path $HOME '.gemini\config\skills'
New-Item -ItemType Directory -Force -Path $agentsSkills, $agySkills | Out-Null
foreach ($skill in 'neon-orchestrator', 'docview-render') {
  $skillSrc = Join-Path $root "skills\$skill"
  if (-not (Test-Path -LiteralPath $skillSrc)) { continue }
  $skillDst = Join-Path $agentsSkills $skill
  if (Test-Path -LiteralPath $skillDst) { Remove-Item -Recurse -Force -LiteralPath $skillDst }
  Copy-Item -Recurse -LiteralPath $skillSrc -Destination $skillDst
  $linkPath = Join-Path $agySkills $skill
  if (Test-Path -LiteralPath $linkPath) {
    $item = Get-Item -LiteralPath $linkPath -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { cmd /c rmdir "$linkPath" | Out-Null }
    else { Remove-Item -Recurse -Force -LiteralPath $linkPath }
  }
  New-Item -ItemType Junction -Path $linkPath -Target $skillDst | Out-Null
  "installed skill: $skillDst (linked in $linkPath)"
}

# 4. Optionally install official herdr-core skill globally
if ($All) {
  npx -y skills add herdrdev/herdr-core --skill herdr-core -g -y
}

# 5. Install Herdr mods (session-deck + docview + docview-slots + herdr-revive) and layout
if (-not $SkipMods) {
  $modsDir = Join-Path $appHome 'mods'
  $layoutsDir = Join-Path $appHome 'layouts'
  $keysPath = Join-Path $appHome 'keys.json'
  New-Item -ItemType Directory -Force -Path $modsDir, $layoutsDir | Out-Null

  # 5a. session-deck + docview + docview-slots
  foreach ($mod in 'session-deck', 'docview', 'docview-slots') {
    Sync-HerdrMod $mod
  }
  $layoutSrc = Join-Path $root 'layouts\session-deck.json'
  if (Test-Path -LiteralPath $layoutSrc) {
    $layoutDst = Join-Path $layoutsDir 'session-deck.json'
    Copy-Item -Force -LiteralPath $layoutSrc -Destination $layoutDst
    "installed layout: $layoutDst"
  }
  if (Get-Command herdr-app -ErrorAction SilentlyContinue) {
    herdr-app check (Join-Path $modsDir 'session-deck')
    herdr-app check (Join-Path $modsDir 'docview')
    try {
      herdr-app do layout.switch --name session-deck 2>$null | Out-Null
      if ($LASTEXITCODE -eq 0) { "activated layout: session-deck" }
    } catch {}
  }
  Set-GlobalKey $keysPath 'ctrl-shift-h' 'mod.open:session-deck' -Force
  "installed mods: session-deck, docview, docview-slots"

  # 5b. dmazlum/herdr-revive (auto-resume agents after reboot + fork)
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

# 6. Verify with hc templates
if (Get-Command hc -ErrorAction SilentlyContinue) {
  ""
  "Verifying with: hc templates"
  hc templates
} else {
  "Installed. Run 'hc templates' to verify."
}
