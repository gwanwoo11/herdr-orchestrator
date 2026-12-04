import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const guard = fileURLToPath(new URL("../hooks/claude-herdr-guard.mjs", import.meta.url));

function runGuard(payload, env = {}) {
  const res = spawnSync(process.execPath, [guard], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, HC_TERMINAL_ID: "", HERDR_ALLOW_INTERNAL_AGENT: "", ...env },
  });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim() ? JSON.parse(res.stdout) : null;
}

test("allows everything when not inside Herdr (HC_TERMINAL_ID unset)", () => {
  assert.equal(runGuard({ tool_name: "Agent", tool_input: { subagent_type: "ripple:auto" } }), null);
  assert.equal(runGuard({ tool_name: "Bash", tool_input: { command: "pytest", run_in_background: true } }), null);
});

test("denies Agent/Task and Bash run_in_background inside Herdr, allows foreground Bash", () => {
  const inHerdr = { HC_TERMINAL_ID: "t4" };
  const agentRes = runGuard({ tool_name: "Agent", tool_input: { subagent_type: "ripple:auto" } }, inHerdr);
  assert.equal(agentRes?.hookSpecificOutput?.permissionDecision, "deny");
  assert.match(agentRes.hookSpecificOutput.permissionDecisionReason, /herdr\.dock=auto/);
  assert.match(agentRes.hookSpecificOutput.permissionDecisionReason, /ripple:auto/);

  const bgBashRes = runGuard({ tool_name: "Bash", tool_input: { command: "pytest", run_in_background: true } }, inHerdr);
  assert.equal(bgBashRes?.hookSpecificOutput?.permissionDecision, "deny");
  assert.match(bgBashRes.hookSpecificOutput.permissionDecisionReason, /run_in_background=true/);

  const fgBashRes = runGuard({ tool_name: "Bash", tool_input: { command: "hc templates" } }, inHerdr);
  assert.equal(fgBashRes, null);
});

test("respects HERDR_ALLOW_INTERNAL_AGENT=1 escape hatch", () => {
  const res = runGuard({ tool_name: "Agent", tool_input: { subagent_type: "ripple:auto" } },
    { HC_TERMINAL_ID: "t4", HERDR_ALLOW_INTERNAL_AGENT: "1" });
  assert.equal(res, null);
});
