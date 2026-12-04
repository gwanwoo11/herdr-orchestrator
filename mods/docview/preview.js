// What a file looks like in the panel. One value per preview:
//   { state: "loading", label?, got?, total? }
//   { state: "ready", kind: "pages", pdf, key, page, pages, path, width, height, size }
//   { state: "ready", kind: "image", path, ext, width, height, size }
//   { state: "ready", kind: "sheet", sheets, sheet, source, local, key, ext, size }
//   { state: "ready", kind: "markdown" | "text", text }
//   { state: "error", message, action?: "get-rhwp" }
import { mkdir, readFile, readdir, writeFile } from "fs/promises";
import { appHome, readTextFile } from "herdr";
import { HANCOM, OFFICE, hancomToPdf, officeToPdf, sheetToHtml } from "./convert.js";
import { baseName, copyLocal, dataDir, extension, keyOf, localCopy, pathExists, removeAppPath, statFile } from "./files.js";
import { pictureSize, renderPage, renderThumbs, sizeFromBytes } from "./render.js";
import { sheetFromDelimited, sheetsFromHtml } from "./sheet.js";

const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico"]);
const MARKDOWN = new Set(["md", "markdown", "mdx"]);
export const SHEETS = new Set(["xls", "xlsx", "xlsm", "xlsb", "ods", "csv", "tsv"]);
const SHEET_LIMIT = 60 * 1000 * 1000; // HTML or CSV bigger than this is shown as pages
const TEXT_LIMIT = 1024 * 1024;       // readTextFile reads 1 MiB at most
const IMAGE_LIMIT = 16 * 1024 * 1024; // image() draws nothing past 16 MiB
const IMAGE_SIDE = 16384;             // or past 16384 px a side
const PAGE_SIDE = 2400;
const THUMB_SIDE = 200, THUMB_PAGES = 500, THUMB_DOCS = 40;

// In-memory memoization so returning to an already-rendered page or cached file
// needs zero PowerShell calls and zero redundant PNG header reads.
const pageMetaCache = new Map();  // `${key}:${n}` -> { path, width, height }
const pageCountCache = new Map(); // key -> pages

function rememberPage(key, n, pages, path, width, height) {
  if (pages > 0) pageCountCache.set(key, pages);
  const k = `${key}:${n}`;
  pageMetaCache.delete(k);
  pageMetaCache.set(k, { path, width, height });
  if (pageMetaCache.size > 500) pageMetaCache.delete(pageMetaCache.keys().next().value);
}

// Synchronous lookup for an already-rendered page in memory (0ms page return).
export function cachedPageSync(pdf, key, page, pages) {
  const knownPages = pages > 0 ? pages : (pageCountCache.get(key) ?? 0);
  if (!(knownPages > 0)) return null;
  const n = Math.max(1, Math.min(page, knownPages));
  const mem = pageMetaCache.get(`${key}:${n}`);
  if (!mem) return null;
  return { pdf, key, page: n, pages: knownPages, path: mem.path, width: mem.width, height: mem.height };
}

async function readPageCount(key) {
  const mem = pageCountCache.get(key);
  if (mem > 0) return mem;
  for (const sidecar of [`${dataDir("cache")}/${key}.pages`, `${appHome()}/data/docview/thumbs/${key}/count`]) {
    const raw = await readFile(sidecar, "utf8").catch(() => "");
    const count = Number(raw.trim());
    if (count > 0) {
      pageCountCache.set(key, count);
      return count;
    }
  }
  return 0;
}

async function writePageCount(key, pages) {
  if (!(pages > 0)) return;
  pageCountCache.set(key, pages);
  const cache = dataDir("cache");
  await mkdir(cache, { recursive: true }).catch(() => {});
  await writeFile(`${cache}/${key}.pages`, String(pages)).catch(() => {});
}

export function kindOf(path) {
  const ext = extension(path);
  if (ext === "pdf") return "pdf";
  if (SHEETS.has(ext)) return "sheet";
  if (OFFICE.has(ext)) return "office";
  if (HANCOM.has(ext)) return "hancom";
  if (IMAGES.has(ext)) return "image";
  if (MARKDOWN.has(ext)) return "markdown";
  return "text"; // decided by the bytes: text if it reads as text
}

