#!/usr/bin/env bash
# Install herdr-orchestrator (templates, neon-orchestrator skill, restore_screen, and Herdr session mods) on macOS / Linux.
#   --all        also install the official herdr-core global skill via npx skills
#   --skip-mods  skip installing/updating herdr-revive and herdr-sessions mods
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
CORE_CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/herdr-core"

WITH_HERDR_SKILL=0
SKIP_MODS=0
for arg in "$@"; do
  case "$arg" in
    --all) WITH_HERDR_SKILL=1 ;;
    --skip-mods) SKIP_MODS=1 ;;
    *) echo "Unknown option: $arg" >&2; exit 1 ;;
  esac
done

merge_key() {
  local keys_path="$1" section="$2" key="$3" action="$4"
  [ -f "$keys_path" ] || return 0
  command -v node >/dev/null 2>&1 || return 0
  node -e '
    const fs = require("fs");
    const [p, sec, k, act] = process.argv.slice(1);
    const data = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!data[sec] || typeof data[sec] !== "object") data[sec] = {};
    if (!(k in data[sec])) {
      data[sec][k] = act;
      fs.writeFileSync(p, JSON.stringify(data, null, 2) + "\n", "utf8");
      console.log(`bound key: [${sec}] ${k} -> ${act}`);
    }
  ' "$keys_path" "$section" "$key" "$action"
}

# 1. Install herdr-core templates (~/.config/herdr-core/templates)
TPL_DST="$CORE_CONFIG_DIR/templates"
mkdir -p "$TPL_DST"
for f in "$ROOT"/templates/*.md; do
  cp -f "$f" "$TPL_DST/$(basename "$f")"
  echo "installed template: $TPL_DST/$(basename "$f")"
done

# 2. Enable restore_screen = true in ~/.config/herdr-core/config.toml
CORE_CFG="$CORE_CONFIG_DIR/config.toml"
mkdir -p "$CORE_CONFIG_DIR"
if [ -f "$CORE_CFG" ]; then
  if ! grep -Eq '^[[:space:]]*restore_screen[[:space:]]*=' "$CORE_CFG"; then
    printf '\nrestore_screen = true\n' >> "$CORE_CFG"
    echo "updated: $CORE_CFG (added restore_screen = true)"
  else
    echo "kept: $CORE_CFG (restore_screen already configured)"
  fi
else
  printf 'restore_screen = true\n' > "$CORE_CFG"
  echo "created: $CORE_CFG (restore_screen = true)"
fi

# 3. Install global skill (~/.agents/skills/neon-orchestrator)
AGENTS_SKILLS="$HOME/.agents/skills"
SKILL_DST="$AGENTS_SKILLS/neon-orchestrator"
mkdir -p "$AGENTS_SKILLS"
rm -rf "$SKILL_DST"
cp -R "$ROOT/skills/neon-orchestrator" "$SKILL_DST"
echo "installed skill: $SKILL_DST"

# 4. Link into Antigravity global skills (~/.gemini/config/skills/neon-orchestrator)
AGY_SKILLS="$HOME/.gemini/config/skills"
mkdir -p "$AGY_SKILLS"
ln -sfn "$SKILL_DST" "$AGY_SKILLS/neon-orchestrator"
echo "linked antigravity skill: $AGY_SKILLS/neon-orchestrator -> $SKILL_DST"

# 5. Optionally install official herdr-core skill globally
if [ "$WITH_HERDR_SKILL" -eq 1 ]; then
  npx -y skills add herdrdev/herdr-core --skill herdr-core -g -y
fi

# 6. Install Herdr session persistence & history mods (herdr-revive + herdr-sessions)
if [ "$SKIP_MODS" -eq 0 ]; then
  MODS_DIR="$APP_HOME/mods"
  KEYS_PATH="$APP_HOME/keys.json"
  mkdir -p "$MODS_DIR"

  if [ "$(uname -s)" = "Darwin" ]; then
    REVIVE_KEY="cmd-shift-r"
    SESSIONS_KEY="cmd-shift-h"
  else
    REVIVE_KEY="ctrl-shift-r"
    SESSIONS_KEY="ctrl-shift-h"
  fi

  # 6a. dmazlum/herdr-revive (auto-resume agents after reboot + fork)
  TMP_REVIVE="$(mktemp -d)"
  trap 'rm -rf "$TMP_REVIVE" "${TMP_SESSIONS:-}"' EXIT
  git clone --depth 1 https://github.com/dmazlum/herdr-revive.git "$TMP_REVIVE"
  rm -rf "$MODS_DIR/revive"
  cp -R "$TMP_REVIVE/mods/revive" "$MODS_DIR/revive"
  if command -v herdr-app >/dev/null 2>&1; then
    herdr-app check "$MODS_DIR/revive"
  fi
  if command -v node >/dev/null 2>&1; then
    node "$MODS_DIR/revive/revive.mjs" install
  fi
  merge_key "$KEYS_PATH" "global" "$REVIVE_KEY" "mod.open:revive"

  # 6b. cunderw/herdr-sessions (past Claude Code & Codex session search, preview & resume)
  TMP_SESSIONS="$(mktemp -d)"
  git clone --depth 1 https://github.com/cunderw/herdr-sessions.git "$TMP_SESSIONS"
  rm -rf "$MODS_DIR/sessions"
  cp -R "$TMP_SESSIONS/mods/sessions" "$MODS_DIR/sessions"
  if command -v herdr-app >/dev/null 2>&1; then
    herdr-app check "$MODS_DIR/sessions"
  fi
  merge_key "$KEYS_PATH" "global" "$SESSIONS_KEY" "mod.open:sessions"
  merge_key "$KEYS_PATH" "mod:sessions" "ctrl-j" "sessions.next"
  merge_key "$KEYS_PATH" "mod:sessions" "ctrl-k" "sessions.prev"
  merge_key "$KEYS_PATH" "mod:sessions" "ctrl-o" "sessions.fork"
  merge_key "$KEYS_PATH" "mod:sessions" "ctrl-s" "sessions.send"
  echo "installed mod: $MODS_DIR/sessions"
fi

# 7. Verify with hc templates
if command -v hc >/dev/null 2>&1; then
  echo ""
  echo "Verifying with: hc templates"
  hc templates
else
  echo "Installed. Install herdr-core (hc) and run 'hc templates' to verify."
fi
