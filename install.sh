#!/usr/bin/env bash
# Install herdr-orchestrator (templates, neon-orchestrator skill, restore_screen, session-deck mod, and herdr-revive) on macOS / Linux.
#   --all        also install the official herdr-core global skill via npx skills
#   --skip-mods  skip installing/updating session-deck and herdr-revive mods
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
  local keys_path="$1" section="$2" key="$3" action="$4" force="${5:-0}"
  [ -f "$keys_path" ] || return 0
  command -v node >/dev/null 2>&1 || return 0
  node -e '
    const fs = require("fs");
    const [p, sec, k, act, force] = process.argv.slice(1);
    const data = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!data[sec] || typeof data[sec] !== "object") data[sec] = {};
    if (!(k in data[sec]) || (force === "1" && data[sec][k] !== act)) {
      data[sec][k] = act;
      fs.writeFileSync(p, JSON.stringify(data, null, 2) + "\n", "utf8");
      console.log(`bound key: [${sec}] ${k} -> ${act}`);
    }
  ' "$keys_path" "$section" "$key" "$action" "$force"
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

# 6. Install Herdr mods (session-deck + herdr-revive) and layout
if [ "$SKIP_MODS" -eq 0 ]; then
  MODS_DIR="$APP_HOME/mods"
  LAYOUTS_DIR="$APP_HOME/layouts"
  KEYS_PATH="$APP_HOME/keys.json"
  mkdir -p "$MODS_DIR" "$LAYOUTS_DIR"

  if [ "$(uname -s)" = "Darwin" ]; then
    REVIVE_KEY="cmd-shift-r"
    DECK_KEY="cmd-shift-h"
  else
    REVIVE_KEY="ctrl-shift-r"
    DECK_KEY="ctrl-shift-h"
  fi

  # 6a. session-deck (local + remote Antigravity/Claude/Codex sessions + Usage dashboard)
  DECK_DST="$MODS_DIR/session-deck"
  mkdir -p "$DECK_DST"
  for f in "$ROOT"/mods/session-deck/*; do
    base="$(basename "$f")"
    case "$base" in
      gpui-kit.d.ts|jsconfig.json|CONTRACT.md) continue ;;
    esac
    [ -f "$f" ] && cp -f "$f" "$DECK_DST/$base"
  done
  if [ -f "$ROOT/layouts/session-deck.json" ]; then
    if [ -d "$MODS_DIR/docview" ]; then
      cp -f "$ROOT/layouts/session-deck.json" "$LAYOUTS_DIR/session-deck.json"
    else
      sed 's/"mod": "docview"/"mod": "files"/g' "$ROOT/layouts/session-deck.json" > "$LAYOUTS_DIR/session-deck.json"
    fi
    echo "installed layout: $LAYOUTS_DIR/session-deck.json"
  fi
  if command -v herdr-app >/dev/null 2>&1; then
    herdr-app check "$DECK_DST"
    if herdr-app do layout.switch --name session-deck >/dev/null 2>&1; then
      echo "activated layout: session-deck"
    else
      echo "tip: open Herdr and switch layout to 'session-deck' (command palette -> Switch Layout) to enable auto-docking"
    fi
  fi
  merge_key "$KEYS_PATH" "global" "$DECK_KEY" "mod.open:session-deck" "1"
  echo "installed mod: $DECK_DST"

  # 6b. dmazlum/herdr-revive (auto-resume agents after reboot + fork)
  TMP_REVIVE="$(mktemp -d)"
  trap 'rm -rf "$TMP_REVIVE"' EXIT
  git clone --depth 1 https://github.com/dmazlum/herdr-revive.git "$TMP_REVIVE"
  rm -rf "$MODS_DIR/revive"
  cp -R "$TMP_REVIVE/mods/revive" "$MODS_DIR/revive"
  if command -v herdr-app >/dev/null 2>&1; then
    herdr-app check "$MODS_DIR/revive"
  fi
  if command -v node >/dev/null 2>&1; then
    node "$MODS_DIR/revive/revive.mjs" install
  fi
  merge_key "$KEYS_PATH" "global" "$REVIVE_KEY" "mod.open:revive" "0"
fi

# 7. Verify with hc templates
if command -v hc >/dev/null 2>&1; then
  echo ""
  echo "Verifying with: hc templates"
  hc templates
else
  echo "Installed. Install herdr-core (hc) and run 'hc templates' to verify."
fi