function failure(error) {
  return { state: "error", message: error?.message || String(error), action: error?.code === "need-rhwp" ? "get-rhwp" : undefined };
}

// Page n of a PDF on this computer, cached by the document's key.
// Uses pure fs/promises.exists + sidecar <key>.pages + in-memory memoization so
// cached reopens and page returns perform zero PowerShell spawns.
export async function pageOf(pdf, key, page, pages) {
  const knownPages = pages > 0 ? pages : await readPageCount(key);
  const n = knownPages > 0 ? Math.max(1, Math.min(page, knownPages)) : Math.max(1, page);
  const path = `${dataDir("cache")}/${key}.p${n}.png`;

  if (knownPages > 0) {
    const mem = pageMetaCache.get(`${key}:${n}`);
    if (mem && (await pathExists(mem.path))) {
      return { pdf, key, page: n, pages: knownPages, path: mem.path, width: mem.width, height: mem.height };
    }
    if (await pathExists(path)) {
      const size = await pictureSize(path, "png");
      if (size?.width > 0 && size?.height > 0) {
        rememberPage(key, n, knownPages, path, size.width, size.height);
        return { pdf, key, page: n, pages: knownPages, path, ...size };
      }
    }
  }

  await mkdir(dataDir("cache"), { recursive: true }).catch(() => {});
  const drawn = await renderPage(pdf, n, path, PAGE_SIDE);
  await writePageCount(key, drawn.pages);
  rememberPage(key, drawn.page, drawn.pages, path, drawn.width, drawn.height);
  return { pdf, key, path, ...drawn };
}

export async function loadPreview(source, { alive, update }) {
  try {
    const stat = await statFile(source.on, source.path);
    if (!alive()) return;
    if (!stat || stat.dir) return await update({ state: "error", message: "This file is no longer there" });
    const kind = kindOf(source.path);
    const ext = extension(source.path);

    if (kind === "markdown" || kind === "text") {
      if (stat.size > TEXT_LIMIT) return await update({ state: "error", message: "Too large to preview" });
      const text = await readTextFile(source.path, { on: source.on }).catch(() => undefined);
      if (!alive()) return;
      if (text == null) return await update({ state: "error", message: "This file is no longer there" });
      if (text.includes("\0")) return await update({ state: "error", message: "No preview for this kind of file" });
      return await update({ state: "ready", kind, text });
    }

    const local = await localCopy(source, stat, (got, total) => {
      if (alive()) update({ state: "loading", label: "Fetching", got, total });
    });
    if (!alive()) return;
    const key = keyOf(source, stat);

    if (kind === "image") {
      if (stat.size > IMAGE_LIMIT) return await update({ state: "error", message: "Too large to preview" });
      const size = await pictureSize(local, ext);
      if (!alive()) return;
      if (!size?.width || !size?.height) return await update({ state: "error", message: "Cannot read this picture" });
      if (Math.max(size.width, size.height) > IMAGE_SIDE) return await update({ state: "error", message: "Too large to preview" });
      return await update({ state: "ready", kind: "image", path: local, ext, size: stat.size, ...size });
    }

    if (kind === "sheet") {
      let sheets;
      if (ext === "csv" || ext === "tsv") {
        if (stat.size > SHEET_LIMIT) return await update({ state: "error", message: "Too large to show as a table" });
        update({ state: "loading", label: "Reading" });
        const copy = `${dataDir("cache")}/${key}.${ext}`;
        if (local !== copy && !(await pathExists(copy))) await copyLocal(local, copy);
        sheets = [sheetFromDelimited(await readFile(copy, "utf8"), baseName(source.path), ext === "tsv" ? "\t" : ",")];
      } else {
        const cachedHtml = `${dataDir("cache")}/${key}.office.html`;
        let html = cachedHtml;
        if (!(await pathExists(cachedHtml))) {
          update({ state: "loading", label: "Converting with LibreOffice" });
          html = await sheetToHtml(local, ext, key, alive);
        }
        const st = await statFile(null, html);
        if (st?.size > SHEET_LIMIT) return await update(await pagesOf(local, ext, key, stat, alive));
        sheets = sheetsFromHtml(await readFile(html, "utf8"));
      }
      if (!alive()) return;
      if (!sheets.length) return await update({ state: "error", message: "No sheets in this file" });
      return await update({ state: "ready", kind: "sheet", sheets, sheet: 0, source, local, key, ext, size: stat.size });
    }

    let pdf = local;
    if (kind === "office") {
      const cachedPdf = `${dataDir("cache")}/${key}.office.pdf`;
      if (await pathExists(cachedPdf)) {
        pdf = cachedPdf;
      } else {
        update({ state: "loading", label: "Converting with LibreOffice" });
        pdf = await officeToPdf(local, ext, key, alive);
      }
    } else if (kind === "hancom") {
      const cachedPdf = `${dataDir("cache")}/${key}.hwp.pdf`;
      if (await pathExists(cachedPdf)) {
        pdf = cachedPdf;
      } else {
        update({ state: "loading", label: "Converting with rhwp" });
        pdf = await hancomToPdf(local, key, alive);
      }
    }
    if (!alive()) return;
    if (!(await readPageCount(key)) || !(await pathExists(`${dataDir("cache")}/${key}.p1.png`))) {
      update({ state: "loading", label: "Drawing" });
    }
    const page = await pageOf(pdf, key, 1);
    if (!alive()) return;
    await update({ state: "ready", kind: "pages", size: stat.size, ...page });
  } catch (error) {
    if (error?.code === "cancelled" || !alive()) return;
    await update(failure(error));
  }
}

