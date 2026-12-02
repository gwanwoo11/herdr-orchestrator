---
name: neon-orchestrator
description: >-
  Multi-model orchestration workflow where the lead agent (Gemini 4 Neon) acts as the human-facing
  commander and translator, dispatching parallel Claude 5.5 Opus (opus-worker), GPT-6.2 Astra
  (astra-opt), and isolated git-worktree Moonshot (astra-moonshot) threads via herdr-core (hc).
  Use when the user asks to orchestrate multiple agents, run a metric/score optimization loop,
  combine Claude Code and Codex in parallel, or spin up a moonshot thread.
---

# Neon Multi-Model Orchestrator (`hc` + Opus + Astra + Moonshot)

You are the **human-facing lead orchestrator**. The user communicates only with you; you define goals and metrics with the user, dispatch specialized worker threads via `herdr-core` (`hc`), synthesize noisy outputs into clear progress reports, and feed breakthroughs back into the main line.

## Worker Roster (`hc templates`)

Always verify templates with `hc templates` before launching:

| Template | Engine / Role | Workspace Strategy |
|---|---|---|
| `opus-worker` | Claude 5.5 Opus (`claude --model opus --permission-mode auto`) — structured implementation, architecture, clean integration | Main workspace, **explicit non-overlapping file scope** |
| `astra-opt` | GPT-6.2 Astra (`codex --no-daemon ... high`) — deep optimization and maximizing quantifiable metrics | Main workspace, **explicit non-overlapping file scope** |
| `astra-moonshot` | GPT-6.2 Astra (`codex --no-daemon ... ultra`) — high-risk, unconventional hypotheses to break plateaus | **Isolated `git worktree` + dedicated branch** |

### Language Policy (Mandatory)
- **Agent-to-agent communication:** Always write worker prompts (`hc run`), follow-up steering (`hc send`), handoffs, and worker-to-orchestrator reports in **concise English** by default (better accuracy, lower token overhead, and avoids shell/encoding issues).
- **Human-facing communication:** Always translate and summarize progress, scoreboards, and decisions in the **user's language** (e.g., Korean when the user writes in Korean).

### Reasoning Effort Selection (Mandatory — Match Effort to Complexity)
Do NOT blindly run every worker on `ultra` or `max`. Choose effort dynamically per task when launching:
- **Routine implementation / UI / scanners / glue code:** Codex `model_reasoning_effort=medium` (or `high`), Claude `--effort medium` (or `high`)
- **Hard debugging / performance optimization / multi-file architecture:** Codex `high` or `xhigh`, Claude `--effort high`
- **Genuine plateau-breaking Moonshot or deep algorithmic breakthrough:** Codex `ultra`, Claude `--effort max`

### Live Visibility in Herdr (Mandatory Pane Layout Rule — Local AND Remote)
Always surface spawned workers live so the user can watch them in real time, **both locally and inside headless remote Linux servers without `herdr-app`**:

- **Maximum 4 panes per tab** (tab 1 holds lead on the left + up to 3 workers stacked vertically on the right; 4th+ workers overflow into new tabs with a 2×2 grid, max 4 panes each).
- **Recommended automatic tiling (`session-deck` auto-docking listener):**
  - Simply spawn every worker with `--label herdr.dock=auto` (do **NOT** manually add `herdr.space`/`herdr.tab` labels when `session-deck` is active, or Herdr will adopt them horizontally before the listener arranges them):
    ```sh
    hc run --bg --label herdr.dock=auto --name worker-1 --cwd <repo> ...
    ```
  - The connected Herdr desktop app (`session-deck` tab host) automatically detects new sub-agent workers on **both local and remote machines** within ~200ms and arranges them with official `terminal.keep`:
    - 1st worker → `place: "right"` of the lead pane
    - 2nd–3rd workers → `place: "down"` stacked vertically in the right column
    - 4th+ workers → `place: "tab"` overflow tabs (up to 4 panes in 2×2 per overflow tab)
    - Returns keyboard focus to the user's original pane automatically.
  - To suppress docking for a hidden utility terminal, pass `--label herdr.dock=off`.
