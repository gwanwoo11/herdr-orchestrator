// "Ask agent": put what you're looking at into the terminal you last used, as
// plain text an agent reads as context — the file, the page or cell, and a
// picture of the page it can open. Pasted (not submitted), so you type the
// request after it. A terminal on another machine gets the picture there
// first (hc put), since it can't read this computer's files.
import { focused, hc, panes, run as command, spaces } from "herdr";

// The last terminal that had focus: { pane, terminal, on }.
export function trackTerminal(state) {
  const f = focused();
  if (!f?.pane || !f.terminal) return;
  const pane = panes().find((p) => p.pane === f.pane);
  if (!pane?.terminal) return;
  const space = spaces().find((s) => s.active);
  state.terminal = { pane: f.pane, terminal: f.terminal, on: space?.machine ?? null };
}

async function placeFor(target, path) {
  if (!target.on) return path;
  const r = await hc(["put", "--json", target.terminal, path]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "").trim() || "Could not send the picture to that machine");
  return JSON.parse(r.stdout).path;
}

// lines: text lines; picture: { path, what } — a local PNG of the page, or null; after: lines after it.
export async function sendToAgent(target, lines, picture, cx, after = []) {
  if (!target) throw new Error("Click the terminal you want to send to first");
  const out = [...lines];
  if (picture) out.push(`picture of this ${picture.what} (already rendered, open it to see it): ${await placeFor(target, picture.path)}`);
  out.push(...after);
  cx.write_to_clipboard(out.join("\n") + "\n");
  command("pane.focus", { pane: target.pane });
  command("terminal.paste");
}

export function where(source) {
  return source.on ? `on machine "${source.on}"` : "on this computer";
}
