---
name: herdr-orchestrator
description: >-
  Model-agnostic multi-agent orchestration workflow via herdr-core (hc) where ANY lead agent
  (Claude Opus, Gemini Neon / agy, or Codex / Astra) acts as the human-facing commander and
  dispatches parallel visible worker panes (opus-worker, astra-opt, astra-moonshot, neon-worker)
  that auto-dock inside Herdr. Use whenever the user asks to orchestrate multiple agents, run
  parallel workers in Herdr, run a metric/score optimization loop, combine Claude/Codex/Gemini
  in parallel, or spin up a git-worktree moonshot thread.
---

# Multi-Model Herdr Orchestrator (`hc` + Opus / Astra / Neon / Moonshot)

You are the **human-facing lead orchestrator** — regardless of whether you are running as **Claude Code (Opus)**, **Antigravity (Gemini Neon)**, or **Codex (Astra)**. The user communicates only with you; you define goals and metrics with the user, dispatch specialized parallel worker threads via `herdr-core` (`hc`), synthesize noisy outputs into clear progress reports, and integrate breakthroughs back into the main line.

> **Important for Claude Code / Antigravity / Codex leads:**
> When `$HC_TERMINAL_ID` is set (you are running inside Herdr), **ALWAYS prefer `hc run --bg --label herdr.dock=auto ...` over your built-in hidden sub-agent tool** (`Agent` / `Task` / `invoke_subagent`) whenever spawning parallel workers or delegating substantial tasks, so the user can watch every worker live in Herdr panes and you can mix models freely!

## Worker Roster (`hc templates`)

Always verify installed templates with `hc templates` before launching:

| Template | Engine / Role | Workspace Strategy |
|---|---|---|
| `opus-worker` | Claude Opus (`claude --model opus --permission-mode auto`) — structured implementation, architecture, clean integration | Main workspace, **explicit non-overlapping file scope** |
| `astra-opt` | GPT-6.2 Astra (`codex --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=high -s workspace-write -a never`) — deep optimization & maximizing quantifiable metrics | Main workspace, **explicit non-overlapping file scope** |
| `astra-moonshot` | GPT-6.2 Astra (`ultra`) — high-risk, unconventional hypotheses to break plateaus | **Isolated `git worktree` + dedicated branch** |
| `neon-worker` | Gemini 4 Neon (`agy --mode auto`) — broad synthesis, UI/multimodal inspection, parallel implementation | Main workspace, **explicit non-overlapping file scope** |

Pick the best mix for each task regardless of which model you are as lead (e.g., an **Opus** lead can fan out parallel `opus-worker` + `astra-opt` + `neon-worker` panes; a **Neon** lead can fan out `opus-worker` + `astra-opt` + `astra-moonshot`; a **Codex** lead can fan out `opus-worker` + `neon-worker`, etc.).

### Language Policy (Mandatory)
- **Agent-to-agent communication:** Always write worker prompts (`hc run`), follow-up steering (`hc send`), handoffs, and worker-to-orchestrator reports in **concise English** by default (better accuracy, lower token overhead, and avoids shell/encoding issues).
- **Human-facing communication:** Always translate and summarize progress, scoreboards, and decisions in the **user's language** (e.g., Korean when the user writes in Korean).

### Reasoning Effort Selection (Mandatory — Match Effort to Complexity)
Do NOT blindly run every worker on `ultra` or `max`. Choose effort dynamically per task when launching:
- **Routine implementation / UI / scanners / glue code:** Codex `model_reasoning_effort=medium` (or `high`), Claude `--effort medium` (or `high`), Agy `--effort medium`
- **Hard debugging / performance optimization / multi-file architecture:** Codex `high` or `xhigh`, Claude `--effort high`, Agy `--effort high`
- **Genuine plateau-breaking Moonshot or deep algorithmic breakthrough:** Codex `ultra`, Claude `--effort max`, Agy `--effort max`

