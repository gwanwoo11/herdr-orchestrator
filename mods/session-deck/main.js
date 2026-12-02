import { View } from "gpui-kit";
import { InputState } from "gpui-base";
import { checking, hc, run, spaces, focused, theme, nextCommand, closeOverlay, props as modProps } from "herdr";
import { engine } from "./remote.js";
import { initTabs, renderTabs } from "./tabs.js";
import { renderDeck } from "./ui.js";

export function argvFor(s, fork) {
  if (s.provider === "claude") return ["claude", "--resume", s.id, ...(fork ? ["--fork-session"] : [])];
  if (s.provider === "codex") return ["codex", "--no-daemon", fork ? "fork" : "resume", s.id];
  return ["agy", "--conversation", s.id];
}

const keyOf = m => m ?? "";

export default class SessionDeck extends View {
  init(_props, cx) {
    const p = { ...modProps(), ..._props };
    this.isTabHost = p.role === "tabs";
    if (this.isTabHost) { initTabs.call(this); return; }
    this.overlay = p.overlay;
    this.mode = "sessions"; this.target = "auto"; this.remotes = [];
    this.provider = "all"; this.query = ""; this.days = "30"; this.scope = "current";
    this.scans = {}; this.loading = {}; this.errors = {};
    this.quotas = {}; this.quotaLoading = {}; this.quotaErrors = {};
    this.selected = null; this.selectedMachine = null; this.preview = null; this.previewError = ""; this.previewLoading = false;
    this.previewGen = 0; this.generation = 0; this.width = 400; this.shownKey = undefined;
    this.handle = cx.focus_handle();
    this.search = InputState.new({ placeholder: "Search title, project, model, ID…" });
    this.search.on("change", (_e, cx) => {
      this.query = this.search.value();
      const g = ++this.generation;
      cx.timer.after(250, cx => { if (g === this.generation) this.reload(cx); });
    });
    if (checking()) return;
    cx.spawn(async cx => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) this.remotes = (JSON.parse(r.stdout).machines ?? []).filter(m => !m.temporary).map(m => m.name);
      } catch (_) {}
      if (this.mode === "usage" && this.scope === "all") this.reload(cx); else cx.notify();
    });
    cx.spawn(async cx => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus" || c?.name === "focus") this.search.focus();
        cx.notify();
      }
    });
  }

  /** The machine to browse: the pinned one, or (Auto) the focused space's. null = this computer. */
  machine() {
    if (this.target !== "auto") return this.target || null;
    const s = spaces().find(s => s.id === focused()?.space) ?? spaces().find(s => s.active);
    return s?.machine ?? null;
  }
  usageMachines() { return this.mode === "usage" && this.scope === "all" ? [null, ...this.remotes] : [this.machine()]; }
  busy() { return Object.keys(this.loading).length > 0; }

  scanArgs() { return ["scan", "--days", this.days, "--limit", "150", "--provider", this.provider, "--query", this.query]; }
  /** Scans every machine in view whose result is missing or was made with other filters (all of them when forced). */
  reload(cx, force = false) {
    const sig = JSON.stringify(this.scanArgs());
    for (const m of this.usageMachines()) {
      const key = keyOf(m);
      if (force || (this.scans[key]?.sig !== sig && this.loading[key] !== sig)) this.scanOne(m, cx);
    }
    if (this.mode === "usage") this.loadQuota(this.machine(), cx, force);
    cx.notify();
  }
  loadQuota(m, cx, force = false) {
    if (checking()) return;
    const key = keyOf(m);
    const prev = this.quotas[key];
    const fresh = prev && (Date.now() - (prev._at || 0)) < 5 * 60 * 1000;
    if (!force && (fresh || this.quotaLoading[key])) return;
    this.quotaLoading[key] = true; this.quotaErrors[key] = "";
    cx.notify();
    cx.spawn(async cx => {
      try {
        const out = await engine(m, ["quota"], 30000);
        this.quotas[key] = { ...out, _at: Date.now() };
      } catch (e) {
        this.quotaErrors[key] = String(e?.message ?? e).slice(0, 300);
      } finally {
        delete this.quotaLoading[key];
        cx.notify();
      }
    });
  }
  scanOne(m, cx) {
    if (checking()) return;
    const key = keyOf(m), args = this.scanArgs(), sig = JSON.stringify(args);
    this.loading[key] = sig; this.errors[key] = "";
    cx.spawn(async cx => {
      try {
        const out = await engine(m, args);
        if (this.loading[key] === sig) {
          this.scans[key] = { ...out, sig };
          if (this.mode === "sessions" && this.width >= 700 && !this.selected && key === keyOf(this.machine()) && out.sessions?.length) {
            this.choose(out.sessions[0], cx);
          }
        }
      }
      catch (e) { if (this.loading[key] === sig) this.errors[key] = String(e?.message ?? e).slice(0, 400); }
      finally { if (this.loading[key] === sig) delete this.loading[key]; cx.notify(); }
    });
  }
  set(cx, patch) {
    if ("target" in patch && patch.target !== this.target) this.selected = null;
    Object.assign(this, patch);
    this.reload(cx);
  }

  choose(s, cx) {
    this.selected = s; this.selectedMachine = this.machine();
    this.preview = null; this.previewError = ""; this.previewLoading = true;
    const g = ++this.previewGen, m = this.selectedMachine;
    cx.notify();
    cx.spawn(async cx => {
      try { const r = await engine(m, ["preview", "--provider", s.provider, "--path", s.path, "--limit", "40"]); if (g === this.previewGen) this.preview = r; }
      catch (e) { if (g === this.previewGen) this.previewError = String(e?.message ?? e).slice(0, 400); }
      finally { if (g === this.previewGen) this.previewLoading = false; cx.notify(); }
    });
  }

  focusedSpace() { return spaces().find(s => s.id === focused()?.space) ?? null; }
  canSplit() { const f = this.focusedSpace(); return !!f && keyOf(f.machine) === keyOf(this.selectedMachine); }

  launch(how, cx) {
    const s = this.selected; if (!s) return;
    const m = this.selectedMachine, argv = argvFor(s, how === "fork"), folder = s.cwd || undefined;
    const name = (how === "fork" ? "Fork · " : "") + String(s.title || s.id).slice(0, 48);
    if (how === "split") run("terminal.open", { argv, folder, place: "right" });
    else {
      const f = this.focusedSpace();
      const space = f && keyOf(f.machine) === keyOf(m) ? f : spaces().find(sp => keyOf(sp.machine) === keyOf(m));
      if (space) run("tab.new", { space: space.id, name, folder, argv });
      else run("space.new", { machine: m || undefined, name, folder, argv });
    }
    if (this.overlay) closeOverlay(this.overlay);
    cx.notify();
  }

  key(e, cx) {
    if (e.key === "escape") {
      if (this.selected) { this.selected = null; cx.notify(); }
      else if (this.overlay) closeOverlay(this.overlay);
      cx.stop_propagation();
    } else if (e.key === "f5") { this.reload(cx, true); cx.stop_propagation(); }
  }

  render(cx) {
    if (this.isTabHost) return renderTabs.call(this, cx);
    const key = keyOf(this.machine());
    if (key !== this.shownKey) {
      this.shownKey = key; this.selected = null;
      cx.spawn(async cx => this.reload(cx));
    }
    return renderDeck(this, cx, theme());
  }
}