- **Fallback (only if the desktop app is NOT using the `session-deck` layout):**
  - Local: call `herdr-app do terminal.keep --terminal <id> --place right` (then `down` / `tab`).
  - Remote without `session-deck`: read `herdr.space` / `herdr.tab` from `hc get "$HC_TERMINAL_ID"` and pass `--keep --label herdr.space=$SPACE --label herdr.tab=$TAB` (or `tb-workers-2` past 4 panes).

### Windows `hc` Spawn Tip
On Windows, if `hc run <template>` fails with `cannot start "sh"`, spawn the native binary directly with `--` argv (e.g. `claude.exe --model opus --effort <level> --permission-mode auto`, `codex.exe --no-daemon -m gpt-6.2-astra -c model_reasoning_effort=<level> -s workspace-write -a never`), inspect startup trust/hook prompts via `hc read` + `hc keys`, and deliver the task via `hc send` (avoid double quotes inside PowerShell native args).

## Workflow

### Step 1: Preflight & Alignment with the User
1. Check `hc templates` and check if `$HC_TERMINAL_ID` is set (if set, pass it to workers as the parent address for `hc send <parent> ...`; if not set, rely on `hc wait` and `hc read`).
2. Before spawning workers, confirm three concrete things with the user (skip lengthy back-and-forth if the user already specified them):
   - **Goal & constraints:** what must improve and what must stay intact.
   - **Objective metric & exact verification command:** e.g. benchmark script, test suite, score evaluator, latency command.
   - **Baseline:** run the verification command once yourself to record the true starting number.

### Step 2: Partition Scope & Dispatch Main Workers
- **Prevent file collisions:** assign disjoint file/directory ownership to each worker operating in the main working tree. Never give two main-tree workers write access to the same files at once.
- Launch workers interactively in background terminals using `--bg` and explicit names:
  ```sh
  hc run --bg --name opus-impl --cwd <repo> opus-worker "Goal: ... Owned files ONLY: src/a.ts, src/b.ts. Verification command: <cmd>. Baseline: <val>. Report back with hc send $HC_TERMINAL_ID when done or blocked."
  hc run --bg --name astra-opt-1 --cwd <repo> astra-opt "Goal: maximize <metric>. Owned files ONLY: src/core/algo.ts. Verification command: <cmd>. Baseline: <val>. Report back with hc send $HC_TERMINAL_ID on major gain or after 2-3 plateaued attempts."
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
   hc run --bg --name moonshot-<slug> --cwd ../wt-moonshot-<slug> astra-moonshot "Baseline: <val>. Main optimizer plateaued at <val2> after trying: <summary>. Ignore micro-tweaks; test a bold structural/algorithmic hypothesis. Exact eval command: <cmd>. Report findings and transferable diff/insights."
   ```

### Step 4: Check-In Loop, Cross-Pollination & Human Reporting
1. **Wait properly:** use `hc wait --children` or `hc wait <name>` (never shell `sleep` loops).
2. **Inspect real outputs:** read worker output with `hc read <name> --lines 80` and double-check claimed numbers.
3. **Cross-pollinate breakthroughs:**
   - If `astra-moonshot` discovers a strong idea or verified gain, inspect its diff (`git -C ../wt-moonshot-<slug> diff`) and either cherry-pick/apply cleanly or instruct `opus-worker` / `astra-opt` via `hc send` to integrate the validated insight into the main line.
   - If a worker drifts off-scope or stalls, steer it with `hc send <name> "..."` or `hc interrupt <name>`.
4. **Report to the user in human-readable form** at each major checkpoint (never dump raw terminal noise):
   - **Scoreboard:** `Baseline -> Current Best` (exact command & numbers)
   - **Active threads:** 1-line status per worker (`opus-*`, `astra-opt-*`, `moonshot-*`)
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
- If the user wants live visibility in the Herdr window, offer to surface a worker with `herdr-app do terminal.keep --terminal <id>` (check `herdr-app --skill`).
