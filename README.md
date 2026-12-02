# herdr-orchestrator

Multi-model orchestration & session-persistence setup for **Herdr (`herdr-app` + `herdr-core`/`hc`)**:

## What's Included

1. **Multi-Model Orchestration (`hc` templates + `neon-orchestrator` global skill)**
   - **Lead Orchestrator:** Gemini 4 Neon (human-facing commander & translator via `neon-orchestrator`)
   - **Implementation Worker (`opus-worker`):** Claude 5.5 Opus (`claude --model opus --permission-mode auto`)
   - **Optimization Worker (`astra-opt`):** GPT-6.2 Astra (`codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=ultra -s workspace-write -a never`)
   - **Moonshot Worker (`astra-moonshot`):** GPT-6.2 Astra in an isolated `git worktree` for breaking plateaus
2. **Reboot Persistence & Past Session History**
   - **`restore_screen = true`** in `herdr-core/config.toml` (keeps last saved terminal screen above recovered shells after reboot)
   - **`dmazlum/herdr-revive`** (Windows & macOS): auto-resumes Claude Code, Codex, and Antigravity CLI (`agy`) sessions after reboot/restart + one-key session fork
   - **Past Session Browser**:
     - **Windows:** `Skynettheone/herdr-session-hub` (native History & Usage panel for Claude Code, Codex, Gemini, Pi, OpenCode; requires Python 3.14)
     - **macOS / Linux:** `cunderw/herdr-sessions` (searchable past Claude Code & Codex transcripts with preview & one-key resume/fork)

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
| Open Revive dialog (resume / fork) | `ctrl-shift-r` | `cmd-shift-r` |
| Open Past Sessions (Session Hub / Sessions) | `ctrl-shift-h` | `cmd-shift-h` |

## Notes
- Templates install to `%APPDATA%\herdr-core\templates` (Windows) or `~/.config/herdr-core/templates` (macOS/Linux).
- Verify registered templates anytime with `hc templates`.
- If another machine uses a different Codex model ID, update `-m gpt-6.2-astra` in `templates/astra-opt.md` and `templates/astra-moonshot.md`, then re-run the install script.
