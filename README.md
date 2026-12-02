# herdr-orchestrator

Multi-model orchestration setup for **Herdr (`herdr-core` / `hc`)**:
- **Lead Orchestrator:** Gemini 4 Neon (human-facing commander & translator via the `neon-orchestrator` skill)
- **Implementation Worker (`opus-worker`):** Claude 5.5 Opus (`claude --model opus --permission-mode auto`)
- **Optimization Worker (`astra-opt`):** GPT-6.2 Astra (`codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=ultra -s workspace-write -a never`)
- **Moonshot Worker (`astra-moonshot`):** GPT-6.2 Astra in an isolated `git worktree` for breaking plateaus

## Install

### Windows (PowerShell)
```powershell
.\install.ps1
npx skills add herdrdev/herdr-core --skill herdr-core -g
```

### macOS / Linux
```bash
bash install.sh --all
```

> `--all` installs the `hc` templates, the global `neon-orchestrator` skill (and Antigravity symlink), and the official `herdr-core` skill.

## Notes
- Templates install to `%APPDATA%\herdr-core\templates` (Windows) or `~/.config/herdr-core/templates` (macOS/Linux).
- Verify registered templates anytime with `hc templates`.
- If another machine uses a different Codex model ID, update `-m gpt-6.2-astra` in `templates/astra-opt.md` and `templates/astra-moonshot.md`, then re-run the install script.
