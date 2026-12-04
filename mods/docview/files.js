// Files on any machine: list a folder, stat a file, bring a remote file into
// the local cache, open a file in its default app, save a copy to Downloads.
// Remote bytes travel as base64 text (herdr-core's exec output is a UTF-8
// string, cut at 8 MiB), one chunk per call, and are decoded on this computer.
import { createHash } from "crypto";
import * as fsp from "fs/promises";
import { mkdir, readdir, rmdir, unlink } from "fs/promises";
import { appHome, home } from "herdr";
import { localOS, osOf, psArgs, run, why } from "./sys.js";

export async function pathExists(path) {
  if (typeof fsp.exists === "function") return fsp.exists(path).catch(() => false);
  if (typeof fsp.access === "function") return fsp.access(path).then(() => true, () => false);
  return false;
}

export const PREVIEW_LIMIT = 300 * 1000 * 1000;
// Remote bytes come through `hc exec` run on this computer, its output going
// straight into a file: Herdr's own exec({on}) stalls on large remote output.
// Chunks are 4 MiB (5.6 MB of base64, under hc exec's 8 MB), whole 64 KiB
// blocks so dd can seek to them.
const BLOCK = 65536;
const CHUNK = 64 * BLOCK;

const READ_UNIX = 'dd if="$1" bs=65536 skip="$2" count="$3" 2>/dev/null | base64';
const READ_WIN = "param($p, $offset, $length) $f = [IO.File]::Open($p, 'Open', 'Read', 'ReadWrite'); try { [void]$f.Seek([long]$offset, 0); $b = New-Object byte[] ([int]$length); $t = 0; while ($t -lt $b.Length) { $k = $f.Read($b, $t, $b.Length - $t); if ($k -le 0) { break }; $t += $k }; [Console]::Out.Write([Convert]::ToBase64String($b, 0, $t)) } finally { $f.Close() }";

// Run `hc exec --on machine argv...` here with stdout into a file.
function hcToFile(machine, argv, out) {
  return run(null, {
    unix: 'out="$1"; machine="$2"; shift 2; hc exec --on "$machine" "$@" > "$out"',
    // Start-Process joins arguments with spaces, so each one is quoted the Windows way.
    win: "param($out, $machine) $q = { param($s) '\"' + (($s -replace '(\\\\*)\"', '$1$1\\\"') -replace '(\\\\+)$', '$1$1') + '\"' }; $list = @('exec', '--on', $machine) + $args | ForEach-Object { & $q $_ }; $p = Start-Process -FilePath hc -ArgumentList $list -NoNewWindow -Wait -PassThru -RedirectStandardOutput $out; exit $p.ExitCode",
  }, [out, machine, ...argv], { timeout: 120000 });
}
const MAX_ENTRIES = 1000;
const STAT_TTL_MS = 4000;
const statCache = new Map();

export function dataDir(name) {
  return `${appHome()}/data/docview/${name}`;
}

function normSlash(p) {
  return String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
}

// Relative path under appHome() (e.g. "data/docview/cache/foo.png"), or null if outside.
export function relAppPath(path) {
  const base = normSlash(appHome());
  const full = normSlash(path);
  if (!base || !full) return null;
  const win = localOS() === "windows";
  const bCmp = win ? base.toLowerCase() : base;
  const fCmp = win ? full.toLowerCase() : full;
  if (fCmp.startsWith(`${bCmp}/`)) return full.slice(base.length + 1);
  return null;
}

export function isInAppHome(path) {
  return relAppPath(path) !== null;
}

// Fast existence check: uses fs/promises.exists (0ms, no PowerShell) inside appHome().
export async function existsApp(path) {
  if (isInAppHome(path)) {
    return pathExists(path);
  }
  const st = await statFile(null, path);
  return Boolean(st && (st.dir || st.size > 0));
}

// Fast recursive remove inside appHome() using fs/promises (no PowerShell).
export async function removeAppPath(path) {
  if (!isInAppHome(path)) return removeLocal(path);
  try {
    if (!(await pathExists(path))) return;
    try {
      await unlink(path);
      return;
    } catch { /* likely a directory */ }
    const entries = await readdir(path, { withFileTypes: true }).catch(() => null);
    if (entries) {
      for (const e of entries) {
        await removeAppPath(`${path}/${e.name}`);
      }
      await rmdir(path).catch(() => {});
      return;
    }
  } catch { /* fall through */ }
  await removeLocal(path);
}

export function baseName(path) {
  return String(path).split(/[\\/]/).filter(Boolean).pop() ?? String(path);
}

