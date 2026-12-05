// docview: a files panel that shows documents as pages. It follows the focused
// terminal's folder and machine, or stays on props.folder / props.file when
// opened as a pane: pane.split {direction:"right", mod:"docview", props:{file:"report.hwp"}}.
// A preview belongs to its file, not to the focus: moving focus while a file
// loads changes the tree, never the preview.
import { View, div, svg } from "gpui-kit";
import { Editor, EditorState, ScrollHandle, TextView, h_flex, v_flex } from "gpui-base";
import { checking, focused, nextCommand, notify, panes, props, settings, spaces, theme, watchFolder } from "herdr";
import { sendToAgent, trackTerminal, where } from "./agent.js";
import { RHWP_URL } from "./convert.js";
import { baseName, extension, isAbsolute, join, listFolder, localCopy, openLocal, saveToDownloads, statFile } from "./files.js";
import { cachedPageSync, loadPreview, pageOf, pagesOf, thumbsOf } from "./preview.js";
import { address } from "./sheet.js";
import { SheetView } from "./sheetview.js";
import { placement, renderStrip } from "./strip.js";
import { pageText } from "./render.js";

const SLIDES = new Set(["ppt", "pptx", "pptm", "pps", "ppsx", "odp", "key"]);
import { Viewer } from "./viewer.js";

const MAX_ROWS = 3000;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", yml: "yaml", jsonc: "json", svelte: "html", vue: "html", htm: "html", md: "markdown" };
let copies = 0;

// Where the focused terminal is, or null while a mod pane (this one, say) has focus.
function here() {
  const f = focused();
  const space = spaces().find((s) => s.active);
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  if (pane && !pane.terminal) return null;
  return { on: space?.machine ?? null, cwd: pane?.cwd || f?.cwd || space?.folder || null };
}

function ownProps() {
  let p = props();
  if (typeof p === "string") { try { p = JSON.parse(p); } catch { p = null; } }
  return p && typeof p === "object" ? p : {};
}

function mb(n) {
  return (Number(n) / 1e6).toFixed(1);
}

