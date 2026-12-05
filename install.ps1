# All-in-one installer for herdr-orchestrator on Windows:
#   - hc worker templates (opus-worker, astra-opt, astra-moonshot, neon-worker)
#   - restore_screen = true in %APPDATA%\herdr-core\config.toml
#   - official herdr-core skill (from herdrdev/herdr-core, with offline fallback)
#   - herdr-orchestrator (model-agnostic: Claude Opus / Gemini Neon / Codex) + docview-render skills
#   - auto-linked into ~/.agents/skills, ~/.claude/skills, ~/.codex/skills, ~/.gemini/config/skills
#   - Herdr mods (session-deck + docview + docview-slots + herdr-revive) + session-deck layout
# Options:
#   -SkipMods   skip installing/updating Herdr desktop mods and layout
#   -All        kept for backwards compatibility (herdr-core skill is now installed by default)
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

function Remove-DirOrLink([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return }
  $item = Get-Item -LiteralPath $Path -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    cmd /c rmdir "$Path" | Out-Null
  } else {
    Remove-Item -Recurse -Force -LiteralPath $Path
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

# 3. Install official herdr-core skill (from herdrdev/herdr-core, offline fallback to bundled copy)
$agentsSkills = if ($env:AGENTS_SKILLS_DIR) { $env:AGENTS_SKILLS_DIR } else { Join-Path $HOME '.agents\skills' }
New-Item -ItemType Directory -Force -Path $agentsSkills | Out-Null
if (Get-Command npx -ErrorAction SilentlyContinue) {
  try {
    npx -y skills add herdrdev/herdr-core --skill herdr-core -g -y 2>$null | Out-Null
    if (Test-Path -LiteralPath (Join-Path $agentsSkills 'herdr-core\SKILL.md')) {
      "installed official skill: herdrdev/herdr-core -> $(Join-Path $agentsSkills 'herdr-core')"
    }
  } catch {}
}
if (-not (Test-Path -LiteralPath (Join-Path $agentsSkills 'herdr-core\SKILL.md')) -and (Test-Path -LiteralPath (Join-Path $root 'skills\herdr-core'))) {
  Remove-DirOrLink (Join-Path $agentsSkills 'herdr-core')
  Copy-Item -Recurse -LiteralPath (Join-Path $root 'skills\herdr-core') -Destination (Join-Path $agentsSkills 'herdr-core')
  "installed bundled skill: $(Join-Path $agentsSkills 'herdr-core')"
}

# 4. Install herdr-orchestrator + docview-render skills and junction-link ALL 3 skills into every agent CLI
#    (~/.agents/skills, ~/.claude/skills, ~/.codex/skills, ~/.gemini/config/skills)
$skillTargets = @(
  (Join-Path $HOME '.claude\skills'),
  (Join-Path $HOME '.codex\skills'),
  (Join-Path $HOME '.gemini\config\skills')
)
foreach ($dir in $skillTargets) {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  Remove-DirOrLink (Join-Path $dir 'neon-orchestrator')
}
Remove-DirOrLink (Join-Path $agentsSkills 'neon-orchestrator')

foreach ($skill in 'herdr-orchestrator', 'docview-render') {
  $skillSrc = Join-Path $root "skills\$skill"
  if (-not (Test-Path -LiteralPath $skillSrc)) { continue }
  $skillDst = Join-Path $agentsSkills $skill
  Remove-DirOrLink $skillDst
  Copy-Item -Recurse -LiteralPath $skillSrc -Destination $skillDst
  "installed skill: $skillDst"
}

foreach ($skill in 'herdr-core', 'herdr-orchestrator', 'docview-render') {
  $skillDst = Join-Path $agentsSkills $skill
  if (-not (Test-Path -LiteralPath $skillDst)) { continue }
  foreach ($dir in $skillTargets) {
    $linkPath = Join-Path $dir $skill
    Remove-DirOrLink $linkPath
    New-Item -ItemType Junction -Path $linkPath -Target $skillDst | Out-Null
  }
  "linked skill '$skill' -> claude, codex, antigravity"
}

# 4b. Install always-on global Herdr delegation rule into CLAUDE.md, AGENTS.md, GEMINI.md
#     and register Claude Code PreToolUse guard (blocks hidden Agent/Task & background Bash inside Herdr)
$ruleSrc = Join-Path $root 'config\herdr-global-rule.md'
if (Test-Path -LiteralPath $ruleSrc) {
  $block = (Get-Content -LiteralPath $ruleSrc -Raw -Encoding UTF8).Trim()
  $rulePattern = '(?s)<!-- HERDR_ORCHESTRATOR_BEGIN -->.*?<!-- HERDR_ORCHESTRATOR_END -->'
  foreach ($target in @(
    (Join-Path $HOME '.claude\CLAUDE.md'),
    (Join-Path $HOME '.codex\AGENTS.md'),
    (Join-Path $HOME '.gemini\GEMINI.md')
  )) {
    New-Item -ItemType Directory -Force -Path (Split-Path $target) | Out-Null
    $cur = if (Test-Path -LiteralPath $target) { Get-Content -LiteralPath $target -Raw -Encoding UTF8 } else { '' }
    if ($null -eq $cur) { $cur = '' }
    if ($cur -match $rulePattern) {
      $next = [regex]::Replace($cur, $rulePattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($m) $block })
    } elseif ($cur.Trim()) {
      $next = $cur.TrimEnd() + "`n`n" + $block + "`n"
    } else {
      $next = $block + "`n"
    }
    if ($next -ne $cur) {
      [System.IO.File]::WriteAllText($target, $next, (New-Object System.Text.UTF8Encoding($false)))
      "updated global rule: $target"
    } else {
      "kept global rule: $target"
    }
  }
}

