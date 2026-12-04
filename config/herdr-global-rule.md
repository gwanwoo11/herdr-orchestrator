<!-- HERDR_ORCHESTRATOR_BEGIN -->
## Mandatory Herdr (`hc`) Delegation Rule
Whenever `$HC_TERMINAL_ID` is set (you are running inside Herdr):
- **NEVER** use built-in, hidden, or backgrounded sub-agent tools (`Agent`, `Task`, `ripple:*`, `invoke_subagent`) or `Bash` `run_in_background=true` / shell `&` / `nohup` for parallel workers, independent reviews, background tests, or long-running commands.
- **ALWAYS** spawn them in visible Herdr terminals via `hc` so the user can watch every pane live and inspect/take over anytime:
  - Worker agent: `hc run --bg --label herdr.dock=auto --name <name> --cwd <dir> <opus-worker|astra-opt|astra-moonshot|neon-worker> "<concise English prompt>"`
  - Background test/command: `hc run --bg --label herdr.dock=auto --name <name> --cwd <dir> -- <command...>`
- **NEVER** pass `--keep`, `--label herdr.space=...`, or `--label herdr.tab=...` — `herdr.dock=auto` automatically stacks workers vertically on the right (max 4 panes/tab, 2×2 overflow tabs).
- Run `hc --skill` and `hc templates` before your first `hc` call in a session. Write agent-to-agent instructions/reports in English; summarize for the user in the user's language.
<!-- HERDR_ORCHESTRATOR_END -->
