// The picture area: one image or one rendered page, fitted, zoomable and
// pannable. Cached page PNGs under appHome() (data/docview/cache/...) are
// passed directly to image() by relative path — zero PowerShell copy overhead,
// and returning to an already-decoded page swaps immediately. External image
// files outside appHome() still use the two fixed slot files under
// mods/docview-slots/.
import { div, image } from "gpui-kit";
import { appHome } from "herdr";
import { copyLocal, relAppPath } from "./files.js";

const SWAP_MS = 85;
const MAX_DECODED_LRU = 120;
const MAX_ZOOM = 32;
const SWIPE_PIXELS = 20;
const WHEEL_LINES_PER_NOTCH = 3;
const GESTURE_GAP_MS = 250;

// Tracks app-relative paths Herdr has already decoded in this session.
const decodedRels = new Set();

function rememberDecoded(rel) {
  decodedRels.delete(rel);
  decodedRels.add(rel);
  if (decodedRels.size > MAX_DECODED_LRU) {
    decodedRels.delete(decodedRels.values().next().value);
  }
}

export class Viewer {
  constructor(slot) {
    this.slot = slot;
    this.layers = { a: null, b: null };
    this.front = "a";
    this.view = null;   // { s, x, y } once zoomed or panned
    this.box = null;    // the area's size
    this.drag = null;
    this.onFlip = null; // (direction, cx) => void, for pages
  }

  shown() {
    return this.layers[this.front];
  }

  // Synchronous 0ms swap when returning to an already-decoded cached page under appHome().
  showSyncIfReady(picture) {
    const directRel = relAppPath(picture.path);
    if (!directRel || !decodedRels.has(directRel)) return false;
    const back = this.front === "a" ? "b" : "a";
    rememberDecoded(directRel);
    this.layers[back] = { rel: directRel, width: picture.width, height: picture.height };
    this.front = back;
    this.view = null;
    this.drag = null;
    return true;
  }

  // Show a picture: { path, ext, width, height }. Resolves false if superseded.
  async show(picture, cx, alive) {
    const directRel = relAppPath(picture.path);
    const back = this.front === "a" ? "b" : "a";

    if (directRel) {
      const cur = this.shown();
      if (cur?.rel === directRel && cur.width === picture.width && cur.height === picture.height) {
        this.view = null;
        this.drag = null;
        return true;
      }
      const alreadyDecoded = decodedRels.has(directRel);
      this.layers[back] = { rel: directRel, width: picture.width, height: picture.height };
      if (alreadyDecoded) {
        rememberDecoded(directRel);
        this.front = back;
        this.view = null;
        this.drag = null;
        return true;
      }
      cx.notify();
      await cx.sleep(SWAP_MS);
      if (!alive()) return false;
      rememberDecoded(directRel);
      this.front = back;
      this.view = null;
      this.drag = null;
      return true;
    }

    const rel = `mods/docview-slots/v${this.slot}${back}.${picture.ext}`;
    await copyLocal(picture.path, `${appHome()}/${rel}`);
    if (!alive()) return false;
    this.layers[back] = { rel, width: picture.width, height: picture.height };
    cx.notify();
    await cx.sleep(SWAP_MS);
    if (!alive()) return false;
    this.front = back;
    this.view = null;
    this.drag = null;
    return true;
  }

  fit(layer) {
    if (!this.box || !layer?.width || !layer?.height) return 1;
    return Math.min(this.box.width / layer.width, this.box.height / layer.height, 1);
  }

  // Keep a bigger picture covering the area and a smaller one centered.
  clamp(v, layer) {
    const w = layer.width * v.s, h = layer.height * v.s;
    return {
      s: v.s,
      x: w <= this.box.width ? (this.box.width - w) / 2 : Math.min(0, Math.max(this.box.width - w, v.x)),
      y: h <= this.box.height ? (this.box.height - h) / 2 : Math.min(0, Math.max(this.box.height - h, v.y)),
    };
  }

  place(layer) {
    if (!this.box || !layer?.width || !layer?.height) return null;
    if (layer === this.shown() && this.view) return this.clamp(this.view, layer);
    return this.clamp({ s: this.fit(layer), x: 0, y: 0 }, layer);
  }

  scale() {
    return this.place(this.shown())?.s ?? null;
  }

  zoomTo(s, at, cx) {
    const layer = this.shown(), p = this.place(layer);
    if (!p) return;
    const next = Math.max(Math.min(this.fit(layer), 1), Math.min(MAX_ZOOM, s));
    const c = at ?? { x: this.box.width / 2, y: this.box.height / 2 };
    const k = next / p.s;
    this.view = this.clamp({ s: next, x: c.x - (c.x - p.x) * k, y: c.y - (c.y - p.y) * k }, layer);
    cx.notify();
  }

  toggleFit(at, cx) {
    const layer = this.shown(), p = this.place(layer);
    if (!p) return;
    const fit = this.fit(layer);
    this.zoomTo(Math.abs(p.s - fit) < 1e-3 ? 1 : fit, at, cx);
  }