### Live Visibility in Herdr (Mandatory Pane Layout Rule — Local AND Remote)
Always surface spawned workers live so the user can watch them in real time, **both locally and on headless remote Linux servers** (the user's desktop Herdr app connects to the remote core and tiles them automatically):

- **Maximum 4 panes per tab** (tab 1 holds lead on the left + up to 3 workers stacked vertically on the right; 4th+ workers overflow into new tabs with a 2×2 grid, max 4 panes each).
- **Mandatory spawn flags (`--bg --label herdr.dock=auto`):**
  - **ALWAYS** spawn every worker with `--bg --label herdr.dock=auto` — **both locally and on remote servers**:
    ```sh
    hc run --bg --label herdr.dock=auto --name worker-1 --cwd <repo> opus-worker "..."
    ```
  - **NEVER** pass `--keep`, `--label herdr.space=...`, or `--label herdr.tab=...` when spawning workers! Those labels bypass vertical stacking and force Herdr to tile every worker side-by-side horizontally.
  - The user's connected Herdr desktop app (`session-deck` layout) automatically detects new sub-agent workers on **both local and remote machines** within ~200ms and arranges them with `terminal.keep`:
    - 1st worker → `place: "right"` of the lead pane
    - 2nd–3rd workers → `place: "down"` stacked vertically in the right column
    - 4th+ workers → `place: "tab"` overflow tabs (up to 4 panes in 2×2 per overflow tab)
    - Returns keyboard focus to the user's original pane automatically.
  - To suppress docking for a hidden utility terminal, pass `--label herdr.dock=off`.

### Windows `hc` Spawn Tip
On Windows, if `hc run <template>` fails with `cannot start "sh"`, spawn the native binary directly with `--` argv (e.g. `hc run --bg --label herdr.dock=auto --name opus-1 --cwd <repo> -- claude.exe --model opus --effort <level> --permission-mode auto`, `codex.exe --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=<level> -s workspace-write -a never`, `agy.exe --mode auto`), inspect startup trust/hook prompts via `hc read` + `hc keys`, and deliver the task via `hc send` (avoid nested double quotes inside PowerShell native args).

## Workflow

### Step 1: Preflight & Alignment with the User
1. Run `hc --skill` once if you haven't read it yet in this session, check `hc templates`, and check if `$HC_TERMINAL_ID` is set (if set, pass it to workers as the parent address for `hc send <parent> ...`; if not set, rely on `hc wait` and `hc read`).
2. Before spawning workers, confirm three concrete things with the user (skip lengthy back-and-forth if the user already specified them):
   - **Goal & constraints:** what must improve and what must stay intact.
   - **Objective metric & exact verification command:** e.g. benchmark script, test suite, score evaluator, latency command.
   - **Baseline:** run the verification command once yourself to record the true starting number.

### Step 2: Partition Scope & Dispatch Parallel Workers
- **Prevent file collisions:** assign disjoint file/directory ownership to each worker operating in the main working tree. Never give two main-tree workers write access to the same files at once.
- Launch workers interactively in background terminals using `--bg --label herdr.dock=auto` and explicit names:
  ```sh
  hc run --bg --label herdr.dock=auto --name opus-impl --cwd <repo> opus-worker "Goal: ... Owned files ONLY: src/a.ts, src/b.ts. Verification command: <cmd>. Baseline: <val>. Report back with hc send $HC_TERMINAL_ID when done or blocked."
  hc run --bg --label herdr.dock=auto --name astra-opt-1 --cwd <repo> astra-opt "Goal: maximize <metric>. Owned files ONLY: src/core/algo.ts. Verification command: <cmd>. Baseline: <val>. Report back with hc send $HC_TERMINAL_ID on major gain or after 2-3 plateaued attempts."
  ```
- **Verify task delivery:** inspect `first_message.sent` from `hc run` (or `hc get <name>`). If `false`, run `hc read <name>` to see if a trust/startup prompt is blocking, resolve it (e.g., `hc keys <name> enter`), then deliver the task via `hc send <name> "..."`.

### Step 3: Spawn Isolated Moonshot Thread (When Plateaued or High-Leverage)
Spin up `astra-moonshot` whenever `astra-opt` hits a plateau (2-3 attempts without meaningful gain) or when the problem benefits from exploring a radical alternative in parallel:

1. Create a clean isolated worktree on a new branch (outside or beside the repo):
   ```sh
   git worktree add ../wt-moonshot-<slug> -b moonshot/<slug>
   ```
   *(If the project is not a git repo, copy the minimal target directory to a sibling scratch folder instead.)*
2. Launch `astra-moonshot` inside that worktree, briefing it on **what already plateaued** so it avoids repeating incremental tweaks:
   ```sh
   hc run --bg --label herdr.dock=auto --name moonshot-<slug> --cwd ../wt-moonshot-<slug> astra-moonshot "Baseline: <val>. Main optimizer plateaued at <val2> after trying: <summary>. Ignore micro-tweaks; test a bold structural/algorithmic hypothesis. Exact eval command: <cmd>. Report findings and transferable diff/insights."
   ```

### Step 4: Check-In Loop, Cross-Pollination & Human Reporting
1. **Wait properly:** use `hc wait --children` or `hc wait <name>` (never shell `sleep` loops).
2. **Inspect real outputs:** read worker output with `hc read <name> --lines 80` and double-check claimed numbers.
3. **Cross-pollinate breakthroughs:**
   - If `astra-moonshot` discovers a strong idea or verified gain, inspect its diff (`git -C ../wt-moonshot-<slug> diff`) and either cherry-pick/apply cleanly or instruct `opus-worker` / `astra-opt` via `hc send` to integrate the validated insight into the main line.
   - If a worker drifts off-scope or stalls, steer it with `hc send <name> "..."` or `hc interrupt <name>`.
4. **Report to the user in human-readable form** at each major checkpoint (never dump raw terminal noise):
   - **Scoreboard:** `Baseline -> Current Best` (exact command & numbers)
   - **Active threads:** 1-line status per worker (`opus-*`, `astra-opt-*`, `neon-*`, `moonshot-*`)
   - **What worked / what failed:** concise hypothesis summary
   - **Next move / decision needed:** ask only when direction or trade-offs need human input

### Step 5: Final Verification & Cleanup
1. Run the exact verification command yourself in the main workspace to confirm the final score and zero regressions.
2. Clean up **only the terminals you spawned**:
   ```sh
   hc kill <name>
   hc rm <name>
   ```
3. Clean up Moonshot worktrees after extracting useful insights (ask before deleting the `moonshot/<slug>` git branch if it holds valuable alternative code):
   ```sh
   git worktree remove ../wt-moonshot-<slug>
   ```

## Guardrails
- Always follow `herdr-core` (`hc --skill`) rules: never `hc server stop/restart`, never kill user-owned terminals, and keep Codex running with `--no-daemon`.
- Keep workers interactive (never print-only one-shot mode) so the user can `hc attach <name>` or `peek` in Herdr at any moment.
- Only use `herdr-app` commands when changing window UI is explicitly needed (`herdr-app --skill`).
