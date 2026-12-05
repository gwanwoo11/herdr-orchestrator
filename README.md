# herdr-orchestrator

All-in-one setup for **[Herdr](https://herdr.dev) (`herdr-app` + `herdr-core`/`hc`)**: multi-model agent orchestration, local & remote session browser + usage/quota analytics (`session-deck`), rich document/spreadsheet viewer (`docview`), automatic sub-agent pane tiling, and reboot persistence.

## What's Included

### 1. Multi-Model Orchestration (`templates/` + `skills/herdr-orchestrator/` + `skills/herdr-core/`)
- **Any Lead Orchestrator (`herdr-orchestrator` + official `herdr-core` skill):** Start with **Claude Opus (`claude`)**, **Gemini Neon (`agy`)**, or **Codex (`codex`)** — all skills are automatically installed and linked into `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, and `~/.gemini/config/skills`.
- **Worker Templates (`hc templates`):**
  - `opus-worker`: Claude (`claude --model opus --permission-mode auto`) — structured implementation & integration
  - `astra-opt`: Codex (`codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=high -s workspace-write -a never`) — metric optimization
  - `astra-moonshot`: Codex (`ultra`) in an isolated `git worktree` — high-risk structural breakthroughs
  - `neon-worker`: Antigravity (`agy --mode auto`) — broad synthesis, UI/multimodal tasks, parallel implementation
  - *(Note: templates default to auto-approval flags for unattended sub-agents; adjust permissions in `templates/*.md` to taste.)*
- **Always-On Enforcement Inside Herdr (`config/herdr-global-rule.md` + `hooks/claude-herdr-guard.mjs`):**
  - Upserts a managed `HERDR_ORCHESTRATOR` rule block into `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, and `~/.gemini/GEMINI.md` (preserving existing rules).
  - Registers a lightweight Claude Code `PreToolUse` guard hook (`~/.claude/hooks/herdr-guard.mjs`) that only activates when `$HC_TERMINAL_ID` is set: blocks hidden internal `Agent`/`Task` routing (including `ripple:auto`) and `Bash(run_in_background=true)`, redirecting Claude to spawn visible `hc run --bg --label herdr.dock=auto ...` panes instead (set `HERDR_ALLOW_INTERNAL_AGENT=1` to bypass).
- **Automatic Sub-Agent Tiling (`mods/session-deck/tabs.js`):**
  - Local & remote sub-agents automatically dock with lead on the left and up to 3 workers stacked vertically on the right (4th+ overflow into `Workers N` tabs in a 2×2 grid, max 4 panes/tab).
  - Self-heals horizontally adopted sub-agents into vertical stacks without interrupting running processes.

### 2. `session-deck` Mod (`mods/session-deck/`, Zero Dependencies — Node 20+)
- **Local + Remote Machines (`Auto` / `Local` / SSH machines via `hc`):** Supports POSIX (`sh`) and Windows (`node -e` fallback) remote machines with incremental tail scanning (`cache-v3.json`) and smart auto-refresh.
- **5 Providers:** **Antigravity (`agy`)**, **Claude Code (`claude`)**, **Codex (`codex`)**, **pi (`pi`)**, and **OpenCode (`opencode`, SQLite + legacy JSON)** with 0ms in-memory search/filter, conversation bubble preview, and one-click **Continue / Split / Fork / Copy ID**.
- **Usage & Live Quota Dashboard:**
  - Live **Remaining Quota** for Antigravity (`/quota`), Claude (`/usage`), and Codex (`rate_limits`).
  - Deduplicated token & cost breakdowns (using provider-reported cost where available) by **Provider**, **Model**, and **14-day Daily Activity** (`7d` / `30d` / `All`, current machine or all machines combined).

### 3. `docview` Mod (`mods/docview/`, `mods/docview-slots/`, `skills/docview-render/`)
![docview](docs/docview-preview.png)

- **Documents & Spreadsheets inside Herdr:** Zoomable page viewer with page strip for PDF, Office (`docx`, `pptx`, `xlsx`, `odt`, … via LibreOffice), and Hancom (`hwp`, `hwpx`, `hml` via [rhwp](https://github.com/edwardkim/rhwp)); interactive spreadsheet table grid with sheet tabs & formula bar; images, Markdown, and code preview — across local and remote machines.
- **Ask Agent:** One click sends the current file, page/cell, rendered page image, and extracted text to the focused terminal.
- **Agent Skill (`skills/docview-render`):** Lets coding agents render `.pptx`/`.docx`/`.xlsx`/`.hwp`/`.pdf` to page PNGs and text to visually verify documents they create.
- See [docs/DOCVIEW_RECIPE.md](docs/DOCVIEW_RECIPE.md) for architecture and optional tool notes (LibreOffice, `rhwp`, `poppler-utils` on Linux).

### 4. Unified Layout & Reboot Persistence
- **`layouts/session-deck.json`:** Combines `Files` (`docview`), `Changes`, and `Sessions` (`session-deck`) in the right panel + auto-docking tab bar. Needs Herdr ≥ 0.1.19 (the "sheet" design). The installer derives it from your Herdr's shipped `layouts/main.json` (`scripts/session-deck-layout.mjs`), so re-running the installer after a Herdr update picks up the new look; the bundled file is the fallback.
- **`restore_screen = true`** in `herdr-core/config.toml`.
- **`dmazlum/herdr-revive`:** Auto-resumes Claude Code, Codex, pi, and Antigravity sessions after reboot/restart + one-key fork.

## Install

One command installs everything by default — `hc` worker templates, `restore_screen = true`, the official `herdr-core` skill (`herdrdev/herdr-core`), `herdr-orchestrator` + `docview-render` skills (auto-linked into Claude Code, Codex, Antigravity, and `~/.agents/skills`), `session-deck` + `docview` + `herdr-revive` mods, keybindings, and activates the `session-deck` layout:

### macOS / Linux
```bash
git clone https://github.com/gwanwoo11/herdr-orchestrator
cd herdr-orchestrator
./install.sh
```

### Windows (PowerShell)
```powershell
git clone https://github.com/gwanwoo11/herdr-orchestrator
cd herdr-orchestrator
.\install.ps1
```

> Headless remote Linux server (no desktop `herdr-app`):
> ```bash
> ./install.sh --skip-mods
> ```
> Installs only `hc` templates, `restore_screen = true`, and all global skills (`herdr-core`, `herdr-orchestrator`, `docview-render`) across Claude, Codex, Antigravity, and `~/.agents/skills`.

## Automatic Updates

The installer records this clone's path in `<herdr-app>/data/session-deck/repo.txt`. While Herdr is open, `session-deck` checks `origin/main` 10 s after start and every 15 minutes (`mods/session-deck/updater.mjs`, zero dependencies). When the clone is behind, it fast-forwards it (`git pull --ff-only`) and syncs only the files that changed — mods, the session-deck layout, `hc` templates, skills, the global rule block, and the Claude guard hook — so Herdr hot-reloads them with no command. It also re-derives the layout when a Herdr update ships a new `main.json`.

- **Safe:** a clone with uncommitted changes, or not on `main`, is never pulled; offline checks fail silently. Changes are logged to `data/session-deck/update.log`.
- **Not covered:** `herdr-revive`, the official `herdr-core` skill refresh, keybindings and `settings.json` hook registration — re-run the installer for those.
- **Opt out:** set `HERDR_ORCHESTRATOR_AUTO_UPDATE=0` in the environment Herdr starts with.

## Default Keybindings Added

| Action | Windows / Linux | macOS |
|---|---|---|
| Open Session Deck (Sessions + Usage) | `ctrl-shift-h` | `cmd-shift-h` |
| Open Revive dialog (resume / fork) | `ctrl-shift-r` | `cmd-shift-r` |

## Testing
```sh
node --test tests/*.test.mjs
```

## License
MIT (with `mods/session-deck/tabs.js` under Apache-2.0 — see [LICENSE](LICENSE)).
