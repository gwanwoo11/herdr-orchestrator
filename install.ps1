# Install herdr-orchestrator hc templates and global neon-orchestrator skill on Windows.
$ErrorActionPreference = 'Stop'

$root = $PSScriptRoot

# 1. Install herdr-core templates (%APPDATA%\herdr-core\templates)
$tplDst = Join-Path $env:APPDATA 'herdr-core\templates'
New-Item -ItemType Directory -Force -Path $tplDst | Out-Null

Get-ChildItem -LiteralPath (Join-Path $root 'templates') -Filter '*.md' -File | ForEach-Object {
  $target = Join-Path $tplDst $_.Name
  Copy-Item -Force -LiteralPath $_.FullName -Destination $target
  "installed template: $target"
}

# 2. Install global skill (~/.agents/skills/neon-orchestrator)
$agentsSkills = Join-Path $HOME '.agents\skills'
$skillDst = Join-Path $agentsSkills 'neon-orchestrator'
New-Item -ItemType Directory -Force -Path $agentsSkills | Out-Null
if (Test-Path -LiteralPath $skillDst) {
  Remove-Item -Recurse -Force -LiteralPath $skillDst
}
Copy-Item -Recurse -LiteralPath (Join-Path $root 'skills\neon-orchestrator') -Destination $skillDst
"installed skill: $skillDst"

# 3. Link into Antigravity global skills (~/.gemini/config/skills/neon-orchestrator)
$agySkills = Join-Path $HOME '.gemini\config\skills'
if (Test-Path -LiteralPath $agySkills) {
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
}

# 4. Verify with hc templates
if (Get-Command hc -ErrorAction SilentlyContinue) {
  ""
  "Verifying with: hc templates"
  hc templates
} else {
  "Installed. Run 'hc templates' to verify."
}