  wheel(e, cx, turning = false) {
    const layer = this.shown(), p = this.place(layer);
    if (!p) return;
    if (!e.delta_lines && e.touch_phase === "started") this.edgeGesture = null;
    if (e.modifiers?.platform || e.modifiers?.control) {
      this.edgeGesture = null;
      if (!turning) this.zoomTo(p.s * Math.exp(e.delta.y * 0.01), e.local_position ?? null, cx);
      return;
    }
    const axis = Math.abs(e.delta.y) >= Math.abs(e.delta.x) ? "y" : "x";
    if (turning) {
      this.flip(e, axis, e.delta[axis], cx);
      return;
    }
    const desired = { s: p.s, x: p.x + e.delta.x, y: p.y + e.delta.y };
    const next = this.clamp(desired, layer);
    let distance = e.delta[axis];
    if (next.x !== p.x || next.y !== p.y) {
      this.edgeGesture = null;
      this.view = next;
      cx.notify();
      // Let a wheel notch finish panning. A swipe can continue past the edge
      // in the same event, using just the unconsumed part of its movement.
      if (e.delta_lines || next[axis] === p[axis]) return;
      distance = desired[axis] - next[axis];
    }
    if (distance) this.flip(e, axis, distance, cx);
  }

  // Whole-line wheel ticks are discrete. Pixel swipes keep sending momentum
  // after the turn, so require a new swipe or a deliberate reversal to turn again.
  flip(e, axis, distance, cx) {
    if (!this.onFlip) return;
    const wheel = Boolean(e.delta_lines);
    const threshold = wheel ? WHEEL_LINES_PER_NOTCH : SWIPE_PIXELS;
    if (wheel) {
      const lines = e.delta_lines[axis];
      distance = Math.abs(lines) >= 1 ? Math.sign(lines) * threshold : lines;
    }
    if (!distance) return;
    const now = Date.now();
    let edge = this.edgeGesture;
    if (!edge || edge.wheel !== wheel || now - edge.at > GESTURE_GAP_MS) {
      edge = this.edgeGesture = { wheel, travel: 0, turned: 0 };
    }
    edge.at = now;
    const direction = Math.sign(distance);
    if (edge.travel * direction < 0) edge.travel = 0;
    if (edge.turned === direction) return;
    edge.travel += distance;
    if (Math.abs(edge.travel) < threshold) return;
    edge.travel -= direction * threshold;
    if (!wheel) {
      edge.turned = direction;
      edge.travel = 0;
    }
    this.onFlip(-direction, cx);
  }

  pinch(e, cx) {
    const p = this.place(this.shown());
    if (!p || !Number.isFinite(e.delta)) return;
    this.zoomTo(p.s * Math.max(0.5, 1 + e.delta), e.local_position ?? null, cx);
  }

  press(e, cx) {
    const p = this.place(this.shown());
    if (!p) return;
    if (e.click_count === 2) {
      this.drag = null;
      this.toggleFit(e.local_position ?? null, cx);
      return;
    }
    this.drag = { x: e.position.x, y: e.position.y, ox: p.x, oy: p.y };
  }

  move(e, cx) {
    const layer = this.shown(), p = this.place(layer);
    if (!this.drag || !p) return;
    this.view = this.clamp({ s: p.s, x: this.drag.ox + e.position.x - this.drag.x, y: this.drag.oy + e.position.y - this.drag.y }, layer);
    cx.notify();
  }

  layer(key, visible) {
    const layer = this.layers[key];
    if (!layer) return null;
    const p = visible ? this.place(layer) : null;
    const el = image(layer.rel).absolute();
    return p ? el.left(p.x).top(p.y).w(layer.width * p.s).h(layer.height * p.s) : el.left(0).top(0).w(1).h(1).opacity(0);
  }

  // Both files stay drawn so a rewrite reloads at once; visible = false keeps
  // them as 1 px transparent squares while something else is shown.
  render(visible, thumbnail = null, turning = false) {
    const back = this.front === "a" ? "b" : "a";
    const showThumbnail = visible && thumbnail?.rel && this.box;
    const layers = [this.layer(back, false), this.layer(this.front, visible && !(turning && showThumbnail))].filter(Boolean);
    if (!visible) return div().absolute().left(0).top(0).w(1).h(1).overflow_hidden().children(layers);
    if (showThumbnail) {
      // Leave the thumbnail behind its full-size image while Herdr decodes
      // the rewritten slot. Both images must also line up when zoomed.
      const layer = this.shown();
      const placement = turning ? null : this.place(layer);
      const fit = Math.min(this.box.width / thumbnail.width, this.box.height / thumbnail.height);
      const width = placement ? layer.width * placement.s : thumbnail.width * fit;
      const height = placement ? layer.height * placement.s : thumbnail.height * fit;
      layers.unshift(image(thumbnail.rel).absolute().w(width).h(height)
        .left(placement?.x ?? (this.box.width - width) / 2).top(placement?.y ?? (this.box.height - height) / 2));
    }
    return div().id("docview-picture").flex_1().min_w(0).min_h(0).relative().overflow_hidden()
      .on_size_change((size, cx) => {
        const width = Math.round(size.width), height = Math.round(size.height);
        if (width < 2 || height < 2 || (this.box?.width === width && this.box?.height === height)) return;
        this.box = { width, height };
        cx.spawn(async (cx) => { cx.notify(); });
      })
      .on_scroll_wheel((e, cx) => this.wheel(e, cx, turning))
      .on_pinch((e, cx) => { if (!turning) this.pinch(e, cx); })
      .on_mouse_down("left", (e, cx) => { if (!turning) this.press(e, cx); })
      .on_mouse_up("left", () => { this.drag = null; })
      .on_mouse_move((e, cx) => { if (!turning) this.move(e, cx); })
      .on_hover((over) => { if (!over) this.drag = null; })
      .children(layers);
  }
}
