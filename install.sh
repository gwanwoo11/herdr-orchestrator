#!/usr/bin/env bash
# Install herdr-orchestrator hc templates and global neon-orchestrator skill on macOS / Linux.
#   --all   also install the official herdr-core global skill via npx skills
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WITH_HERDR_SKILL=0
for arg in "$@"; do
  case "$arg" in
    --all) WITH_HERDR_SKILL=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

# 1. Install herdr-core templates (~/.config/herdr-core/templates or $XDG_CONFIG_HOME/herdr-core/templates)
TPL_DST="${XDG_CONFIG_HOME:-$HOME/.config}/herdr-core/templates"
mkdir -p "$TPL_DST"
for f in "$ROOT"/templates/*.md; do
  cp -f "$f" "$TPL_DST/$(basename "$f")"
  echo "installed template: $TPL_DST/$(basename "$f")"
done

# 2. Install global skill (~/.agents/skills/neon-orchestrator)
AGENTS_SKILLS="$HOME/.agents/skills"
SKILL_DST="$AGENTS_SKILLS/neon-orchestrator"
mkdir -p "$AGENTS_SKILLS"
rm -rf "$SKILL_DST"
cp -R "$ROOT/skills/neon-orchestrator" "$SKILL_DST"
echo "installed skill: $SKILL_DST"

# 3. Link into Antigravity global skills (~/.gemini/config/skills/neon-orchestrator)
AGY_SKILLS="$HOME/.gemini/config/skills"
mkdir -p "$AGY_SKILLS"
ln -sfn "$SKILL_DST" "$AGY_SKILLS/neon-orchestrator"
echo "linked antigravity skill: $AGY_SKILLS/neon-orchestrator -> $SKILL_DST"

# 4. Optionally install official herdr-core skill globally
if [ "$WITH_HERDR_SKILL" -eq 1 ]; then
  npx -y skills add herdrdev/herdr-core --skill herdr-core -g -y
fi

# 5. Verify with hc templates
if command -v hc >/dev/null 2>&1; then
  echo ""
  echo "Verifying with: hc templates"
  hc templates
else
  echo "Installed. Install herdr-core (hc) and run 'hc templates' to verify."
fi
