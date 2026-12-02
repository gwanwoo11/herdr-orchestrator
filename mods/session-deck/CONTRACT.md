# Session Deck (`session-deck`) Interface Contract

`session-deck` is a zero-dependency Herdr desktop app mod replacing `session-hub` with:
1. **Local + Remote (`space.machine`) session browsing, preview, one-click Continue & Fork** for **Antigravity (`agy`)**, **Claude Code (`claude`)**, and **Codex (`codex`)**.
2. **Automatic Token & Cost Usage Aggregation** across all 3 providers (by provider, by model, and by day).

---

## Ownership Split (Strictly Non-Overlapping)
- **`astra-opt` owns:**
  - `mods/session-deck/engine.mjs`
  - `tests/session-deck-engine.test.mjs`
- **`opus-worker` owns:**
  - `mods/session-deck/mod.json`
  - `mods/session-deck/tabs.js`
  - `mods/session-deck/remote.js`
  - `mods/session-deck/ui.js`
  - `mods/session-deck/main.js`

---

## Engine CLI Contract (`node engine.mjs <subcommand> [flags]`)

Must run on **Node 20+** (Windows, macOS, Linux) with **zero external npm packages** (built-in `node:*` modules only; use optional `node:sqlite` with graceful JSONL fallback if unavailable). Always print a single valid JSON object to `stdout` and exit 0 on success.

### 1. `scan`
```sh
node engine.mjs scan --days 30 --limit 150 --provider all --query ""
```
Flags:
- `--days <number|all>`: Usage window filter (`7`, `30`, `all`; default `30`). Sessions list returns up to `--limit` newest sessions (sorted by `updatedAt` desc), while `usage` aggregates events/sessions inside the `--days` window (or all if `all`).
- `--limit <number>`: Max sessions returned (default `150`).
- `--provider <all|agy|claude|codex>`: Optional provider filter for `sessions` (usage still computes all providers for the window so switching tabs/cards is instant).
- `--query <string>`: Optional case-insensitive substring filter over `title`, `cwd`, `project`, `id`, `model`.

Output JSON:
```json
{
  "ok": true,
  "generatedAt": "2026-12-02T07:50:00.000Z",
  "hostname": "machine-name",
  "platform": "win32",
  "scanMs": 180,
  "sessions": [
    {
      "id": "uuid-or-id",
      "provider": "agy | claude | codex",
      "title": "Human readable session title",
      "cwd": "C:\\Users\\... or /home/...",
      "project": "herdr_setup",
      "model": "gemini-4-neon-high",
      "updatedAt": "2026-12-02T07:45:00.000Z",
      "createdAt": "2026-12-02T06:34:24.000Z",
      "turns": 12,
      "path": "/abs/path/to/transcript.jsonl",
      "tokens": {
        "input": 12000,
        "output": 3400,
        "cacheRead": 45000,
        "cacheWrite": 10000,
        "reasoning": 500,
        "total": 70400
      },
      "costUsd": 0.42,
      "canResume": true,
      "canFork": true
    }
  ],
  "usage": {
    "days": "30",
    "totals": {
      "sessions": 120,
      "input": 1000000,
      "output": 200000,
      "cacheRead": 5000000,
      "cacheWrite": 400000,
      "reasoning": 50000,
      "total": 6600000,
      "costUsd": 14.25
    },
    "byProvider": {
      "agy":    { "sessions": 10, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0, "total": 0, "costUsd": 0 },
      "claude": { "sessions": 47, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0, "total": 0, "costUsd": 0 },
      "codex":  { "sessions": 63, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0, "total": 0, "costUsd": 0 }
    },
    "byModel": [
      { "provider": "claude", "model": "claude-opus-5-5", "sessions": 30, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "reasoning": 0, "total": 0, "costUsd": 0 }
    ],
    "byDay": [
      { "day": "2026-12-02", "agy": 120000, "claude": 350000, "codex": 800000, "total": 1270000, "costUsd": 2.4 }
    ]
  },
  "warnings": []
}
```

### 2. `preview`
```sh
node engine.mjs preview --provider <agy|claude|codex> --path "<abs-path>" --limit 40
```
Output JSON:
```json
{
  "ok": true,
  "provider": "claude",
  "messages": [
    { "role": "user | assistant", "text": "...", "ts": "2026-12-02T07:00:00Z", "model": "claude-opus-5-5" }
  ],
  "truncated": false
}
```

---

## Provider Parsing Requirements (`engine.mjs`)

1. **Antigravity (`agy`)**:
   - Base dir: `process.env.AGY_HOME || path.join(os.homedir(), ".gemini", "antigravity-cli")`.
   - Metadata from `conversation_summaries.db` (if readable via `node:sqlite` `DatabaseSync` read-only, skipping rows where `parent_conversation_id` is non-empty so sub-agents are excluded). Decode `workspace_uris` JSON array (`file:///c%3A/...` -> `C:\...` on Windows, `/home/...` on POSIX).
   - Scan `brain/<conversation_id>/.system_generated/logs/transcript.jsonl`:
     - `type === "USER_INPUT"`: extract text inside `<USER_REQUEST>...</USER_REQUEST>` (fallback to cleaned content) for title & preview.
     - `type === "PLANNER_RESPONSE"`: sum `input_tokens`, `cache_read_tokens`, `output_tokens` (and record `model`, `created_at`, `content` for preview).
   - `canResume: true`, `canFork: false`.
   - Resume argv: `["agy", "--conversation", id]`.