function bytes(n) {
  if (!Number.isFinite(n)) return "";
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1e3).toFixed(n < 1e4 ? 1 : 0)} KB`;
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
  return `${(n / 1e9).toFixed(1)} GB`;
}

export default class DocView extends View {
  init(_props, cx) {
    const p = ownProps();
    this.fixed = Boolean(p.file || p.folder);
    this.viewer = new Viewer(copies++);
    this.viewer.onFlip = (direction, cx) => this.turn(direction, cx);
    this.strip = { box: null, key: null, thumbs: null, scroll: ScrollHandle.new(), go: (page, cx) => this.go(page, cx) };
    this.focus = cx.focus_handle();
    this.sheet = new SheetView();
    this.agent = { terminal: null };
    this.saved = new Map();
    this.tree = new Map();
    this.open = new Set();
    this.preview = { state: "idle" };
    this.file = null;
    this.token = 0;
    this.rootToken = 0;
    const at = here() ?? { on: null, cwd: null };
    const on = p.on !== undefined ? p.on : at.on;
    const parent = (path) => path.replace(/[\\/][^\\/]*$/, "") || path;
    const root = p.folder ? (isAbsolute(p.folder) ? p.folder : join(at.cwd, p.folder))
      : p.file && isAbsolute(p.file) ? parent(p.file) : at.cwd;
    if (checking()) return;
    this.initialRoot = { on, root };
    // Opened from the first render: tasks started there redraw this copy.
    if (p.file) this.pending = isAbsolute(p.file) ? p.file : join(root, p.file);
    cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) === "focus") this.focus.focus();
        cx.notify();
      }
    });
  }

  close() {
    this.watching?.cancel();
    this.code?.release();
    this.strip.scroll.release();
    this.sheet.release();
  }

  // ---- the tree ----

  setRoot(on, root, cx) {
    if (this.on === on && this.root === root && this.tree.size) return;
    this.on = on;
    this.root = root;
    this.rootToken++;
    this.tree.clear();
    this.open.clear();
    this.watching?.cancel();
    if (!root) return;
    this.load(root, cx);
    if (!on) this.watch(root, cx);
  }

  load(path, cx) {
    const token = this.rootToken;
    if (!this.tree.get(path)?.items) this.tree.set(path, { loading: true });
    cx.spawn(async (cx) => {
      let next;
      try { next = { items: await listFolder(this.on, path) }; }
      catch (error) { next = { error: error?.message || String(error) }; }
      if (token !== this.rootToken) return;
      this.tree.set(path, next);
      cx.notify();
    });
  }

  reload(cx) {
    if (!this.root) return;
    this.load(this.root, cx);
    for (const path of this.open) this.load(path, cx);
  }

  watch(root, cx) {
    const token = this.rootToken;
    cx.spawn(async (cx) => {
      while (token === this.rootToken) {
        this.watching = watchFolder(root);
        const changed = await this.watching;
        if (token !== this.rootToken || !changed?.length) continue;
        this.reload(cx);
      }
    });
  }

  toggle(path, cx) {
    if (this.open.has(path)) this.open.delete(path);
    else {
      this.open.add(path);
      this.load(path, cx);
    }
    cx.notify();
  }

  rows(path, depth, out, t) {
    const node = this.tree.get(path);
    if (!node || out.length >= MAX_ROWS) return out;
    if (node.loading) out.push(div().pl(10 + depth * 16).py(4).text_size(12).text_color(t.dim).child("Loading…"));
    if (node.error) out.push(div().pl(10 + depth * 16).py(4).text_size(12).text_color(t.dim).child(node.error));
    for (const item of node.items ?? []) {
      if (out.length >= MAX_ROWS) break;
      const full = join(path, item.name);
      const open = item.dir && this.open.has(full);
      const current = !item.dir && this.file?.path === full;
      out.push(h_flex().id(`row:${full}`).h(26).pl(6 + depth * 16).pr(8).gap(6).items_center().rounded(5).cursor_pointer()
        .when(current, (el) => el.bg(t.selected))
        .when(!current, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => {
          if (item.dir) this.toggle(full, cx);
          else { this.showFile(full, cx); cx.notify(); }
        })
        .child(div().w(12).flex_none().text_color(t.dim).when(item.dir, (el) => el.child(svg(`mods/docview/${open ? "chevron-down" : "chevron-right"}.svg`).w(12).h(12))))
        .child(svg(`mods/docview/${item.dir ? "folder" : "file"}.svg`).w(14).h(14).flex_none().text_color(item.dir ? t.muted : t.dim))
        .child(div().flex_1().min_w(0).truncate().child(item.name)));
      if (open) this.rows(full, depth + 1, out, t);
    }
    return out;
  }

  // ---- a file ----

  // restore: { page, sheet } to come back to (switching back to a space).
  showFile(path, cx, on = this.on, restore = null) {
    const source = { on, path };
    this.file = source;
    this.restore = restore;
    const token = ++this.token;
    this.status = null;
    this.code?.release();
    this.code = null;
    if (!this.pictured()) this.preview = { state: "loading" };
    const alive = () => this.token === token;
    cx.spawn(async (cx) => {
      await loadPreview(source, { alive, update: (next) => this.apply(next, alive, cx) });
    });
  }

  pictured() {
    return this.preview.state === "ready" && (this.preview.kind === "pages" || this.preview.kind === "image");
  }

  // Runs inside the loading task (update is awaited there): a task spawned from
  // it would outlive it, and its cx.notify() would not redraw this copy.
  async apply(next, alive, cx) {
    if (!alive()) return;
    if (next.state === "loading" && this.pictured()) {
      this.status = next.total ? `${next.label} ${mb(next.got)} / ${mb(next.total)} MB` : next.label ? `${next.label}…` : null;
      cx.notify();
      return;
    }
    if (next.state === "ready" && (next.kind === "pages" || next.kind === "image")) {
      try {
        if (!(await this.viewer.show({ path: next.path, ext: next.kind === "pages" ? "png" : next.ext, width: next.width, height: next.height }, cx, alive))) return;
        this.preview = next;
        this.status = null;
        cx.notify();
        const page = this.restore?.page;
        this.restore = null;
        if (next.kind === "pages") {
          if (page > 1 && page <= next.pages) await this.drawRequestedPages(this.selectPage(page), cx);
          if (alive()) await this.thumbs(next, cx);
        }
      } catch (error) {
        if (alive()) this.preview = { state: "error", message: error?.message || "No preview" };
        cx.notify();
      }
      return;
    }
    if (next.state === "ready" && next.kind === "text") {
      this.code?.release();
      const t = theme(), ext = extension(this.file.path);
      this.code = EditorState.new({
        language: LANG[ext] || ext || "txt", readonly: true, value: next.text, font_family: settings().font_family, font_size: 12,
        syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
      });
    }
    if (next.state === "ready" && next.kind === "sheet") {
      this.sheet.top();
      this.table = null;
      if (this.restore?.sheet > 0 && this.restore.sheet < next.sheets.length) next = { ...next, sheet: this.restore.sheet };
      this.restore = null;
    }
    this.preview = next;
    this.status = null;
    cx.notify();
  }

  back(cx) {
    this.token++;
    this.table = null;
    this.file = null;
    this.preview = { state: "idle" };
    this.status = null;
    this.code?.release();
    this.code = null;
    cx.notify();
  }

  // ---- pages ----

  async thumbs(preview, cx) {
    if (!(preview.pages > 1) || this.strip.key === preview.key) return;
    const key = (this.strip.key = preview.key);
    this.strip.thumbs = null;
    const list = await thumbsOf(preview).catch(() => null);
    if (this.strip.key !== key) return;
    this.strip.thumbs = list;
    this.strip.scroll.scroll_to_item(Math.max(0, (this.targetPage() ?? 1) - 1));
    cx.notify();
  }

  currentNavigation() {
    const nav = this.navigation;
    return nav && nav.token === this.token && nav.key === this.preview.key && this.preview.kind === "pages" ? nav : null;
  }

  targetPage() {
    return this.currentNavigation()?.page ?? this.preview.page;
  }

  selectPage(page) {
    const nav = this.currentNavigation() ?? { token: this.token, key: this.preview.key };
    nav.page = page;
    this.navigation = nav;
    this.strip.scroll.scroll_to_item(page - 1);
    return nav;
  }

  turn(direction, cx) {
    this.go((this.targetPage() ?? 1) + direction, cx);
  }

  go(page, cx) {
    const preview = this.preview;
    if (preview.state !== "ready" || preview.kind !== "pages") return;
    if (page < 1 || page > preview.pages || page === this.targetPage()) return;
    const running = this.currentNavigation();
    // Instant 0ms swap for already-rendered & decoded pages — avoids any blurry thumbnail flash.
    if (!running) {
      const cached = cachedPageSync(preview.pdf, preview.key, page, preview.pages);
      if (cached && this.viewer?.showSyncIfReady({ path: cached.path, ext: "png", width: cached.width, height: cached.height })) {
        this.preview = { ...preview, ...cached };
        this.strip.scroll.scroll_to_item(page - 1);
        cx.notify();
        return;
      }
    }
    const nav = this.selectPage(page);
    if (!running) cx.spawn(async (cx) => { await this.drawRequestedPages(nav, cx); });
    cx.notify();
  }

  // Each viewer writes to one hidden image slot. Finish or discard its current
  // write before starting the most recently requested page.
  async drawRequestedPages(nav, cx) {
    try {
      while (this.currentNavigation() === nav && this.preview.page !== nav.page) {
        const page = nav.page;
        await this.showPage(page, cx, () => this.currentNavigation() === nav && nav.page === page);
        if (nav.page === page) break; // also stop on a rendering error
      }
    } finally {
      if (this.navigation === nav) {
        this.navigation = null;
        cx.notify();
      }
    }
  }

  // Inside a task that redraws this copy: draw page n of the shown document.
  async showPage(page, cx, alive) {
    const preview = this.preview;
    try {
      const next = await pageOf(preview.pdf, preview.key, page, preview.pages);
      if (!alive() || !(await this.viewer.show({ path: next.path, ext: "png", width: next.width, height: next.height }, cx, alive))) return;
      this.preview = { ...this.preview, ...next };
    } catch (error) {
      if (alive()) notify({ title: "docview", body: error?.message || String(error), level: "error" });
    }
    cx.notify();
  }

  // One panel serves every space: each space keeps the file it showed.
  switchSpace(cx) {
    const id = spaces().find((s) => s.active)?.id ?? null;
    if (id === this.spaceId) return;
    if (this.spaceId !== undefined) {
      const p = this.preview;
      this.saved.set(this.spaceId, this.file ? { source: this.file, page: this.targetPage(), sheet: p.sheet } : null);
    }
    this.spaceId = id;
    const saved = this.saved.get(id);
    this.token++;
    this.table = null;
    this.code?.release();
    this.code = null;
    this.status = null;
    if (saved) {
      this.showFile(saved.source.path, cx, saved.source.on, { page: saved.page, sheet: saved.sheet });
    } else {
      this.file = null;
      this.preview = { state: "idle" };
    }
  }

  key(e, cx) {
    if (e.modifiers?.platform || e.modifiers?.control || e.modifiers?.alt) return;
    if (e.key === "escape" && this.file) {
      cx.stop_propagation();
      this.back(cx);
      return;
    }
    const p = this.preview;
    if (p.state === "ready" && p.kind === "sheet") {
      const step = { left: [0, -1], right: [0, 1], up: [-1, 0], down: [1, 0], pageup: [-20, 0], pagedown: [20, 0], tab: [0, 1], enter: [1, 0] }[e.key];
      if (!step) return;
      cx.stop_propagation();
      this.sheet.move(p.sheets[p.sheet], ...step);
      cx.notify();
      return;
    }
    if (p.state !== "ready" || p.kind !== "pages") return;
    const target = this.targetPage();
    const page = {
      left: target - 1, up: target - 1, pageup: target - 1,
      right: target + 1, down: target + 1, pagedown: target + 1, space: target + 1,
      home: 1, end: p.pages,
    }[e.key];
    if (page == null) return;
    cx.stop_propagation();
    this.go(Math.max(1, Math.min(p.pages, page)), cx);
  }

  // ---- actions ----

  act(action, cx) {
    const file = this.file;
    if (!file) return;
    if (action === "copy") {
      cx.write_to_clipboard(file.path);
      notify({ title: "Copied", body: file.path });
      return;
    }
    if (action === "get-rhwp") {
      cx.open_url(RHWP_URL);
      return;
    }
    if (action === "retry") {
      this.showFile(file.path, cx);
      cx.notify();
      return;
    }
    if (action === "table") {
      if (this.table) { this.navigation = null; this.preview = this.table; this.table = null; cx.notify(); }
      return;
    }
    if (this.busy) return;
    this.busy = action;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (action === "agent") {
          const { lines, picture, after } = await this.context();
          await sendToAgent(this.agent.terminal, lines, picture, cx, after);
        } else if (action === "pages") {
          const sheet = this.preview;
          this.status = "Converting with LibreOffice…";
          cx.notify();
          const pages = await pagesOf(sheet.local, sheet.ext, sheet.key, { size: sheet.size }, () => this.file === file);
          if (this.file !== file) return;
          if (await this.viewer.show({ path: pages.path, ext: "png", width: pages.width, height: pages.height }, cx, () => this.file === file)) {
            this.table = sheet;
            this.preview = pages;
            await this.thumbs(pages, cx);
          }
        } else {
          const stat = await statFile(file.on, file.path);
          if (!stat) throw new Error("This file is no longer there");
          const local = await localCopy(file, stat, (got, total) => { this.status = `Fetching ${mb(got)} / ${mb(total)} MB`; cx.notify(); }, 0);
          if (action === "open") await openLocal(local);
          if (action === "download") notify({ title: "Downloaded", body: await saveToDownloads(local, baseName(file.path)) });
        }
      } catch (error) {
        notify({ title: "docview", body: error?.message || String(error), level: "error" });
      } finally {
        this.busy = null;
        this.status = null;
        cx.notify();
      }
    });
  }

  // What "Ask agent" sends: lines an agent reads as context, and a page picture.
  async context() {
    const p = this.preview, file = this.file, name = baseName(file.path);
    const head = (what) => [`[docview] ${name} — ${what}`, `file: ${file.path} (${where(file)})`];
    if (p.kind === "pages") {
      const sheets = this.table?.sheets;
      const sheet = sheets?.length === p.pages ? `, sheet "${sheets[p.page - 1].name}"` : "";
      const what = SLIDES.has(extension(file.path)) ? "slide" : "page";
      const text = (await pageText(p.pdf, p.page)).slice(0, 3000);
      const after = text ? [`text on this ${what}:`, ...text.split("\n").map((l) => `  ${l}`)] : [];
      return { lines: head(`${what} ${p.page} of ${p.pages}${sheet}`), picture: { path: p.path, what }, after };
    }
    if (p.kind === "sheet") {
      const sheet = p.sheets[p.sheet], at = this.sheet.sel;
      if (!at) return { lines: head(`sheet "${sheet.name}" (${sheet.rows.length} rows)`), picture: null };
      const cell = sheet.rows[at.row]?.[at.col];
      const lines = head(`sheet "${sheet.name}", cell ${address(at.row, at.col)}`);
      lines.push(`value: ${cell?.text ?? "(empty)"}`);
      if (cell?.formula) lines.push(`formula: ${cell.formula}`);
      const header = sheet.rows[0]?.[at.col]?.text, label = sheet.rows[at.row]?.[0]?.text;
      if (at.row > 0 && header) lines.push(`column header (${address(0, at.col)}): ${header}`);
      if (at.col > 0 && label) lines.push(`row label (${address(at.row, 0)}): ${label}`);
      return { lines, picture: null };
    }
    if (p.kind === "image") return { lines: head(`image ${p.width} × ${p.height}`), picture: null };
    return { lines: head(p.kind), picture: null };
  }

  sheetBody(p, t) {
    const sheet = p.sheets[p.sheet], at = this.sheet.sel;
    const cell = at ? sheet.rows[at.row]?.[at.col] : null;
    return v_flex().flex_1().min_h(0)
      .child(this.sheet.render(sheet, t))
      .when(p.sheets.length > 1, (el) => el.child(h_flex().id("docview-sheet-tabs").h(30).flex_none().px(6).gap(2).items_center()
        .overflow_x_scrollbar().border_t(1).border_color(t.border).text_size(12)
        .children(p.sheets.map((s, i) => div().id(`docview-sheet-tab-${i}`).px(10).h(22).flex().items_center().rounded(5).cursor_pointer()
          .when(i === p.sheet, (el) => el.bg(t.selected).text_color(t.foreground))
          .when(i !== p.sheet, (el) => el.text_color(t.muted).hover((s2) => s2.bg(t.hover)))
          .on_click((_e, cx) => { this.preview = { ...p, sheet: i }; this.sheet.top(); cx.notify(); })
          .child(s.name)))))
      .child(h_flex().h(32).flex_none().px(10).gap(8).items_center().border_t(1).border_color(t.border).text_size(12)
        .child(div().flex_none().font_semibold().child(at ? address(at.row, at.col) : `${sheet.rows.length} rows`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(cell ? (cell.formula ? `${cell.text}   ${cell.formula}` : cell.text) : ""))
        .when(Boolean(this.status), (el) => el.child(div().flex_none().text_color(t.dim).child(this.status)))
        .when(Boolean(cell?.text), (el) => el.child(this.button("docview-copy-cell", "Copy", (cx) => { cx.write_to_clipboard(cell.text); }, t)))
        .when(p.ext !== "csv" && p.ext !== "tsv", (el) => el.child(this.button("docview-pages", this.busy === "pages" ? "Converting…" : "Pages", (cx) => this.act("pages", cx), t)))
        .child(this.agentButton(t)));
  }

  agentButton(t) {
    const label = this.busy === "agent" ? "Sending…" : "Ask agent";
    return this.button("docview-agent", label, (cx) => this.act("agent", cx), t, true);
  }

  // ---- drawing ----

  button(id, label, onClick, t, strong = false) {
    return div().id(id).px(8).h(24).flex().items_center().rounded(5).text_size(12).cursor_pointer()
      .when(strong, (el) => el.bg(t.accent).text_color(t.background))
      .when(!strong, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => onClick(cx))
      .child(label);
  }

  body(t) {
    const p = this.preview;
    if (p.state === "idle") return div().flex_1();
    if (p.state === "loading") {
      const label = p.total ? `${p.label} ${mb(p.got)} / ${mb(p.total)} MB` : `${p.label ?? "Loading"}…`;
      return div().flex_1().p(14).text_color(t.dim).child(label);
    }
    if (p.state === "error") {
      return v_flex().flex_1().p(14).gap(10).items_start().text_color(t.dim)
        .child(div().child(p.message))
        .when(p.action === "get-rhwp", (el) => el.child(h_flex().gap(6)
          .child(this.button("docview-get-rhwp", "rhwp on GitHub", (cx) => this.act("get-rhwp", cx), t, true))
          .child(this.button("docview-retry", "Try again", (cx) => this.act("retry", cx), t))))
        .when(p.action !== "get-rhwp", (el) => el.child(this.button("docview-open-instead", "Open in default app", (cx) => this.act("open", cx), t)));
    }
    if (p.kind === "markdown") {
      return v_flex().id("docview-markdown").flex_1().min_h(0).overflow_y_scrollbar().p(14)
        .child(TextView.markdown("docview-md", p.text).selectable(true));
    }
    if (p.kind === "text") return this.code ? Editor.new(this.code).flex_1().min_h(0) : div().flex_1();
    if (p.kind === "sheet") return this.sheetBody(p, t);
    return this.picture(p, t);
  }

  picture(p, t) {
    const paged = p.kind === "pages" && p.pages > 1;
    const target = paged ? this.targetPage() : p.page;
    const pending = target !== p.page;
    const thumb = paged && this.strip.key === p.key ? this.strip.thumbs?.[target - 1] : null;
    const selected = pending ? { ...p, page: target } : p;
    const where = paged ? placement(this.strip.box, p) : null;
    const stage = !paged ? this.viewer.render(true)
      : (where === "below" ? v_flex() : h_flex().items_stretch()).id("docview-stage").flex_1().min_w(0).min_h(0)
        .on_size_change((size, cx) => {
          const zoom = settings().zoom || 1;
          const box = { width: Math.round(size.width / zoom), height: Math.round(size.height / zoom) };
          if (box.width < 2 || box.height < 2 || (this.strip.box?.width === box.width && this.strip.box?.height === box.height)) return;
          this.strip.box = box;
          cx.spawn(async (cx) => { cx.notify(); });
        })
        .when(where === "beside", (el) => el.child(renderStrip(selected, this.strip, where)))
        .child(this.viewer.render(true, thumb, pending))
        .when(where === "below", (el) => el.child(renderStrip(selected, this.strip, where)));
    const scale = this.viewer.scale();
    const step = (id, label, enabled, page) => div().id(id).w(26).h(22).flex().items_center().justify_center().rounded(4).text_size(14)
      .text_color(enabled ? t.foreground : t.dim).opacity(enabled ? 1 : 0.4)
      .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.go(page, cx)))
      .child(label);
    return v_flex().flex_1().min_h(0)
      .child(stage)
      .child(h_flex().h(32).flex_none().px(10).gap(8).items_center().border_t(1).border_color(t.border).text_size(12)
        .when(p.kind === "pages", (el) => el
          .child(step("docview-prev", "‹", target > 1, target - 1))
          .child(div().text_color(t.muted).child(`${thumb?.rel ? target : p.page} / ${p.pages}`))
          .child(step("docview-next", "›", target < p.pages, target + 1)))
        .when(pending && !thumb?.rel, (el) => el.child(div().text_color(t.dim).child(`Loading page ${target}…`)))
        .when(!pending, (el) => el.child(div().id("docview-zoom").px(6).h(22).flex().items_center().rounded(4).text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.viewer.toggleFit(null, cx))
          .child(scale ? `${Math.round(scale * 100)}%` : "")))
        .when(Boolean(this.status), (el) => el.child(div().min_w(0).truncate().text_color(t.dim).child(this.status)))
        .child(div().flex_1())
        .child(div().flex_none().text_size(11).text_color(t.dim).child([bytes(p.size), p.kind === "image" ? `${p.width} × ${p.height}` : ""].filter(Boolean).join("   ")))
        .when(Boolean(this.table), (el) => el.child(this.button("docview-table", "Table", (cx) => this.act("table", cx), t)))
        .when(p.kind === "pages" && !pending, (el) => el.child(this.agentButton(t))));
  }

  render(cx) {
    if (this.initialRoot) {
      const { on, root } = this.initialRoot;
      this.initialRoot = null;
      this.setRoot(on, root, cx);
    }
    trackTerminal(this.agent);
    if (!this.fixed) this.switchSpace(cx);
    if (this.pending) { const f = this.pending; this.pending = null; this.showFile(f, cx); }
    const t = theme();
    if (!this.fixed) {
      const at = here();
      if (at && (at.on !== this.on || at.cwd !== this.root)) this.setRoot(at.on, at.cwd, cx);
    }
    const name = this.file ? baseName(this.file.path) : this.root ? baseName(this.root) : "";
    const showing = Boolean(this.file);
    // bare: Herdr's sheet layout embeds panels without their own card (as shipped Files/Changes do).
    const bare = ownProps().bare === true;
    return v_flex().id("docview").track_focus(this.focus).size_full().min_h(0).overflow_hidden()
      .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border)).text_color(t.foreground).text_size(13)
      .on_mouse_down("left", () => { if (this.preview.kind !== "text") this.focus.focus(); })
      .on_key_down((e, cx) => this.key(e, cx))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(12).gap(6).items_center().when(bare, (el) => el.text_size(12.5))
        .when(!bare, (el) => el.border_b(1).border_color(t.border))
        .when(showing, (el) => el.child(div().id("docview-back").w(22).h(22).flex().items_center().justify_center().rounded(5)
          .cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.back(cx)).child("←")))
        .child(div().flex_1().min_w(0).truncate().when(bare, (el) => el.font_medium()).when(!bare, (el) => el.font_semibold()).child(name || "No folder"))
        .when(showing, (el) => el
          .child(this.button("docview-open", this.busy === "open" ? "Opening…" : "Open", (cx) => this.act("open", cx), t))
          .child(this.button("docview-copy", "Copy path", (cx) => this.act("copy", cx), t))
          .when(Boolean(this.file?.on), (el) => el.child(this.button("docview-download", this.busy === "download" ? "Saving…" : "Download", (cx) => this.act("download", cx), t))))
        .when(!showing && Boolean(this.root), (el) => el.child(this.button("docview-refresh", "↻", (cx) => this.reload(cx), t))))
      .when(showing, (el) => el.child(this.body(t)))
      .when(!showing, (el) => el.child(v_flex().id("docview-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6)
        .children(this.root ? this.rows(this.root, 0, [], t) : [div().p(8).text_color(t.dim).child("Focus a terminal to browse its folder")])))
      .when(!this.pictured() || !showing, (el) => el.child(this.viewer.render(false)));
  }
}