export function extension(path) {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function join(dir, name) {
  if (!dir) return name;
  return /[\\/]$/.test(dir) ? dir + name : `${dir}/${name}`;
}

export function isAbsolute(path) {
  return /^([\\/]|[A-Za-z]:[\\/]|~)/.test(path);
}

export function keyOf(source, stat) {
  return createHash("sha256").update(`${source.on ?? ""}\0${source.path}\0${stat.size}\0${stat.mtime}`).digest("hex").slice(0, 32);
}

// [{ name, dir }], folders first, at most 1000.
export async function listFolder(on, path) {
  const r = await run(on, {
    unix: 'cd "$1" 2>/dev/null || { echo "Cannot open this folder" >&2; exit 1; }; n=0; for p in * .[!.]* ..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; case "$p" in .git|.DS_Store) continue;; esac; if [ -d "$p" ]; then printf "d\\t%s\\n" "$p"; else printf "f\\t%s\\n" "$p"; fi; n=$((n+1)); [ "$n" -ge "$2" ] && break; done; exit 0',
    win: "param($p, $max) Get-ChildItem -LiteralPath $p -Force | Where-Object { $_.Name -ne '.git' } | Select-Object -First ([int]$max) | ForEach-Object { if ($_.PSIsContainer) { \"d`t$($_.Name)\" } else { \"f`t$($_.Name)\" } }",
  }, [path, MAX_ENTRIES], { timeout: 30000 });
  if (r.code !== 0) throw new Error(why(r, "Cannot open this folder"));
  const out = [];
  for (const line of r.stdout.split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab < 1) continue;
    out.push({ name: line.slice(tab + 1), dir: line[0] === "d" });
  }
  return out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) : a.dir ? -1 : 1));
}

// { size, mtime, dir } or null when it isn't there. Memoized briefly to avoid
// redundant PowerShell spawns when reopening / switching back to a file.
export async function statFile(on, path, { fresh = false } = {}) {
  const cacheKey = `${on ?? ""}\0${path}`;
  if (!fresh) {
    const hit = statCache.get(cacheKey);
    if (hit && Date.now() - hit.at < STAT_TTL_MS) return hit.val;
  }
  const r = await run(on, {
    unix: '[ -e "$1" ] || exit 1; if [ -d "$1" ]; then echo "d 0 0"; else s=$(stat -c "%s %Y" "$1" 2>/dev/null || stat -f "%z %m" "$1") || exit 1; echo "f $s"; fi',
    win: "param($p) if (-not (Test-Path -LiteralPath $p)) { exit 1 }; $i = Get-Item -LiteralPath $p -Force; if ($i.PSIsContainer) { 'd 0 0' } else { \"f $($i.Length) $([DateTimeOffset]::new($i.LastWriteTimeUtc).ToUnixTimeSeconds())\" }",
  }, [path]).catch(() => null);
  if (!r || r.code !== 0) {
    statCache.delete(cacheKey);
    return null;
  }
  const [kind, size, mtime] = r.stdout.trim().split(/\s+/);
  if (!Number.isFinite(Number(size))) return null;
  const val = { dir: kind === "d", size: Number(size), mtime: Number(mtime) };
  statCache.set(cacheKey, { val, at: Date.now() });
  if (statCache.size > 400) statCache.delete(statCache.keys().next().value);
  return val;
}

export function invalidateStat(on, path) {
  statCache.delete(`${on ?? ""}\0${path}`);
}

export async function copyLocal(from, to) {
  const r = await run(null, {
    unix: 'cp -f "$1" "$2.tmp" && mv -f "$2.tmp" "$2"',
    win: "param($from, $to) Copy-Item -Force -LiteralPath $from -Destination \"$to.tmp\"; Move-Item -Force -LiteralPath \"$to.tmp\" -Destination $to",
  }, [from, to]);
  if (r.code !== 0) throw new Error(why(r, "Could not copy the file"));
  invalidateStat(null, to);
}

export async function removeLocal(path) {
  invalidateStat(null, path);
  await run(null, {
    unix: 'rm -rf -- "$1"',
    win: "param($p) Remove-Item -Recurse -Force -LiteralPath $p -ErrorAction SilentlyContinue",
  }, [path]).catch(() => {});
}

const fetching = new Map();