// A spreadsheet's pages (one per sheet), for the Pages view.
export async function pagesOf(local, ext, key, stat, alive = null) {
  const pdf = await officeToPdf(local, ext, key, alive);
  const page = await pageOf(pdf, key, 1);
  return { state: "ready", kind: "pages", size: stat.size, ...page };
}

const thumbJobs = new Map();
const thumbOrder = [];

async function pruneThumbs(thumbsRoot, keepKey) {
  const idx = thumbOrder.indexOf(keepKey);
  if (idx >= 0) thumbOrder.splice(idx, 1);
  thumbOrder.push(keepKey);
  const entries = await readdir(thumbsRoot).catch(() => []);
  if (entries.length <= THUMB_DOCS) return;
  const recent = new Set(thumbOrder.slice(-THUMB_DOCS));
  let remaining = entries.length;
  for (const name of entries) {
    if (remaining <= THUMB_DOCS) break;
    if (recent.has(name)) continue;
    await removeAppPath(`${thumbsRoot}/${name}`);
    remaining--;
  }
}

// [{ page, rel, width, height }] for a document, drawn once per key.
export function thumbsOf(preview) {
  const { key, pdf } = preview;
  if (!thumbJobs.has(key)) {
    const job = (async () => {
      const rel = `data/docview/thumbs/${key}`;
      const thumbsRoot = `${appHome()}/data/docview/thumbs`;
      const dir = `${thumbsRoot}/${key}`;
      let count = Number((await readFile(`${dir}/count`, "utf8").catch(() => "")).trim());
      if (!(count > 0)) {
        await removeAppPath(dir);
        await mkdir(dir, { recursive: true });
        count = Math.min(await renderThumbs(pdf, dir, THUMB_SIDE, THUMB_PAGES), THUMB_PAGES);
        await writeFile(`${dir}/count`, String(count));
        pruneThumbs(thumbsRoot, key).catch(() => {});
      }
      const list = [];
      for (let n = 1; n <= count; n++) {
        const bytes = await readFile(`${dir}/p${n}.png`).catch(() => null);
        const size = bytes ? sizeFromBytes(bytes, "png") : null;
        list.push({ page: n, rel: size ? `${rel}/p${n}.png` : null, width: size?.width, height: size?.height });
      }
      return list;
    })();
    thumbJobs.set(key, job);
    job.catch(() => thumbJobs.delete(key));
  }
  return thumbJobs.get(key);
}
