import assert from "node:assert/strict";
import { mkdirSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";
import test from "node:test";

// Tests for convert.js per-engine queues (LibreOffice + rhwp), tool caching,
// cache-hit bypass, stale cancellation, and error isolation.

const testHome = join(tmpdir(), `docview-queue-test-${process.pid}-${Date.now()}`);
mkdirSync(join(testHome, "data", "docview", "cache"), { recursive: true });

const envState = {
  hasSoffice: true,
  hasRhwp: true,
  loGate: null,
  calls: [],
  toolLookups: { soffice: 0, rhwp: 0 },
};

globalThis.__queueHerdr = {
  home: () => testHome,
  appHome: () => testHome,
  window: () => ({ platform: "linux" }),
  async exec(_cmd, args = []) {
    const script = args[1] ?? "";
    const scriptArgs = args.slice(3);

    if (script.includes('stat -c "%s %Y"')) {
      const p = scriptArgs[0];
      if (!existsSync(p)) return { code: 1, stdout: "", stderr: "" };
      const st = statSync(p);
      return { code: 0, stdout: st.isDirectory() ? "d 0 0\n" : `f ${st.size} ${Math.floor(st.mtimeMs / 1000)}\n`, stderr: "" };
    }
    if (script.startsWith("rm -rf")) {
      rmSync(scriptArgs[0], { recursive: true, force: true });
      return { code: 0, stdout: "", stderr: "" };
    }
    if (script.includes("command -v soffice")) {
      envState.toolLookups.soffice++;
      return envState.hasSoffice ? { code: 0, stdout: "/usr/bin/soffice", stderr: "" } : { code: 1, stdout: "", stderr: "" };
    }
    if (script.includes("command -v rhwp")) {
      envState.toolLookups.rhwp++;
      return envState.hasRhwp ? { code: 0, stdout: "/usr/bin/rhwp", stderr: "" } : { code: 1, stdout: "", stderr: "" };
    }
    if (script.includes("--convert-to")) {
      const target = scriptArgs[7];
      const out = scriptArgs[8];
      envState.calls.push({ engine: "libreoffice", ext: scriptArgs[1], target, out });
      if (envState.loGate) await envState.loGate(out);
      writeFileSync(out, target === "pdf" ? "%PDF-1.4\nlo" : "<table><tr><td>ok</td></tr></table>");
      return { code: 0, stdout: "", stderr: "" };
    }
    if (script.includes("export-pdf")) {
      envState.calls.push({ engine: "rhwp", out: scriptArgs[2] });
      writeFileSync(scriptArgs[2], "%PDF-1.4\nrhwp");
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unhandled mock script: ${script.slice(0, 80)}` };
  },
};

registerHooks({
  resolve(name, ctx, next) {
    if (name !== "herdr") return next(name, ctx);
    const code = "export const { home, appHome, window, exec } = globalThis.__queueHerdr;";
    return { url: "data:text/javascript," + encodeURIComponent(code), shortCircuit: true };
  },
});

const { officeToPdf, sheetToHtml, hancomToPdf, resetToolCache } = await import("../mods/docview/convert.js");

function withTimeout(promise, ms = 2000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("TIMEOUT")), ms); }),
  ]).finally(() => clearTimeout(timer));
}

const docxPath = join(testHome, "a.docx");
const xlsxPath = join(testHome, "b.xlsx");
const hwpPath = join(testHome, "c.hwp");
writeFileSync(docxPath, "docx");
writeFileSync(xlsxPath, "xlsx");
writeFileSync(hwpPath, "hwp");

test.beforeEach(() => {
  resetToolCache();
  envState.hasSoffice = true;
  envState.hasRhwp = true;
  envState.loGate = null;
  envState.calls.length = 0;
  envState.toolLookups = { soffice: 0, rhwp: 0 };
});

test.after(() => {
  rmSync(testHome, { recursive: true, force: true });
});

test("slow LibreOffice conversion does not block concurrent rhwp conversion", async () => {
  let releaseLo;
  const gate = new Promise((r) => { releaseLo = r; });
  envState.loGate = async () => gate;

  const pLo = officeToPdf(docxPath, "docx", "k-lo-slow");
  const pHwp = hancomToPdf(hwpPath, "k-hwp-fast");

  const hwpOut = await withTimeout(pHwp);
  assert.ok(hwpOut.endsWith("k-hwp-fast.hwp.pdf"));

  releaseLo();
  const loOut = await withTimeout(pLo);
  assert.ok(loOut.endsWith("k-lo-slow.office.pdf"));
});

test("findSoffice and findRhwp are cached across conversions", async () => {
  await withTimeout(officeToPdf(docxPath, "docx", "k-c1"));
  await withTimeout(sheetToHtml(xlsxPath, "xlsx", "k-c2"));
  assert.equal(envState.toolLookups.soffice, 1);

  await withTimeout(hancomToPdf(hwpPath, "k-h1"));
  await withTimeout(hancomToPdf(hwpPath, "k-h2"));
  assert.equal(envState.toolLookups.rhwp, 1);
});

test("stale queued LibreOffice job cancels before starting when alive() becomes false", async () => {
  let releaseFirst;
  let notifyStarted;
  const started = new Promise((r) => { notifyStarted = r; });
  envState.loGate = async (out) => {
    if (out.includes("k-first")) {
      notifyStarted();
      await new Promise((r) => { releaseFirst = r; });
    }
  };
  let staleAlive = true;

  const p1 = officeToPdf(docxPath, "docx", "k-first");
  await started;
  const p2 = officeToPdf(docxPath, "docx", "k-stale", () => staleAlive);
  staleAlive = false;

  releaseFirst();
  await withTimeout(p1);
  await withTimeout(assert.rejects(p2, (err) => err?.code === "cancelled"));
  assert.equal(envState.calls.filter((c) => c.out.includes("k-stale")).length, 0);
});

test("missing LibreOffice or rhwp rejects cleanly without poisoning subsequent jobs", async () => {
  envState.hasSoffice = false;
  await withTimeout(assert.rejects(officeToPdf(docxPath, "docx", "k-nolo"), (err) => err?.code === "need-libreoffice"));

  envState.hasRhwp = false;
  await withTimeout(assert.rejects(hancomToPdf(hwpPath, "k-norhwp"), (err) => err?.code === "need-rhwp"));

  resetToolCache();
  envState.hasSoffice = true;
  envState.hasRhwp = true;
  const [o1, o2] = await withTimeout(Promise.all([
    officeToPdf(docxPath, "docx", "k-after-lo"),
    hancomToPdf(hwpPath, "k-after-hwp"),
  ]));
  assert.ok(o1.endsWith("k-after-lo.office.pdf"));
  assert.ok(o2.endsWith("k-after-hwp.hwp.pdf"));
});