2. **Claude Code (`claude`)**:
   - Base dir: `process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude")`.
   - Scan `projects/*/*.jsonl` (skip nested `subagents/`).
   - **CRITICAL deduplication:** Claude JSONL emits multiple rows for the same `message.id` (or `requestId`). Deduplicate assistant usage by `message.id` (keeping the last/max usage per `message.id`) so tokens are never double-counted!
   - Usage fields on `entry.message.usage`: `input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, `output_tokens_details?.thinking_tokens`.
   - Title: `summary` / `customTitle` if present, else first clean `user` prompt line (skip XML `<system-reminder>` / `<command-...>` / internal wrappers).
   - `canResume: true`, `canFork: true`.
   - Resume argv: `["claude", "--resume", id]`; Fork argv: `["claude", "--resume", id, "--fork-session"]`.

3. **Codex (`codex`)**:
   - Base dir: `process.env.CODEX_HOME || path.join(os.homedir(), ".codex")`.
   - Scan `sessions/**/rollout-*.jsonl` (skip `.zst` gracefully if unsupported, or read `.jsonl` fast).
   - Read `session_meta` (`payload.id`, `payload.cwd`, `payload.timestamp`), `turn_context` (`payload.model`), `event_msg` (`payload.type === "token_count"`): use the **last** `payload.info.total_token_usage` (`input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`, `reasoning_output_tokens`, `total_tokens`).
   - Also check `session_index.jsonl` if present for session titles, else first user prompt (`response_item` with `role === "user"` or `event_msg` `user_message`).
   - `canResume: true`, `canFork: true`.
   - **CRITICAL:** Resume argv MUST include `--no-daemon`: `["codex", "--no-daemon", "resume", id]`; Fork argv: `["codex", "--no-daemon", "fork", id]`.

4. **Performance & Caching**:
   - Cache per-file parsed stats (`mtimeMs`, `size`, extracted metadata + usage) in `path.join(os.tmpdir(), "herdr-session-deck-cache-v1.json")` (or `~/.cache/herdr-session-deck/cache-v1.json`) so repeated scans across 1,700+ Codex rollouts complete in **< 300ms**!
   - First cold scan on 1,700+ files should stream/chunk efficiently (e.g. for Codex, read head 16KB for `session_meta` + first prompt, and tail 64KB for the last `token_count` and `turn_context`!). That keeps even cold scan **< 1.5s**!

5. **Estimated Cost (`costUsd`)**:
   - Provide clean, transparent approximate USD/1M-token table by model family (Claude Opus / Sonnet / Haiku, GPT-6.x Astra/Sol/Terra / o3/o4, Gemini 4 Neon / Flash / Pro) with cache-read discounts, clearly labeled as `est.` in UI.

---

## Herdr Mod Requirements (`opus-worker`)

- Must pass `herdr-app check` with zero errors.
- Guard `init()` side effects with `if (checking()) return;` imported from `"herdr"`.
- Never store `cx` across callbacks; never use `setTimeout`/`setInterval`; use `theme()` colors; use native `.spin(900)` for loading spinners.
- **Role support:**
  - `props().role === "tabs"`: render the standard Herdr tab bar with `Files`, `Changes`, and **`Sessions`** panel toggle buttons (targeting `panel-body` child with `mod: "session-deck"`).
  - Default (docked panel or overlay `ctrl-shift-h`):
    - **Header bar:** Machine selector pills (`Local` + every non-temporary remote machine from `machines()`, plus an `"Auto"` follow-focused-space option or clear active indicator), Refresh button, and Mode switch (`Sessions` | `Usage`).
    - **Sessions view:**
      - Search input + Provider filter pills (`All`, `Antigravity`, `Claude`, `Codex`)
      - Left/top scrollable conversation list grouped or cleanly tagged with provider badge, title, project name, relative time, model badge, and token count
      - Detail preview pane showing conversation turns (user/assistant bubbles), metadata (`id`, `cwd`, `model`, tokens, est. cost), and **one-click action buttons**:
        - **Continue** (`tab.new` on the target space/machine with `folder: session.cwd` and provider resume argv; if target space is on a different machine, find/select a space on that machine automatically or pass `space` on that machine!)
        - **Split** (`pane.split` right when on matching machine)
        - **Fork** (for Claude & Codex)
        - **Copy ID** (`cx.write_to_clipboard(session.id)`)
    - **Usage view:**
      - Period filter (`7d`, `30d`, `All`) + Machine scope (`Current` or `All Machines` combined!)
      - KPI summary cards: Total Tokens, Est. Cost, Total Sessions, Cache Hit Ratio
      - **By Provider** breakdown cards (Antigravity / Claude / Codex) with proportional horizontal progress bars
      - **By Model** sorted table/bars
      - **Daily Activity** horizontal bar chart (last 14 days, stacked/colored by provider)
- **Remote Execution (`remote.js`)**:
  - For local machine (`machine == null`): run `exec("node", [appHome() + "/mods/session-deck/engine.mjs", ...args], { timeout: 30000 })`.
  - For remote machine (`machine != null`): sync `engine.mjs` content (from `readTextFile(appHome() + "/mods/session-deck/engine.mjs")`) once per hash into remote `~/.cache/herdr-session-deck/engine.mjs` via `exec("sh", ["-c", ...], { on: machine })` (base64 or heredoc safe), then execute using a shell wrapper that finds `node` on `PATH` or `~/.nvm/versions/node/*/bin/node`!
