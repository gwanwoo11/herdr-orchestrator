import { View } from "gpui-kit";
import { InputState } from "gpui-base";
import { checking, hc, run, spaces, agents, terminals, focused, window, theme, nextCommand, closeOverlay, props as modProps } from "herdr";
import { engine } from "./remote.js";
import { initTabs, renderTabs } from "./tabs.js";
import { renderDeck } from "./ui.js";

export function argvFor(s, fork) {
  if (s.provider === "claude") return ["claude", "--resume", s.id, ...(fork ? ["--fork-session"] : [])];
  if (s.provider === "codex") return ["codex", "--no-daemon", fork ? "fork" : "resume", s.id];
  if (s.provider === "pi") return ["pi", fork ? "--fork" : "--session", s.id];
  if (s.provider === "opencode") return ["opencode", "--session", s.id, ...(fork ? ["--fork"] : [])];
  return ["agy", "--conversation", s.id];
}

const keyOf = m => m ?? "";

export default class SessionDeck extends View {
  init(_props, cx) {
    const p = { ...modProps(), ..._props };
    this.isTabHost = p.role === "tabs";
    if (this.isTabHost) { initTabs.call(this, cx); return; }
    this.overlay = p.overlay; this.bare = p.bare === true;
    this.mode = "sessions"; this.target = "auto"; this.remotes = [];
    this.provider = "all"; this.query = ""; this.days = "30"; this.scope = "current";
    this.scans = {}; this.loading = {}; this.errors = {};
    this.quotas = {}; this.quotaLoading = {}; this.quotaErrors = {};
    this.selected = null; this.selectedMachine = null; this.preview = null; this.previewError = ""; this.previewLoading = false;
    this.previewGen = 0; this.generation = 0; this.width = 400; this.shownKey = undefined;
    this.activitySig = ""; this.activityGen = 0;
    this.handle = cx.focus_handle();
    this.search = InputState.new({ placeholder: "Search title, project, model, ID…" });
    this.search.on("change", (_e, cx) => {
      this.query = this.search.value();
      cx.notify();
    });
    if (checking()) return;
    cx.timer.every(12000, cx => {
      if (window()?.visible === false || this.busy()) return;
      this.reload(cx, true, true);
    });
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

  scanArgs() { return ["scan", "--days", this.days, "--limit", "300", "--provider", "all", "--query", ""]; }
  /** Scans every machine in view whose result is missing or stale (silent keeps existing list steady). */
  reload(cx, force = false, silent = false) {
    const sig = JSON.stringify(this.scanArgs());
    for (const m of this.usageMachines()) {
      const key = keyOf(m);
      if (force || (this.scans[key]?.sig !== sig && this.loading[key] !== sig)) this.scanOne(m, cx, silent);
    }
    if (this.mode === "usage" && !silent) this.loadQuota(this.machine(), cx, force);
    if (!silent) cx.notify();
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
  scanOne(m, cx, silent = false) {
    if (checking()) return;
    const key = keyOf(m), args = this.scanArgs(), sig = JSON.stringify(args);
    if (this.loading[key] === sig) return;
    this.loading[key] = sig;
    if (!silent) this.errors[key] = "";
    cx.spawn(async cx => {
      try {
        const out = await engine(m, args);
        if (this.loading[key] === sig) {
          this.scans[key] = { ...out, sig };
          this.errors[key] = "";
          if (this.mode === "sessions" && key === keyOf(this.machine()) && out.sessions?.length) {
            if (this.selected) {
              const updated = out.sessions.find(s => s.id === this.selected.id && s.provider === this.selected.provider);
              if (updated && updated.updatedAt !== this.selected.updatedAt) {
                this.selected = updated;
                this.refreshPreview(updated, m, cx);
              }
            } else if (this.width >= 700) {
              this.choose(out.sessions[0], cx);
            }
          }
        }
      }
      catch (e) { if (this.loading[key] === sig && !silent) this.errors[key] = String(e?.message ?? e).slice(0, 400); }
      finally { if (this.loading[key] === sig) delete this.loading[key]; cx.notify(); }
    });
  }
  set(cx, patch) {
    const needScan = ("target" in patch && patch.target !== this.target) ||
      ("days" in patch && patch.days !== this.days) ||
      ("mode" in patch && patch.mode !== this.mode) ||
      ("scope" in patch && patch.scope !== this.scope);
    if ("target" in patch && patch.target !== this.target) this.selected = null;
    Object.assign(this, patch);
    if (needScan) this.reload(cx);
    else cx.notify();
  }

  refreshPreview(s, m, cx) {
    const g = ++this.previewGen;
    cx.spawn(async cx => {
      try { const r = await engine(m, ["preview", "--provider", s.provider, "--path", s.path, "--limit", "40"]); if (g === this.previewGen) this.preview = r; }
      catch (_) {}
      finally { cx.notify(); }
    });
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
    } else if (!checking()) {
      // Quietly refresh soon after agents finish a turn or new terminals appear.
      const sig = terminals().length + "|" + agents().map(a => a.address + ":" + a.status).join(",");
      if (sig !== this.activitySig) {
        const hadPrev = this.activitySig !== "";
        this.activitySig = sig;
        if (hadPrev && window()?.visible !== false) {
          const g = ++this.activityGen;
          cx.timer.after(1500, cx => { if (g === this.activityGen && window()?.visible !== false) this.reload(cx, true, true); });
        }
      }
    }
    return renderDeck(this, cx, theme());
  }
}
