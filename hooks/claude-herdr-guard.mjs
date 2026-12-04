#!/usr/bin/env node
// Claude Code PreToolUse guard: when running inside Herdr ($HC_TERMINAL_ID is set),
// blocks hidden internal sub-agents (Agent / Task / ripple:auto) and hidden background
// Bash jobs (run_in_background: true) so Claude uses visible `hc` terminals instead.
// Set HERDR_ALLOW_INTERNAL_AGENT=1 to bypass for a session.
import fs from "node:fs";

if (!process.env.HC_TERMINAL_ID || process.env.HERDR_ALLOW_INTERNAL_AGENT === "1") {
  process.exit(0);
}

let raw = "";
try { raw = fs.readFileSync(0, "utf8"); } catch { process.exit(0); }
let data;
try { data = JSON.parse(raw || "{}"); } catch { process.exit(0); }

const tool = String(data.tool_name || "");
const input = data.tool_input && typeof data.tool_input === "object" ? data.tool_input : {};
const tid = process.env.HC_TERMINAL_ID;

function deny(reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  }) + "\n");
  process.exit(0);
}

if (tool === "Agent" || tool === "Task") {
  const sub = input.subagent_type ? ` (${input.subagent_type})` : "";
  deny(
    `You are running inside Herdr (HC_TERMINAL_ID=${tid}). Do NOT use internal/backgrounded ${tool}${sub} routing. ` +
    `Spawn a visible Herdr worker via Bash instead:\n` +
    `  hc run --bg --label herdr.dock=auto --name <worker-name> --cwd <dir> <opus-worker|astra-opt|astra-moonshot|neon-worker> "<concise English task; report back with hc send ${tid}>"\n` +
    `Do NOT pass --keep, --label herdr.space=..., or --label herdr.tab=... (herdr.dock=auto tiles panes vertically). ` +
    `Run \`hc templates\` / \`hc --skill\` if unsure, then monitor with \`hc wait --children\` or \`hc read <name>\`.`
  );
}

if (tool === "Bash" && input.run_in_background === true) {
  deny(
    `You are running inside Herdr (HC_TERMINAL_ID=${tid}). Do NOT use Bash with run_in_background=true. ` +
    `Run background tests, builds, or servers in a visible Herdr terminal via \`hc\` instead:\n` +
    `  hc run --bg --label herdr.dock=auto --name <task-name> --cwd <dir> -- <command...>\n` +
    `Then check progress with \`hc wait <name>\` or \`hc read <name>\`.`
  );
}

process.exit(0);
