#!/usr/bin/env bash
# Install herdr-orchestrator (templates, neon-orchestrator + docview-render skills,
# restore_screen, session-deck + docview + herdr-revive mods, and session-deck layout) on macOS / Linux.
#   --all        also install the official herdr-core global skill via npx skills
#   --skip-mods  skip installing/updating Herdr desktop mods and layout (useful on headless servers)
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

sync_mod() {
  local name="$1"
  local src="$ROOT/mods/$name"
  local dst="$APP_HOME/mods/$name"
  mkdir -p "$dst"
  (cd "$src" && find . -type f ! -name gpui-kit.d.ts ! -name jsconfig.json ! -name CONTRACT.md ! -name 'v[0-9]*') | while IFS= read -r f; do
    mkdir -p "$(dirname "$dst/$f")"
    cmp -s "$src/$f" "$dst/$f" || { cp -f "$src/$f" "$dst/$f"; echo "updated mods/$name/${f#./}"; }
  done
  (cd "$dst" && find . -type f ! -name gpui-kit.d.ts ! -name jsconfig.json ! -name CONTRACT.md ! -name 'v[0-9]*') | while IFS= read -r f; do
    [ -e "$src/$f" ] || { rm -f "$dst/$f"; echo "removed mods/$name/${f#./}"; }
  done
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

# 3. Install global skills (~/.agents/skills/*) and link into Antigravity (~/.gemini/config/skills/*)
AGENTS_SKILLS="${AGENTS_SKILLS_DIR:-$HOME/.agents/skills}"
AGY_SKILLS="$HOME/.gemini/config/skills"
mkdir -p "$AGENTS_SKILLS" "$AGY_SKILLS"
for skill in neon-orchestrator docview-render; do
  [ -d "$ROOT/skills/$skill" ] || continue
  rm -rf "$AGENTS_SKILLS/$skill"
  cp -R "$ROOT/skills/$skill" "$AGENTS_SKILLS/$skill"
  if [ -f "$AGENTS_SKILLS/$skill/scripts/render.sh" ]; then
    chmod +x "$AGENTS_SKILLS/$skill/scripts/render.sh"
  fi
  ln -sfn "$AGENTS_SKILLS/$skill" "$AGY_SKILLS/$skill"
  echo "installed skill: $AGENTS_SKILLS/$skill (linked in $AGY_SKILLS/$skill)"
done

# 4. Optionally install official herdr-core skill globally
if [ "$WITH_HERDR_SKILL" -eq 1 ]; then
  npx -y skills add herdrdev/herdr-core --skill herdr-core -g -y
fi

# 5. Install Herdr mods (session-deck + docview + docview-slots + herdr-revive) and layout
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

  # 5a. session-deck + docview + docview-slots
  for mod in session-deck docview docview-slots; do
    sync_mod "$mod"
  done
  if [ -f "$ROOT/layouts/session-deck.json" ]; then
    cp -f "$ROOT/layouts/session-deck.json" "$LAYOUTS_DIR/session-deck.json"
    echo "installed layout: $LAYOUTS_DIR/session-deck.json"
  fi
  if command -v herdr-app >/dev/null 2>&1; then
    herdr-app check "$MODS_DIR/session-deck"
    herdr-app check "$MODS_DIR/docview"
    if herdr-app do layout.switch --name session-deck >/dev/null 2>&1; then
      echo "activated layout: session-deck"
    else
      echo "tip: open Herdr and switch layout to 'session-deck' to enable auto-docking + docview + session-deck"
    fi
  fi
  merge_key "$KEYS_PATH" "global" "$DECK_KEY" "mod.open:session-deck" "1"
  echo "installed mods: session-deck, docview, docview-slots"

  # 5b. dmazlum/herdr-revive (auto-resume agents after reboot + fork)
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

# 6. Verify with hc templates
if command -v hc >/dev/null 2>&1; then
  echo ""
  echo "Verifying with: hc templates"
  hc templates
else
  echo "Installed. Install herdr-core (hc) and run 'hc templates' to verify."
fi