// A local path for the file: its own path here, or a cached copy of a remote one.
// onProgress(got, total) follows the transfer. limit refuses bigger files.
export async function localCopy(source, stat, onProgress, limit = PREVIEW_LIMIT) {
  if (!source.on) return source.path;
  if (limit && stat.size > limit) {
    const error = new Error("Too large to preview");
    error.code = "too-large";
    throw error;
  }
  const ext = extension(source.path);
  const key = keyOf(source, stat);
  const cache = dataDir("cache");
  const out = `${cache}/${key}${ext ? "." + ext : ""}`;
  if (await existsApp(out)) {
    const have = await statFile(null, out);
    if (have && have.size === stat.size) return out;
  }
  if (!fetching.has(out)) {
    const job = (async () => {
      const parts = `${out}.parts`;
      await removeAppPath(parts);
      await mkdir(parts, { recursive: true });
      const remoteOS = await osOf(source.on);
      for (let offset = 0, index = 0; offset < stat.size; offset += CHUNK, index++) {
        const argv = remoteOS === "windows"
          ? ["powershell", ...psArgs(READ_WIN, [source.path, offset, CHUNK].map(String))]
          : ["sh", "-c", READ_UNIX, "docview", source.path, String(offset / BLOCK), String(CHUNK / BLOCK)];
        const r = await hcToFile(source.on, argv, `${parts}/${index}`);
        const part = await statFile(null, `${parts}/${index}`, { fresh: true });
        if (r.code !== 0 || !(part?.size > 0)) throw new Error(why(r, `Could not read the file${remoteOS === "windows" ? "" : " (needs sh, dd and base64 there)"}`));
        onProgress?.(Math.min(stat.size, offset + CHUNK), stat.size);
      }
      const r = await run(null, {
        unix: 'out="$1"; dir="$2"; : > "$out.tmp" || exit 1; i=0; while [ -f "$dir/$i" ]; do base64 --decode < "$dir/$i" >> "$out.tmp" || base64 -d < "$dir/$i" >> "$out.tmp" || exit 1; i=$((i+1)); done; mv -f "$out.tmp" "$out" && rm -rf "$dir"',
        win: "param($out, $dir) $fs = [IO.File]::Create(\"$out.tmp\"); try { $i = 0; while (Test-Path -LiteralPath \"$dir/$i\") { $b = [Convert]::FromBase64String([IO.File]::ReadAllText(\"$dir/$i\")); $fs.Write($b, 0, $b.Length); $i++ } } finally { $fs.Close() }; Move-Item -Force -LiteralPath \"$out.tmp\" -Destination $out; Remove-Item -Recurse -Force -LiteralPath $dir",
      }, [out, parts], { timeout: 180000 });
      if (r.code !== 0) throw new Error(why(r, "Could not store the file"));
      const got = await statFile(null, out, { fresh: true });
      if (!got || got.size !== stat.size) throw new Error("The copy doesn't match the file's size");
      pruneCache();
      return out;
    })();
    fetching.set(out, job);
    job.then(() => fetching.delete(out), () => fetching.delete(out));
  }
  return fetching.get(out);
}

let prunedAt = 0;
// Keep the cache under 200 files and 1 GB, newest first.
export function pruneCache() {
  if (Date.now() - prunedAt < 60000) return;
  prunedAt = Date.now();
  run(null, {
    unix: 'cd "$1" 2>/dev/null || exit 0; n=0; total=0; ls -t | while IFS= read -r f; do n=$((n+1)); s=$(du -sk -- "$f" | cut -f1); total=$((total+s)); if [ "$n" -gt 200 ] || [ "$total" -gt 1000000 ]; then rm -rf -- "$f"; fi; done',
    win: "param($dir) if (-not (Test-Path -LiteralPath $dir)) { return }; $total = 0; $n = 0; Get-ChildItem -LiteralPath $dir | Sort-Object LastWriteTime -Descending | ForEach-Object { $n++; $total += $_.Length; if ($n -gt 200 -or $total -gt 1GB) { Remove-Item -Recurse -Force -LiteralPath $_.FullName } }",
  }, [dataDir("cache")]).catch(() => {});
}

// Open in the default app of this computer.
export async function openLocal(path) {
  const os = localOS();
  const r = await run(null, {
    unix: os === "macos" ? 'open "$1"' : 'command -v xdg-open >/dev/null || { echo "xdg-open is not installed" >&2; exit 1; }; (setsid xdg-open "$1" >/dev/null 2>&1 &) ; exit 0',
    win: "param($p) Start-Process -FilePath $p",
  }, [path]);
  if (r.code !== 0) throw new Error(why(r, "Could not open the file"));
}

// Copy into ~/Downloads without overwriting; returns where it went.
export async function saveToDownloads(path, name) {
  const r = await run(null, {
    unix: 'dir="$3/Downloads"; mkdir -p "$dir"; base="${2%.*}"; ext="${2##*.}"; [ "$base" = "$2" ] && ext="" || ext=".$ext"; dest="$dir/$2"; n=1; while [ -e "$dest" ]; do dest="$dir/$base ($n)$ext"; n=$((n+1)); done; cp "$1" "$dest" && printf %s "$dest"',
    win: "param($src, $name, $userHome) $dir = Join-Path $userHome 'Downloads'; New-Item -ItemType Directory -Force -Path $dir | Out-Null; $base = [IO.Path]::GetFileNameWithoutExtension($name); $ext = [IO.Path]::GetExtension($name); $dest = Join-Path $dir $name; $n = 1; while (Test-Path -LiteralPath $dest) { $dest = Join-Path $dir \"$base ($n)$ext\"; $n++ }; Copy-Item -LiteralPath $src -Destination $dest; [Console]::Out.Write($dest)",
  }, [path, name, home()]);
  if (r.code !== 0) throw new Error(why(r, "Could not save the file"));
  return r.stdout.trim();
}
