# herdr-orchestrator

Multi-model orchestration, local+remote session browser, usage analytics, and reboot persistence setup for **Herdr (`herdr-app` + `herdr-core`/`hc`)**.

## What's Included

1. **Multi-Model Orchestration (`hc` templates + `neon-orchestrator` global skill)**
   - **Lead Orchestrator:** Gemini 4 Neon (human-facing commander & translator via `neon-orchestrator`)
   - **Implementation Worker (`opus-worker`):** Claude 5.5 Opus (`claude --model opus --permission-mode auto`)
   - **Optimization Worker (`astra-opt`):** GPT-6.2 Astra (`codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=high -s workspace-write -a never`)
   - **Moonshot Worker (`astra-moonshot`):** GPT-6.2 Astra (`ultra`) in an isolated `git worktree` for breaking plateaus
   - **Live Pane Rules:** Workers dock on the right side (max 4 panes per tab, overflow into new tabs), with dynamic reasoning effort matched to task complexity.
2. **`session-deck` Mod (Replaces `session-hub`, Zero Dependencies — Node 20+)**
   - **Local + Remote Machines (`Auto` / `Local` / SSH machines via `hc`):** Automatically syncs `engine.mjs` to remote machines and lists conversations across machines.
   - **3 Providers:** **Antigravity (`agy`)**, **Claude Code (`claude`)**, and **Codex (`codex`)** with search, message bubble preview, and one-click **Continue / Split / Fork / Copy ID**.
   - **Usage Dashboard:** Automatic deduplicated token & estimated cost breakdown by **Provider**, **Model**, and **14-day Daily Activity** (`7d` / `30d` / `All`, current machine or all machines combined).
   - **Layout (`layouts/session-deck.json`):** Keeps `Files` (`docview`) and `Changes` alongside `Sessions` in the right panel.
3. **Reboot Persistence**
   - **`restore_screen = true`** in `herdr-core/config.toml`
   - **`dmazlum/herdr-revive`** (Windows & macOS): auto-resumes Claude Code, Codex, and Antigravity CLI sessions after reboot/restart + one-key fork.

## Install

### Windows (PowerShell)
```powershell
.\install.ps1 -All
```

### macOS / Linux
```bash
./install.sh --all
```

> Flags:
> - `-All` / `--all`: also installs the official `herdr-core` global skill (`npx skills add herdrdev/herdr-core --skill herdr-core -g`)
> - `-SkipMods` / `--skip-mods`: installs only templates, `restore_screen`, and `neon-orchestrator` skill

## Default Keybindings Added

| Action | Windows | macOS |
|---|---|---|
| Open Session Deck (Sessions + Usage) | `ctrl-shift-h` | `cmd-shift-h` |
| Open Revive dialog (resume / fork) | `ctrl-shift-r` | `cmd-shift-r` |

## Testing `session-deck` Engine
```sh
node --test tests/session-deck-engine.test.mjs
node mods/session-deck/engine.mjs scan --days 30
```