$guardSrc = Join-Path $root 'hooks\claude-herdr-guard.mjs'
if ((Test-Path -LiteralPath $guardSrc) -and (Get-Command node -ErrorAction SilentlyContinue)) {
  $claudeDir = Join-Path $HOME '.claude'
  $hookDst = Join-Path $claudeDir 'hooks\herdr-guard.mjs'
  New-Item -ItemType Directory -Force -Path (Split-Path $hookDst) | Out-Null
  Copy-Item -Force -LiteralPath $guardSrc -Destination $hookDst
  $claudeSettings = Join-Path $claudeDir 'settings.json'
  @'
const fs = require("fs");
const [settingsPath, hookPath] = process.argv.slice(2);
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(settingsPath, "utf8")); } catch {}
if (!cfg.hooks || typeof cfg.hooks !== "object") cfg.hooks = {};
if (!Array.isArray(cfg.hooks.PreToolUse)) cfg.hooks.PreToolUse = [];
const cmd = `node "${hookPath}"`;
const exists = cfg.hooks.PreToolUse.some(entry =>
  Array.isArray(entry?.hooks) && entry.hooks.some(h => typeof h?.command === "string" && h.command.includes("herdr-guard.mjs"))
);
if (!exists) {
  cfg.hooks.PreToolUse.push({
    matcher: "Agent|Task|Bash",
    hooks: [{ type: "command", command: cmd, timeout: 5 }]
  });
  fs.writeFileSync(settingsPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  console.log("registered Claude PreToolUse guard:", settingsPath);
} else {
  console.log("kept Claude PreToolUse guard:", settingsPath);
}
'@ | node - $claudeSettings $hookDst
}

# 5. Install Herdr mods (session-deck + docview + docview-slots + herdr-revive) and layout
if (-not $SkipMods) {
  $modsDir = Join-Path $appHome 'mods'
  $layoutsDir = Join-Path $appHome 'layouts'
  $keysPath = Join-Path $appHome 'keys.json'
  New-Item -ItemType Directory -Force -Path $modsDir, $layoutsDir | Out-Null

  # 5a. session-deck + docview + docview-slots
  # repo.txt tells session-deck's background auto-updater (mods/session-deck/updater.mjs) which clone to pull.
  $deckData = Join-Path $appHome 'data\session-deck'
  New-Item -ItemType Directory -Force -Path $deckData | Out-Null
  [System.IO.File]::WriteAllText((Join-Path $deckData 'repo.txt'), "$root`n", (New-Object System.Text.UTF8Encoding($false)))
  foreach ($mod in 'session-deck', 'docview', 'docview-slots') {
    Sync-HerdrMod $mod
  }
  $layoutSrc = Join-Path $root 'layouts\session-deck.json'
  if (Test-Path -LiteralPath $layoutSrc) {
    $layoutDst = Join-Path $layoutsDir 'session-deck.json'
    # Derive from the installed Herdr's shipped main.json so Herdr's look updates are inherited;
    # the script falls back to the bundled layout itself.
    if (Get-Command node -ErrorAction SilentlyContinue) {
      node (Join-Path $root 'scripts\session-deck-layout.mjs') $appHome $layoutSrc $layoutDst
    } else {
      Copy-Item -Force -LiteralPath $layoutSrc -Destination $layoutDst
      "installed layout: $layoutDst (bundled copy; node not found)"
    }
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
