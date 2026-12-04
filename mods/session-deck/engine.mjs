import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const providers = ['agy', 'claude', 'codex', 'pi', 'opencode'];
const fields = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'total'];
const emptyTokens = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0 });
const emptyStats = () => ({ sessions: 0, ...emptyTokens(), costUsd: 0 });
const number = value => Number.isFinite(value) && value >= 0 ? value : 0;
const iso = value => {
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
};
const epochIso = value => (typeof value === 'number' && Number.isFinite(value) && value > 0 && value < 1e11) ? iso(value * 1000) : iso(value);

// Estimated USD per million tokens: uncached input, output (includes thinking),
// cache read, short-lived cache write. Family matches use a representative
// standard text rate; plan discounts, long context and storage are excluded.
// https://platform.claude.com/docs/en/about-claude/pricing
// https://developers.openai.com/api/docs/pricing
// https://ai.google.dev/gemini-api/docs/pricing
const prices = [
  [/fable|mythos/i, [8, 40, 0.4, 10]],
  [/opus-5[.-]5/i, [4, 20, 0.2, 5]],
  [/opus/i, [5, 25, 0.5, 6.25]],
  [/sonnet-5/i, [2, 10, 0.1, 2.5]],
  [/sonnet/i, [3, 15, 0.3, 3.75]],
  [/haiku-5/i, [0.1, 0.5, 0.005, 0.125]],
  [/haiku/i, [1, 5, 0.1, 1.25]],
  [/6\.2-astra/i, [8, 40, 0.4, 10]],
  [/astra/i, [10, 50, 1, 12.5]],
  [/terra/i, [1, 5, 0.05, 1.25]],
  [/luna/i, [0.1, 0.5, 0.01, 0.125]],
  [/sol/i, [2, 10, 0.1, 2.5]],
  [/\bo4-mini/i, [1.1, 4.4, 0.275, 1.1]],
  [/\bo3\b/i, [2, 8, 0.5, 2]],
  [/gpt-5/i, [1.75, 14, 0.175, 1.75]],
  [/neon/i, [3, 15, 0.15, 3]],
  [/flash/i, [0.3, 2.5, 0.03, 0.3]],
  [/gemini.*pro/i, [1.25, 10, 0.125, 1.25]],
  [/gpt-4\.1-mini|gpt-4o-mini/i, [0.4, 1.6, 0.1, 0.4]],
  [/gpt-4/i, [2, 8, 0.5, 2]],
  [/deepseek/i, [0.28, 0.42, 0.028, 0.28]],
  [/qwen/i, [0.4, 1.2, 0.04, 0.4]],
  [/kimi|moonshot/i, [0.6, 2.5, 0.15, 0.6]],
  [/glm/i, [0.5, 2, 0.1, 0.5]],
];
const familyFallback = { agy: 'neon', claude: 'sonnet', codex: 'sol', pi: 'sonnet', opencode: 'sonnet' };
function estimatedCost(provider, model, t) {
  const rates = prices.find(([re]) => re.test(model)) ?? prices.find(([re]) => re.test(familyFallback[provider]));
  const [input, output, read, write] = rates[1];
  return (t.input * input + t.output * output + t.cacheRead * read + t.cacheWrite * write) / 1e6;
}

function tokens(provider, raw) {
  if (!raw || typeof raw !== 'object') return emptyTokens();
  if (provider === 'pi' || provider === 'opencode') {
    const input = number(raw.input ?? raw.input_tokens);
    const output = number(raw.output ?? raw.output_tokens);
    const cacheRead = number(raw.cache?.read ?? raw.cacheRead ?? raw.cache_read_input_tokens ?? raw.cached_input_tokens);
    const cacheWrite = number(raw.cache?.write ?? raw.cacheWrite ?? raw.cache_creation_input_tokens ?? raw.cache_write_input_tokens);
    const reasoning = number(raw.reasoning ?? raw.thinking ?? raw.reasoning_output_tokens);
    const sum = input + output + cacheRead + cacheWrite + (provider === 'opencode' ? reasoning : 0);
    const rawTotal = number(raw.total ?? raw.totalTokens ?? raw.total_tokens);
    return { input, output, cacheRead, cacheWrite, reasoning, total: Math.max(rawTotal, sum) };
  }
  const input = number(raw.input_tokens);
  const cacheRead = number(raw.cache_read_input_tokens ?? raw.cached_input_tokens ?? raw.cache_read_tokens);
  const cacheWrite = number(raw.cache_creation_input_tokens ?? raw.cache_write_input_tokens);
  const output = number(raw.output_tokens);
  const reasoning = number(raw.reasoning_output_tokens ?? raw.output_tokens_details?.thinking_tokens);
  // Codex input already includes cached tokens. Both reasoning counters are
  // subsets of output. Expose disjoint input/cache categories for aggregation.
  const fresh = provider === 'codex' ? Math.max(0, input - cacheRead - cacheWrite) : input;
  return { input: fresh, output, cacheRead, cacheWrite, reasoning,
    total: provider === 'codex' && Number.isFinite(raw.total_tokens) ? raw.total_tokens : fresh + cacheRead + cacheWrite + output };
}

function add(target, t) {
  for (const key of fields) target[key] += t[key];
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(b => b && ['text', 'input_text', 'output_text'].includes(b.type))
    .map(b => typeof b.text === 'string' ? b.text : '').join('\n');
}
function cleanPrompt(text) {
  const request = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (request) return request[1].trim();
  return text.replace(/<(system-reminder|command-[\w-]+|local-command-[\w-]+|environment_context|INSTRUCTIONS)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/^# AGENTS\.md instructions[^\n]*$/gim, '').trim();
}
function titleOf(text) {
  return text.trim().split(/\r?\n/, 1)[0].trim().slice(0, 200);
}
function snippetOf(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/<\/?(?:hc|pasted_content|USER_REQUEST|ADDITIONAL_METADATA)\b[^>]*>/gi, ' ')
    .replace(/[#>*_`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

// Split bytes before UTF-8 decoding. A single large tool result can cross
// dozens of buffers. Keep its pieces without repeatedly copying the prefix.
function lineReader(visit) {
  let pending = [];
  function emit(end) {
    if (pending.length) {
      pending.push(end);
      const line = Buffer.concat(pending);
      pending = [];
      return visit(line);
    }
    if (end.length) return visit(end);
  }
  return {
    push(chunk) {
      let from = 0;
      for (let nl; (nl = chunk.indexOf(10, from)) !== -1; from = nl + 1) {
        if (emit(chunk.subarray(from, nl)) === false) return false;
      }
      if (from < chunk.length) pending.push(chunk.subarray(from));
      return true;
    },
    end() { if (pending.length) emit(Buffer.alloc(0)); },
  };
}

function readRange(fd, start, len) {
  const buf = Buffer.allocUnsafe(len);
  let n = 0;
  while (n < len) {
    const got = fs.readSync(fd, buf, n, len - n, start + n);
    if (!got) break;
    n += got;
  }
  return buf.subarray(0, n);
}

// For seekable rollouts inspect both ends first. Ordinals can prove which
// single oversized record straddles the gap. Opaque tool output needs no
// middle read. If the gap might contain turns or usage, scan it in chunks.
// Returns the byte offset immediately after the last newline processed so
// incremental rescans can resume without missing partially written tail rows.
function readPlain(file, size, visit, seek, startOffset = 0) {
  const fd = fs.openSync(file, 'r');
  let consumed = startOffset, stopped = false;
  const reader = lineReader(line => {
    if (visit(line) === false) { stopped = true; return false; }
  });
  function pushChunk(chunk, baseOffset) {
    const lastNl = chunk.lastIndexOf(10);
    if (lastNl !== -1) consumed = baseOffset + lastNl + 1;
    return reader.push(chunk);
  }
  try {
    let pos = startOffset, end = size, tail;
    if (startOffset === 0 && seek && size > 80 * 1024) {
      const head = readRange(fd, 0, 16 * 1024);
      tail = readRange(fd, size - 64 * 1024, 64 * 1024);
      end = size - tail.length;
      pos = head.length;
      const fragment = head.subarray(head.lastIndexOf(10) + 1).toString('utf8', 0, 1024);
      const suffix = tail.indexOf(10);
      const next = suffix >= 0 ? tail.toString('utf8', suffix + 1, suffix + 1025) : '';
      const ordinal = fragment.match(/^\s*\{"timestamp":"[^"]*","ordinal":(\d+),"type":"response_item","payload":\{"type":"(?:function_call_output|custom_tool_call_output|reasoning)"/);
      const after = next.match(/^\s*\{"timestamp":"[^"]*","ordinal":(\d+),/);
      if (ordinal && after && Number(after[1]) === Number(ordinal[1]) + 1) {
        if (!pushChunk(head.subarray(0, head.lastIndexOf(10) + 1), 0)) return consumed;
        tail = tail.subarray(suffix + 1);
        pos = end;
      } else if (!pushChunk(head, 0)) return consumed;
    }
    while (pos < end) {
      const chunk = readRange(fd, pos, Math.min(end - pos, 512 * 1024));
      if (!chunk.length || !pushChunk(chunk, pos)) return consumed;
      pos += chunk.length;
    }
    if (!tail || pushChunk(tail, end)) {
      // Only flush an unterminated trailing line on full/preview reads; keep consumed at last newline
      // so a later append completes any partial JSON line cleanly.
      reader.end();
    }
    return stopped ? startOffset : consumed;
  } finally { fs.closeSync(fd); }
}

async function readRows(file, size, provider, callback, preview = false, startOffset = 0) {
  function visit(line) {
    // Most bytes in real histories are tools, environment snapshots and
    // request blobs. Discard common opaque records before decoding their JSON.
    const prefix = line.toString('utf8', 0, 185);
    if (provider === 'claude' && /^\{"type":"(?:api-request|attachment|file-history-snapshot|progress|data-flow-records)/.test(prefix)) return;
    if (provider === 'codex' && /"type":"(?:function_call_output|custom_tool_call_output|reasoning|compaction|world_state|additional_tools|function_call|custom_tool_call)"/.test(prefix)) return;
    let row;
    try { row = JSON.parse(line.toString('utf8')); } catch { return; } // Includes partially appended JSON.
    if (row && typeof row === 'object') return callback(row);
  }
  if (!file.endsWith('.zst')) return readPlain(file, size, visit, provider === 'codex' && !preview && startOffset === 0, startOffset);
  const reader = lineReader(visit);
  const input = fs.createReadStream(file);
  const decoder = zlib.createZstdDecompress();
  input.on('error', err => decoder.destroy(err));
  try {
    for await (const chunk of input.pipe(decoder)) if (!reader.push(chunk)) return 0;
    reader.end();
    return size;
  } finally { input.destroy(); decoder.destroy(); }
}

function newRecord(provider, file, id) {
  return { id, provider, title: '', snippet: '', cwd: '', model: '', createdAt: '', updatedAt: '', turns: 0,
    path: file, canResume: true, canFork: provider !== 'agy', rateLimits: null, buckets: new Map() };
}
function timeRange(record, time) {
  const ts = iso(time);
  if (ts && (!record.createdAt || record.createdAt > ts)) record.createdAt = ts;
  if (ts && record.updatedAt < ts) record.updatedAt = ts;
  return ts;
}
function addBucket(map, day, model, usage, cost = 0) {
  const key = day + '\t' + model;
  let bucket = map.get(key);
  if (!bucket) { bucket = { day, model, ...emptyTokens() }; map.set(key, bucket); }
  add(bucket, usage);
  if (cost > 0) bucket.costUsd = (bucket.costUsd || 0) + cost;
}
function finalize(record, fallback) {
  record.createdAt ||= fallback;
  record.updatedAt ||= record.createdAt;
  record.model ||= 'unknown';
  record.buckets = Array.from(record.buckets.values());
  return record;
}

function hydrateRecord(base, provider, file, id) {
  if (!base) return newRecord(provider, file, id);
  const buckets = new Map();
  for (const b of base.buckets || []) buckets.set(b.day + '\t' + b.model, { ...b });
  return { ...base, path: file, buckets };
}
function packTokens(t) { return [t.input, t.output, t.cacheRead, t.cacheWrite, t.reasoning, t.total]; }
function unpackTokens(a) {
  if (!Array.isArray(a)) return a;
  return { input: a[0] || 0, output: a[1] || 0, cacheRead: a[2] || 0, cacheWrite: a[3] || 0, reasoning: a[4] || 0, total: a[5] || 0 };
}

async function parseAgy(file, stat, id, prevCached = null) {
  const startOffset = prevCached && prevCached.consumed > 0 && stat.size >= prevCached.consumed ? prevCached.consumed : 0;
  const r = hydrateRecord(startOffset ? prevCached.record : null, 'agy', file, id);
  const consumed = await readRows(file, stat.size, 'agy', e => {
    const ts = timeRange(r, e.created_at);
    if (e.type === 'USER_INPUT') {
      r.turns++;
      const prompt = cleanPrompt(messageText(e.content));
      if (prompt) {
        r.title ||= titleOf(prompt);
        r.snippet ||= snippetOf(prompt);
      }
    } else if (e.type === 'PLANNER_RESPONSE') {
      r.model = e.model || r.model;
      const reply = snippetOf(messageText(e.content));
      if (reply && (!r.snippet || r.snippet === r.title)) r.snippet = reply;
      addBucket(r.buckets, (ts || iso(stat.mtimeMs)).slice(0, 10), r.model || 'unknown', tokens('agy', e));
    }
  }, false, startOffset);
  return { record: finalize(r, iso(stat.mtimeMs)), consumed };
}

async function parseClaude(file, stat, id, prevCached = null) {
  const startOffset = prevCached && prevCached.consumed > 0 && stat.size >= prevCached.consumed && prevCached.record ? prevCached.consumed : 0;
  const r = hydrateRecord(startOffset ? prevCached.record : null, 'claude', file, id);
  const messages = new Map(), requestKeys = new Map();
  if (startOffset && Array.isArray(prevCached.record.messages)) {
    for (const row of prevCached.record.messages) messages.set(row[0], [row[0], row[1], row[2], unpackTokens(row[3])]);
  }
  let custom = startOffset ? (prevCached.meta?.custom || '') : '';
  let summary = startOffset ? (prevCached.meta?.summary || '') : '';
  let isMain = startOffset ? Boolean(prevCached.meta?.isMain ?? true) : false;
  let sidechain = startOffset ? Boolean(prevCached.meta?.sidechain) : false;
  const consumed = await readRows(file, stat.size, 'claude', e => {
    custom = e.customTitle || custom;
    summary = e.summary || summary;
    if (e.type !== 'user' && e.type !== 'assistant') return;
    if (e.isSidechain) { sidechain = true; return; }
    isMain = true;
    r.id = e.sessionId || r.id;
    r.cwd = e.cwd || r.cwd;
    const ts = timeRange(r, e.timestamp) || iso(stat.mtimeMs);
    const m = e.message;
    if (e.type === 'user') {
      const prompt = !e.isMeta && cleanPrompt(messageText(m?.content));
      if (prompt) {
        r.turns++;
        r.title ||= titleOf(prompt);
        r.snippet ||= snippetOf(prompt);
      }
      return;
    }
    const reply = snippetOf(messageText(m?.content));
    if (reply && (!r.snippet || r.snippet === r.title)) r.snippet = reply;
    if (!m?.usage || m.model === '<synthetic>') return;
    r.model = m.model || r.model;
    // A request id is a fallback for old records without a message id.
    const request = e.requestId;
    const key = m.id || requestKeys.get(request) || request || e.uuid || file + '#' + messages.size;
    let prev = messages.get(key);
    if (m.id && request) {
      if (!prev && messages.has(request)) { prev = messages.get(request); messages.delete(request); }
      requestKeys.set(request, m.id);
    }
    const t = tokens('claude', m.usage);
    if (prev) {
      for (const k of fields) t[k] = Math.max(t[k], prev[3][k]);
      t.total = t.input + t.output + t.cacheRead + t.cacheWrite;
    }
    messages.set(key, [key, prev?.[1] ?? ts.slice(0, 10), m.model || prev?.[2] || 'unknown', t]);
  }, false, startOffset);
  if (!isMain && sidechain) return { record: null, consumed };
  r.title = titleOf(custom || summary || r.title);
  r.messages = [...messages.values()].map(([k, d, m, t]) => [k, d, m, packTokens(t)]);
  return { record: finalize(r, iso(stat.mtimeMs)), consumed, meta: { custom, summary, isMain, sidechain } };
}

function codexMessage(e) {
  const p = e.payload;
  if (e.type === 'response_item' && ['user','assistant'].includes(p?.role)) {
    return { role: p.role, text: messageText(p.content), source: 'response' };
  }
  if (e.type === 'event_msg' && ['user_message','agent_message'].includes(p?.type)) {
    return { role: p.type === 'user_message' ? 'user' : 'assistant', text: messageText(p.message), source: 'event' };
  }
}

// Codex may serialize one utterance twice (event_msg and response_item).
// Only pair opposite representations; repeated identical user turns are valid.
function uniqueCodexMessage(last, e) {
  const msg = codexMessage(e);
  if (!msg) return;
  if (msg.role === 'user') msg.text = cleanPrompt(msg.text);
  if (!msg.text) return;
  if (last.source && last.source !== msg.source && last.role === msg.role && last.text === msg.text) {
    last.source = '';
    return;
  }
  Object.assign(last, msg);
  return msg;
}
async function parseCodex(file, stat, id, prevCached = null) {
  const canResume = prevCached && !file.endsWith('.zst') && prevCached.consumed > 0 && stat.size >= prevCached.consumed && prevCached.record;
  const startOffset = canResume ? prevCached.consumed : 0;
  const r = hydrateRecord(startOffset ? prevCached.record : null, 'codex', file, id);
  let prev = startOffset && prevCached.meta?.prev ? unpackTokens(prevCached.meta.prev) : emptyTokens();
  let metaTime = startOffset ? (prevCached.meta?.metaTime || '') : '';
  const last = {};
  const consumed = await readRows(file, stat.size, 'codex', e => {
    const p = e.payload;
    if (!p) return;
    const ts = timeRange(r, e.timestamp);
    if (e.type === 'session_meta') {
      r.id = p.id || r.id;
      r.cwd = p.cwd || r.cwd;
      metaTime = iso(p.timestamp) || metaTime;
    } else if (e.type === 'turn_context') {
      r.model = p.model || r.model;
      r.cwd ||= p.cwd || '';
    } else if (e.type === 'event_msg' && p.type === 'token_count') {
      if (p.rate_limits && (p.rate_limits.primary || p.rate_limits.secondary)) {
        const rts = ts || iso(stat.mtimeMs);
        if (!r.rateLimits || rts >= r.rateLimits.at) {
          r.rateLimits = {
            at: rts,
            limitId: p.rate_limits.limit_id || 'codex',
            primary: p.rate_limits.primary || null,
            secondary: p.rate_limits.secondary || null,
            credits: p.rate_limits.credits || null,
          };
        }
      }
      if (p.info?.total_token_usage) {
        const cumulative = tokens('codex', p.info.total_token_usage);
        const delta = emptyTokens();
        for (const k of fields) delta[k] = cumulative[k] - prev[k];
        if (delta.total < 0) {
          // A restarted counter supersedes the earlier snapshot for this file.
          r.buckets.clear();
          Object.assign(delta, cumulative);
        }
        if (fields.some(k => delta[k])) addBucket(r.buckets, (ts || iso(stat.mtimeMs)).slice(0, 10), r.model || 'unknown', delta);
        prev = cumulative;
      }
    } else {
      const msg = uniqueCodexMessage(last, e);
      if (msg?.role === 'user') {
        r.turns++;
        r.title ||= titleOf(msg.text);
        r.snippet ||= snippetOf(msg.text);
      } else if (msg?.role === 'assistant') {
        const reply = snippetOf(msg.text);
        if (reply && (!r.snippet || r.snippet === r.title)) r.snippet = reply;
      }
    }
  }, false, startOffset);
  r.createdAt = metaTime || r.createdAt;
  return { record: finalize(r, iso(stat.mtimeMs)), consumed, meta: { prev: packTokens(prev), metaTime } };
}

async function parsePi(file, stat, id, prevCached = null) {
  const startOffset = prevCached && prevCached.consumed > 0 && stat.size >= prevCached.consumed && prevCached.record ? prevCached.consumed : 0;
  const r = hydrateRecord(startOffset ? prevCached.record : null, 'pi', file, id);
  let custom = startOffset ? (prevCached.meta?.custom || '') : '';
  const consumed = await readRows(file, stat.size, 'pi', e => {
    if (e.type === 'session') {
      r.id = e.id || r.id;
      r.cwd = e.cwd || r.cwd;
      timeRange(r, e.timestamp);
    } else if (e.type === 'session_info') {
      if (typeof e.name === 'string' && e.name.trim()) custom = e.name.trim();
    } else if (e.type === 'model_change') {
      r.model = e.modelId || e.model || r.model;
    } else if (e.type === 'message' && e.message && typeof e.message === 'object') {
      const m = e.message;
      const ts = timeRange(r, e.timestamp ?? m.timestamp) || iso(stat.mtimeMs);
      if (m.role === 'user') {
        const prompt = cleanPrompt(messageText(m.content));
        if (prompt) {
          r.turns++;
          r.title ||= titleOf(prompt);
          r.snippet ||= snippetOf(prompt);
        }
      } else if (m.role === 'assistant') {
        const reply = snippetOf(messageText(m.content));
        if (reply && (!r.snippet || r.snippet === r.title)) r.snippet = reply;
        const model = m.model || r.model || 'unknown';
        if (m.model) r.model = m.model;
        if (m.usage && typeof m.usage === 'object') {
          const t = tokens('pi', m.usage);
          const reported = number(typeof m.usage.cost === 'object' ? m.usage.cost?.total : m.usage.cost);
          if (fields.some(k => t[k])) addBucket(r.buckets, ts.slice(0, 10), model, t, reported);
        }
      }
    }
  }, false, startOffset);
  if (custom) r.title = titleOf(custom);
  return { record: finalize(r, iso(stat.mtimeMs)), consumed, meta: { custom } };
}

function entries(dir, warnings) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) {
    if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') warnings.push(`Cannot list ${dir}: ${e.message}`);
    return [];
  }
}
function fileStat(file) {
  return fs.statSync(file, { throwIfNoEntry: false });
}
async function openSqlite(file) {
  const { DatabaseSync } = await import('node:sqlite');
  try { return new DatabaseSync(file, { readOnly: true }); }
  catch (err) {
    // A checkpointed WAL database on read-only storage cannot create its
    // shared-memory sidecar. Immutable mode is safe only without a live WAL.
    if (fileStat(file + '-wal')?.size) throw err;
    return new DatabaseSync(pathToFileURL(file).href + '?immutable=1', { readOnly: true });
  }
}
function workspace(uris) {
  try {
    const [uri] = JSON.parse(uris);
    const url = new URL(uri);
    if (url.protocol !== 'file:') return '';
    let p = decodeURIComponent(url.pathname);
    if (process.platform === 'win32') {
      p = p.replace(/^\/([a-z]):/i, (_, drive) => drive.toUpperCase() + ':').replaceAll('/', '\\');
      if (url.hostname) p = '\\\\' + url.hostname + p;
    }
    return p;
  } catch { return ''; }
}
async function agyIndex(home, warnings) {
  const rows = new Map(), file = path.join(home, 'conversation_summaries.db');
  if (!fs.existsSync(file)) return rows;
  let db;
  try {
    db = await openSqlite(file);
    const columns = db.prepare('PRAGMA table_info(conversation_summaries)').all().map(c => c.name);
    const select = ['conversation_id','parent_conversation_id','title','preview','workspace_uris','last_modified_time','created_at']
      .filter(c => columns.includes(c)).join(',');
    for (const row of db.prepare('SELECT ' + select + ' FROM conversation_summaries').all()) rows.set(row.conversation_id, row);
  } catch (e) { warnings.push(`Antigravity metadata unavailable; using transcripts (${e.code || e.message}).`); }
  finally { db?.close(); }
  return rows;
}
function openCodeDirs() {
  const dirs = new Set();
  if (process.env.OPENCODE_DATA) dirs.add(process.env.OPENCODE_DATA);
  if (process.env.XDG_DATA_HOME) dirs.add(path.join(process.env.XDG_DATA_HOME, 'opencode'));
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) dirs.add(path.join(process.env.LOCALAPPDATA, 'opencode'));
    if (process.env.APPDATA) dirs.add(path.join(process.env.APPDATA, 'opencode'));
  }
  dirs.add(path.join(os.homedir(), '.local', 'share', 'opencode'));
  return [...dirs];
}
async function loadOpenCodeDb(dbFile, old, fresh, warnings) {
  const stat = fileStat(dbFile);
  if (!stat?.isFile()) return { records: [], dirty: false };
  const wal = fileStat(dbFile + '-wal');
  const sig = `${stat.mtimeMs}:${stat.size}:${wal?.mtimeMs || 0}:${wal?.size || 0}`;
  const cached = old[dbFile];
  if (cached?.sig === sig && Array.isArray(cached.records)) {
    fresh[dbFile] = cached;
    return { records: cached.records, dirty: false };
  }
  let db;
  try {
    db = await openSqlite(dbFile);
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name));
    if (!tables.has('session') || !tables.has('message')) return { records: [], dirty: false };
    const sCols = new Set(db.prepare('PRAGMA table_info(session)').all().map(c => c.name));
    const mCols = new Set(db.prepare('PRAGMA table_info(message)').all().map(c => c.name));
    const sSelect = ['id', 'parent_id', 'title', 'directory', 'time_created', 'time_updated'].filter(c => sCols.has(c)).join(',');
    const mSelect = ['id', 'session_id', 'time_created', 'data'].filter(c => mCols.has(c)).join(',');
    const byId = new Map(), parents = new Map();
    for (const row of db.prepare('SELECT ' + sSelect + ' FROM session').all()) {
      if (!row.id) continue;
      if (row.parent_id) parents.set(row.id, row.parent_id);
      const r = newRecord('opencode', dbFile + '#' + row.id, row.id);
      r.title = typeof row.title === 'string' ? row.title : '';
      r.cwd = typeof row.directory === 'string' ? row.directory : '';
      r.createdAt = epochIso(row.time_created);
      r.updatedAt = epochIso(row.time_updated) || r.createdAt;
      byId.set(row.id, r);
    }
    const rootOf = id => {
      let cur = id;
      const seen = new Set();
      while (parents.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        const p = parents.get(cur);
        if (!byId.has(p)) break;
        cur = p;
      }
      return cur;
    };
    for (const row of db.prepare('SELECT ' + mSelect + ' FROM message').all()) {
      const target = byId.get(rootOf(row.session_id));
      if (!target || !row.data) continue;
      let d;
      try { d = JSON.parse(row.data); } catch { continue; }
      const ts = timeRange(target, epochIso(d.time?.completed ?? d.time?.created ?? row.time_created)) || target.updatedAt || iso(stat.mtimeMs);
      if (d.role === 'user') {
        if (row.session_id === target.id) target.turns++;
        continue;
      }
      if (d.role === 'assistant') {
        const model = d.modelID || d.model?.modelID || d.model?.id || target.model || 'unknown';
        if (model !== 'unknown') target.model = model;
        if (d.tokens && typeof d.tokens === 'object') {
          const t = tokens('opencode', d.tokens);
          const reported = number(d.cost);
          if (fields.some(k => t[k])) addBucket(target.buckets, ts.slice(0, 10), model, t, reported);
        }
      }
    }
    if (tables.has('part')) {
      const pCols = new Set(db.prepare('PRAGMA table_info(part)').all().map(c => c.name));
      if (pCols.has('session_id') && pCols.has('data')) {
        const order = pCols.has('time_created') ? ' ORDER BY time_created ASC' : '';
        for (const row of db.prepare('SELECT session_id, data FROM part' + order).all()) {
          const target = byId.get(row.session_id);
          if (!target || target.snippet) continue;
          let d;
          try { d = JSON.parse(row.data); } catch { continue; }
          if (d?.type === 'text' && typeof d.text === 'string' && !d.synthetic && !d.ignored) {
            const s = snippetOf(cleanPrompt(d.text));
            if (s && s !== target.title) target.snippet = s;
          }
        }
      }
    }
    const list = [];
    for (const [id, r] of byId) {
      if (parents.has(id) && byId.has(parents.get(id))) continue;
      list.push(finalize(r, iso(stat.mtimeMs)));
    }
    fresh[dbFile] = { sig, records: list };
    return { records: list, dirty: true };
  } catch (e) {
    warnings.push(`Cannot read OpenCode database ${dbFile}: ${e.message}`);
    return { records: [], dirty: false };
  } finally { db?.close(); }
}
function loadOpenCodeLegacy(storageDir, old, fresh, warnings) {
  const sessionRoot = path.join(storageDir, 'session');
  if (!fileStat(sessionRoot)?.isDirectory()) return { records: [], dirty: false };
  const msgRoot = path.join(storageDir, 'message');
  const partRoot = path.join(storageDir, 'part');
  const byId = new Map(), parents = new Map();
  let dirty = false;
  for (const proj of entries(sessionRoot, warnings)) {
    if (!proj.isDirectory()) continue;
    const projDir = path.join(sessionRoot, proj.name);
    for (const f of entries(projDir, warnings)) {
      if (!f.isFile() || !f.name.endsWith('.json')) continue;
      const file = path.join(projDir, f.name);
      try {
        const sStat = fileStat(file);
        if (!sStat?.isFile()) continue;
        const s = JSON.parse(fs.readFileSync(file, 'utf8'));
        const id = s.id || f.name.slice(0, -5);
        const mDir = path.join(msgRoot, id);
        const mFiles = entries(mDir, warnings).filter(x => x.isFile() && x.name.endsWith('.json'));
        let maxMtime = sStat.mtimeMs;
        for (const mf of mFiles) { const st = fileStat(path.join(mDir, mf.name)); if (st && st.mtimeMs > maxMtime) maxMtime = st.mtimeMs; }
        const sig = `${sStat.mtimeMs}:${mFiles.length}:${maxMtime}`;
        if (s.parentID) parents.set(id, s.parentID);
        const cached = old[file];
        if (cached?.sig === sig && cached.record) {
          fresh[file] = cached;
          byId.set(id, hydrateRecord(cached.record, 'opencode', file, id));
          continue;
        }
        const r = newRecord('opencode', file, id);
        r.title = typeof s.title === 'string' ? s.title : '';
        r.cwd = typeof s.directory === 'string' ? s.directory : '';
        r.createdAt = epochIso(s.time?.created) || iso(sStat.mtimeMs);
        r.updatedAt = epochIso(s.time?.updated) || r.createdAt;
        for (const mf of mFiles) {
          try {
            const m = JSON.parse(fs.readFileSync(path.join(mDir, mf.name), 'utf8'));
            const ts = timeRange(r, epochIso(m.time?.completed ?? m.time?.created)) || r.updatedAt;
            if (m.role === 'user') {
              r.turns++;
              if (!r.snippet && m.id) {
                for (const pf of entries(path.join(partRoot, m.id), warnings)) {
                  if (!pf.isFile() || !pf.name.endsWith('.json')) continue;
                  try {
                    const pt = JSON.parse(fs.readFileSync(path.join(partRoot, m.id, pf.name), 'utf8'));
                    if (pt?.type === 'text' && typeof pt.text === 'string' && !pt.synthetic && !pt.ignored) {
                      const sn = snippetOf(cleanPrompt(pt.text));
                      if (sn && sn !== r.title) { r.snippet = sn; break; }
                    }
                  } catch {}
                }
              }
            } else if (m.role === 'assistant') {
              const model = m.modelID || m.model?.modelID || m.model?.id || r.model || 'unknown';
              if (model !== 'unknown') r.model = model;
              if (m.tokens && typeof m.tokens === 'object') {
                const t = tokens('opencode', m.tokens);
                const reported = number(m.cost);
                if (fields.some(k => t[k])) addBucket(r.buckets, ts.slice(0, 10), model, t, reported);
              }
            }
          } catch {}
        }
        const fin = finalize(r, iso(sStat.mtimeMs));
        fresh[file] = { sig, record: fin };
        dirty = true;
        byId.set(id, hydrateRecord(fin, 'opencode', file, id));
      } catch (e) { warnings.push(`Cannot scan OpenCode session ${file}: ${e.message}`); }
    }
  }
  // Roll child sub-agent buckets into root parent when present.
  for (const [id, r] of byId) {
    if (!parents.has(id)) continue;
    let cur = id;
    const seen = new Set();
    while (parents.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      const p = parents.get(cur);
      if (!byId.has(p)) break;
      cur = p;
    }
    if (cur !== id) {
      const parent = byId.get(cur);
      for (const b of r.buckets.values()) addBucket(parent.buckets, b.day, b.model, b, b.costUsd || 0);
      if (r.updatedAt > parent.updatedAt) parent.updatedAt = r.updatedAt;
    }
  }
  const list = [];
  for (const [id, r] of byId) {
    if (parents.has(id) && byId.has(parents.get(id))) continue;
    list.push(finalize(r, r.updatedAt || iso(0)));
  }
  return { records: list, dirty };
}
function discover(roots, agyRows, warnings) {
  const files = [];
  const brain = path.join(roots.agy, 'brain');
  const ids = new Set([...agyRows.keys(), ...entries(brain, warnings).filter(e => e.isDirectory()).map(e => e.name)]);
  for (const id of ids) {
    if (!id || /[\\/]/.test(id) || id === '.' || id === '..' || agyRows.get(id)?.parent_conversation_id) continue;
    files.push(['agy', path.join(brain, id, '.system_generated', 'logs', 'transcript.jsonl'), id]);
  }
  const projects = path.join(roots.claude, 'projects');
  for (const project of entries(projects, warnings)) {
    if (!project.isDirectory()) continue;
    const dir = path.join(projects, project.name);
    for (const e of entries(dir, warnings)) {
      // Legacy sidechains are flat agent-<hex> files with the parent's
      // sessionId. Newer Claude versions place them under subagents/.
      if (e.isFile() && e.name.endsWith('.jsonl') && !/^(?:workflow-)?agent-[a-f\d]+\.jsonl$/i.test(e.name))
        files.push(['claude', path.join(dir, e.name), e.name.slice(0, -6)]);
    }
  }
  let skipped = 0;
  function rollouts(dir) {
    for (const e of entries(dir, warnings)) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) { rollouts(file); continue; }
      if (!e.isFile() || !/^rollout-.*\.jsonl(?:\.zst)?$/.test(e.name)) continue;
      if (e.name.endsWith('.zst') && !zlib.createZstdDecompress) { skipped++; continue; }
      files.push(['codex', file, e.name.replace(/^rollout-|\.jsonl(?:\.zst)?$/g, '')]);
    }
  }
  rollouts(path.join(roots.codex, 'sessions'));
  if (skipped) warnings.push(`Skipped ${skipped} compressed Codex rollouts; this Node runtime lacks zstd.`);
  function piSessions(dir) {
    for (const e of entries(dir, warnings)) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) { piSessions(file); continue; }
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
      files.push(['pi', file, e.name.slice(0, -6)]);
    }
  }
  piSessions(roots.piSessions);
  return files;
}

function readCache(file) {
  try {
    const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cache.version === 3 && cache.files && typeof cache.files === 'object') return cache.files;
  } catch { /* missing, interrupted or obsolete cache */ }
  return {};
}
function saveCache(file, files, warnings) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify({ version: 3, files }), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } catch (e) { warnings.push(`Cache could not be saved: ${e.message}`); }
  finally { try { fs.unlinkSync(tmp); } catch { /* renamed or never created */ } }
}

async function codexTitles(home, warnings) {
  const index = path.join(home, 'session_index.jsonl'), titles = new Map();
  try {
    const stat = fileStat(index);
    if (stat) await readRows(index, stat.size, '', e => {
      if (e.id && (e.thread_name || e.title)) titles.set(e.id, e.thread_name || e.title);
    });
  } catch (e) { warnings.push(`Cannot read Codex session index: ${e.message}`); }
  return titles;
}

async function loadRecords(warnings) {
  const piBase = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent');
  const roots = { agy: process.env.AGY_HOME || path.join(os.homedir(), '.gemini', 'antigravity-cli'),
    claude: process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
    codex: process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
    piSessions: process.env.PI_CODING_AGENT_SESSION_DIR || path.join(piBase, 'sessions') };
  const cacheDir = process.env.SESSION_DECK_CACHE_DIR || path.join(os.tmpdir(), 'herdr-session-deck' + (process.getuid ? '-' + process.getuid() : ''));
  const cacheFile = path.join(cacheDir, 'cache-v3.json');
  const old = readCache(cacheFile), fresh = Object.create(null);
  const index = await agyIndex(roots.agy, warnings), titles = await codexTitles(roots.codex, warnings);
  const parsers = { agy: parseAgy, claude: parseClaude, codex: parseCodex, pi: parsePi };
  const records = new Map();
  let dirty = false;
  function upsertRecord(provider, r) {
    r = { ...r };
    r.title = titleOf(r.title) || r.id;
    if (r.snippet === r.title) r.snippet = '';
    r.project = (r.cwd || '').split(/[\\/]/).filter(Boolean).at(-1) || '';
    const key = provider + '\t' + r.id;
    const existing = records.get(key);
    if (!existing || r.updatedAt > existing.updatedAt ||
      (r.updatedAt === existing.updatedAt && existing.path.endsWith('.zst'))) records.set(key, r);
  }
  for (const [provider, file, id] of discover(roots, index, warnings)) {
    try {
      const stat = fileStat(file), metadata = provider === 'agy' && index.get(id);
      let r;
      if (stat?.isFile()) {
        const cached = old[file];
        if (cached?.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          fresh[file] = cached;
        } else {
          const parsed = await parsers[provider](file, stat, id, cached);
          fresh[file] = { mtimeMs: stat.mtimeMs, size: stat.size, consumed: parsed.consumed, meta: parsed.meta, record: parsed.record };
          dirty = true;
        }
        r = fresh[file].record;
      } else if (metadata) {
        r = finalize(newRecord('agy', file, id), iso(metadata.created_at || metadata.last_modified_time) || iso(0));
      }
      if (!r) continue;
      // Overlay indexes without persisting their values in transcript caches.
      r = { ...r };
      if (metadata) {
        r.title = metadata.title || r.title;
        if (metadata.preview && (!r.snippet || r.snippet === r.title)) r.snippet = snippetOf(metadata.preview);
        r.cwd = workspace(metadata.workspace_uris) || r.cwd;
        const modified = iso(metadata.last_modified_time);
        if (modified > r.updatedAt) r.updatedAt = modified;
      } else if (provider === 'codex') r.title = titles.get(r.id) || r.title;
      upsertRecord(provider, r);
    } catch (e) { warnings.push(`Cannot scan ${file}: ${e.message}`); }
  }
  // OpenCode: SQLite opencode.db (current) + legacy JSON storage/
  const seenDb = new Set();
  const dbFiles = process.env.OPENCODE_DB ? [process.env.OPENCODE_DB] : openCodeDirs().map(d => path.join(d, 'opencode.db'));
  for (const dbFile of dbFiles) {
    const norm = path.resolve(dbFile);
    if (seenDb.has(norm)) continue;
    seenDb.add(norm);
    const res = await loadOpenCodeDb(dbFile, old, fresh, warnings);
    if (res.dirty) dirty = true;
    for (const r of res.records) upsertRecord('opencode', r);
  }
  const seenStorage = new Set();
  for (const dir of openCodeDirs()) {
    const stDir = path.resolve(path.join(dir, 'storage'));
    if (seenStorage.has(stDir)) continue;
    seenStorage.add(stDir);
    const res = loadOpenCodeLegacy(stDir, old, fresh, warnings);
    if (res.dirty) dirty = true;
    for (const r of res.records) upsertRecord('opencode', r);
  }
  if (dirty || Object.keys(old).length !== Object.keys(fresh).length) saveCache(cacheFile, fresh, warnings);
  return [...records.values()];
}

function aggregate(records, days, now) {
  // Calendar-day buckets are UTC, including the current partial day.
  const todayDay = now.slice(0, 10);
  const cutoff = days === 'all' ? '' : iso(Date.parse(todayDay) - (Number(days) - 1) * 86400000).slice(0, 10);
  const cutoff7d = iso(Date.parse(todayDay) - 6 * 86400000).slice(0, 10);
  const totals = emptyStats(), byProvider = Object.fromEntries(providers.map(p => [p, emptyStats()]));
  const rolling = {
    last7d: Object.fromEntries(providers.map(p => [p, { total: 0, costUsd: 0 }])),
    today: Object.fromEntries(providers.map(p => [p, { total: 0, costUsd: 0 }])),
  };
  let latestCodexLimit = null;
  const byDay = new Map(), byModel = new Map(), seenClaude = new Set();
  // Claude forked histories may retain their parent's message IDs. Give the
  // original (oldest) transcript credit exactly once across the usage cards.
  records.sort((a,b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  for (const r of records) {
    const { provider } = r;
    if (provider === 'codex' && r.rateLimits && (!latestCodexLimit || r.rateLimits.at >= latestCodexLimit.at)) {
      latestCodexLimit = r.rateLimits;
    }
    const seenModels = new Set();
    function countModel(model) {
      const key = provider + '\t' + model;
      let row = byModel.get(key);
      if (!row) { row = { provider, model, ...emptyStats() }; byModel.set(key, row); }
      if (!seenModels.has(model)) { row.sessions++; seenModels.add(model); }
      return row;
    }
    function credit(day, model, t, reportedCost = 0) {
      const price = reportedCost > 0 ? reportedCost : estimatedCost(provider, model, t);
      if (day >= cutoff7d) {
        rolling.last7d[provider].total += t.total;
        rolling.last7d[provider].costUsd += price;
      }
      if (day === todayDay) {
        rolling.today[provider].total += t.total;
        rolling.today[provider].costUsd += price;
      }
      if (day < cutoff) return;
      for (const row of [totals, byProvider[provider], countModel(model)]) {
        add(row, t); row.costUsd += price;
      }
      let d = byDay.get(day);
      if (!d) { d = { day, ...Object.fromEntries(providers.map(p => [p, 0])), total: 0, costUsd: 0 }; byDay.set(day, d); }
      d[provider] += t.total; d.total += t.total; d.costUsd += price;
    }
    const all = emptyTokens();
    let cost = 0;
    if (provider === 'claude') {
      for (const [key, day, model, rawT] of r.messages || []) {
        const t = unpackTokens(rawT);
        add(all, t);
        cost += estimatedCost(provider, model, t);
        if (!seenClaude.has(key)) { seenClaude.add(key); credit(day, model, t); }
      }
    } else {
      for (const bucket of r.buckets) {
        add(all, bucket);
        const bc = number(bucket.costUsd) > 0 ? number(bucket.costUsd) : estimatedCost(provider, bucket.model, bucket);
        cost += bc;
        credit(bucket.day, bucket.model, bucket, number(bucket.costUsd));
      }
    }
    r.tokens = all;
    r.costUsd = cost;
    delete r.buckets;
    delete r.messages;
    delete r.rateLimits;
    if (seenModels.size || r.updatedAt.slice(0, 10) >= cutoff) {
      if (!seenModels.size) countModel(r.model);
      totals.sessions++;
      byProvider[provider].sessions++;
    }
  }
  return { days, totals, byProvider, rolling, rateLimits: { codex: latestCodexLimit },
    byModel: [...byModel.values()].sort((a,b) => b.total - a.total),
    byDay: [...byDay.values()].sort((a,b) => a.day.localeCompare(b.day)) };
}

async function scan({ days, limit, provider, query }) {
  const start = performance.now(), warnings = [];
  const records = await loadRecords(warnings);
  const generatedAt = new Date().toISOString(), usage = aggregate(records, days, generatedAt);
  const needle = query.toLowerCase();
  const sessions = records.filter(r => !(r.turns === 0 && !r.snippet && r.title === r.id && !r.tokens?.total) &&
    (provider === 'all' || r.provider === provider) &&
    (!needle || [r.title, r.snippet, r.cwd, r.project, r.id, r.model].some(s => (s || '').toLowerCase().includes(needle))))
    .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)).slice(0, limit);
  return { ok: true, generatedAt, hostname: os.hostname(), platform: process.platform,
    scanMs: Math.round(performance.now() - start), sessions, usage, warnings };
}

async function previewOpenCode(file, limit) {
  const messages = [];
  let truncated = false;
  const hashIdx = file.lastIndexOf('#');
  if (hashIdx > 0 && file.slice(0, hashIdx).endsWith('.db')) {
    const dbFile = file.slice(0, hashIdx), sessionId = file.slice(hashIdx + 1);
    if (!fs.existsSync(dbFile)) throw new Error('OpenCode database not found.');
    let db;
    try {
      db = await openSqlite(dbFile);
      const mRows = db.prepare('SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created ASC').all(sessionId);
      const partsByMsg = new Map();
      const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t => t.name));
      if (tables.has('part')) {
        for (const p of db.prepare('SELECT message_id, data FROM part WHERE session_id = ? ORDER BY time_created ASC').all(sessionId)) {
          let pd;
          try { pd = JSON.parse(p.data); } catch { continue; }
          if (pd?.type === 'text' && typeof pd.text === 'string' && !pd.synthetic && !pd.ignored) {
            const arr = partsByMsg.get(p.message_id) || [];
            arr.push(pd.text);
            partsByMsg.set(p.message_id, arr);
          }
        }
      }
      let model = '';
      for (const row of mRows) {
        let d;
        try { d = JSON.parse(row.data); } catch { continue; }
        if (d.role !== 'user' && d.role !== 'assistant') continue;
        if (d.role === 'assistant') model = d.modelID || d.model?.modelID || d.model?.id || model;
        let text = (partsByMsg.get(row.id) || []).join('\n').trim();
        if (d.role === 'user') text = cleanPrompt(text);
        if (!text) continue;
        if (messages.length === limit) { truncated = true; break; }
        messages.push({ role: d.role, text, ts: epochIso(d.time?.completed ?? d.time?.created ?? row.time_created), model });
      }
    } finally { db?.close(); }
    return { ok: true, provider: 'opencode', messages, truncated };
  }
  // Legacy JSON layout: <storage>/session/<project>/<sessionId>.json
  const session = JSON.parse(fs.readFileSync(file, 'utf8'));
  const sessionId = session.id || path.basename(file, '.json');
  const storageDir = path.dirname(path.dirname(path.dirname(file)));
  const mDir = path.join(storageDir, 'message', sessionId);
  const partRoot = path.join(storageDir, 'part');
  const rawMsgs = [];
  for (const mf of entries(mDir, [])) {
    if (!mf.isFile() || !mf.name.endsWith('.json')) continue;
    try { rawMsgs.push(JSON.parse(fs.readFileSync(path.join(mDir, mf.name), 'utf8'))); } catch {}
  }
  rawMsgs.sort((a, b) => (a.time?.created || 0) - (b.time?.created || 0));
  let model = '';
  for (const m of rawMsgs) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    if (m.role === 'assistant') model = m.modelID || m.model?.modelID || m.model?.id || model;
    const chunks = [];
    if (m.id) {
      for (const pf of entries(path.join(partRoot, m.id), [])) {
        if (!pf.isFile() || !pf.name.endsWith('.json')) continue;
        try {
          const pt = JSON.parse(fs.readFileSync(path.join(partRoot, m.id, pf.name), 'utf8'));
          if (pt?.type === 'text' && typeof pt.text === 'string' && !pt.synthetic && !pt.ignored) chunks.push(pt.text);
        } catch {}
      }
    }
    let text = chunks.join('\n').trim();
    if (m.role === 'user') text = cleanPrompt(text);
    if (!text) continue;
    if (messages.length === limit) { truncated = true; break; }
    messages.push({ role: m.role, text, ts: epochIso(m.time?.completed ?? m.time?.created), model });
  }
  return { ok: true, provider: 'opencode', messages, truncated };
}

async function preview({ provider, path: file, limit }) {
  if (!file || !path.isAbsolute(file)) throw new Error('Preview requires an absolute --path.');
  if (provider === 'opencode') return previewOpenCode(file, limit);
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error('Preview requires a transcript file.');
  const messages = [], last = {};
  let model = '', truncated = false;
  await readRows(file, stat.size, provider, e => {
    let role, text, ts = e.timestamp || e.created_at;
    if (provider === 'agy') {
      if (e.type === 'USER_INPUT') role = 'user';
      if (e.type === 'PLANNER_RESPONSE') { role = 'assistant'; model = e.model || model; }
      if (role) text = messageText(e.content);
    } else if (provider === 'claude') {
      if (['user','assistant'].includes(e.type) && !e.isMeta && !e.isSidechain) {
        role = e.type; text = messageText(e.message?.content); model = e.message?.model || model;
      }
    } else if (provider === 'pi') {
      if (e.type === 'model_change') model = e.modelId || e.model || model;
      if (e.type === 'message' && ['user', 'assistant'].includes(e.message?.role)) {
        role = e.message.role;
        text = messageText(e.message.content);
        model = e.message.model || model;
        ts = e.timestamp ?? e.message.timestamp;
      }
    } else {
      if (e.type === 'turn_context') model = e.payload?.model || model;
      const msg = uniqueCodexMessage(last, e);
      if (msg) ({ role, text } = msg);
    }
    if (role === 'user') text = cleanPrompt(text || '');
    if (!role || !text?.trim()) return;
    if (messages.length === limit) { truncated = true; return false; }
    messages.push({ role, text: text.trim(), ts: iso(ts), model });
  }, true);
  return { ok: true, provider, messages, truncated };
}

function resolveBin(candidates) {
  const list = [];
  for (const bin of candidates) {
    if (!bin) continue;
    if (path.isAbsolute(bin)) {
      if (fs.existsSync(bin)) list.push(bin);
    } else {
      list.push(bin);
    }
  }
  return list;
}

function runCli(candidates, args, timeoutMs = 15000) {
  return new Promise(resolve => {
    const bins = resolveBin(candidates);
    const env = { ...process.env };
    const extra = [path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), 'AppData', 'Local', 'agy', 'bin')];
    env.PATH = [...extra, env.PATH || ''].filter(Boolean).join(path.delimiter);
    let idx = 0;
    const tryNext = () => {
      if (idx >= bins.length) return resolve({ ok: false, error: 'CLI not found' });
      const bin = bins[idx++];
      let out = '', err = '', done = false;
      let child;
      try {
        child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env, windowsHide: true });
      } catch {
        return tryNext();
      }
      const timer = setTimeout(() => {
        if (!done) { done = true; try { child.kill(); } catch {} resolve({ ok: false, error: 'Timed out' }); }
      }, timeoutMs);
      child.stdout.on('data', d => { out += d.toString('utf8'); });
      child.stderr.on('data', d => { err += d.toString('utf8'); });
      child.on('error', e => {
        clearTimeout(timer);
        if (done) return;
        done = true;
        if (e.code === 'ENOENT') return tryNext();
        resolve({ ok: false, error: e.message });
      });
      child.on('close', code => {
        clearTimeout(timer);
        if (done) return;
        done = true;
        if (code === -2) return tryNext();
        resolve({ ok: code === 0, code, stdout: out, stderr: err, error: code === 0 ? '' : (err || out || `exit ${code}`).trim().slice(0, 200) });
      });
    };
    tryNext();
  });
}

function parseAgyQuota(stdout) {
  const windows = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const parts = raw.split('\t').map(s => s.trim());
    if (parts.length < 3) continue;
    const m = parts[2].match(/^(\d+(?:\.\d+)?)%$/);
    if (!m) continue;
    const rem = Math.max(0, Math.min(100, Number(m[1])));
    const group = parts[0].replace(/\s+models$/i, '');
    const kind = /five\s*hour/i.test(parts[1]) ? '5h' : /week/i.test(parts[1]) ? 'Weekly' : parts[1].replace(/\s*Limit\s*Remaining/i, '');
    const resetIso = parts[3] && !parts[3].startsWith('1970-01-01') ? iso(parts[3]) : '';
    windows.push({ label: `${group} · ${kind}`, remainingPct: rem, usedPct: Math.round((100 - rem) * 10) / 10, resetsAt: resetIso, resetText: '' });
  }
  return windows;
}

function parseClaudeQuota(stdout) {
  const windows = [];
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    const m = line.match(/^([^:]{3,60}):\s*(\d+(?:\.\d+)?)%\s*used(?:\s*[·•-]\s*resets\s+(.+))?$/i);
    if (!m) continue;
    const used = Math.max(0, Math.min(100, Number(m[2])));
    const rem = Math.round((100 - used) * 10) / 10;
    const label = m[1].replace(/^Current\s+/i, '').trim();
    windows.push({ label, remainingPct: rem, usedPct: used, resetsAt: '', resetText: (m[3] || '').trim() });
  }
  return windows;
}

function codexWindowLabel(w, fallback) {
  const mins = Number(w?.window_minutes);
  if (mins >= 10000) return 'Weekly';
  if (mins >= 240 && mins <= 360) return '5h';
  if (mins > 0) return mins >= 1440 ? `${Math.round(mins / 1440)}d` : `${Math.round(mins / 60)}h`;
  return fallback;
}

function parseCodexRateLimits(rl) {
  if (!rl) return [];
  const windows = [];
  for (const [slot, fallback] of [['primary', 'Primary'], ['secondary', 'Weekly']]) {
    const w = rl[slot];
    if (!w || !Number.isFinite(w.used_percent)) continue;
    const used = Math.max(0, Math.min(100, Number(w.used_percent)));
    const rem = Math.round((100 - used) * 10) / 10;
    const resetsAt = Number.isFinite(w.resets_at) ? iso(w.resets_at * 1000) : '';
    windows.push({ label: codexWindowLabel(w, fallback), remainingPct: rem, usedPct: used, resetsAt, resetText: '' });
  }
  return windows;
}

async function fetchQuota() {
  const start = performance.now(), warnings = [];
  const win = process.platform === 'win32';
  const agyBins = win
    ? [path.join(os.homedir(), 'AppData', 'Local', 'agy', 'bin', 'agy.exe'), path.join(os.homedir(), '.local', 'bin', 'agy.exe'), 'agy.exe', 'agy']
    : [path.join(os.homedir(), '.local', 'bin', 'agy'), '/usr/local/bin/agy', '/opt/homebrew/bin/agy', 'agy'];
  const claudeBins = win
    ? [path.join(os.homedir(), '.local', 'bin', 'claude.exe'), 'claude.exe', 'claude']
    : [path.join(os.homedir(), '.local', 'bin', 'claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude', 'claude'];
  const [agyRes, claudeRes, records] = await Promise.all([
    runCli(agyBins, ['-p', '/quota', '--print-timeout', '12s'], 15000),
    runCli(claudeBins, ['-p', '/usage', '--no-session-persistence'], 15000),
    loadRecords(warnings),
  ]);
  let latestCodex = null;
  for (const r of records) {
    if (r.provider === 'codex' && r.rateLimits && (!latestCodex || r.rateLimits.at >= latestCodex.at)) latestCodex = r.rateLimits;
  }
  const agyWin = agyRes.ok ? parseAgyQuota(agyRes.stdout) : [];
  const claudeWin = claudeRes.ok ? parseClaudeQuota(claudeRes.stdout) : [];
  const codexWin = parseCodexRateLimits(latestCodex);
  return {
    ok: true,
    fetchedAt: new Date().toISOString(),
    hostname: os.hostname(),
    elapsedMs: Math.round(performance.now() - start),
    providers: {
      agy: { ok: agyRes.ok && agyWin.length > 0, windows: agyWin, error: agyRes.ok ? (agyWin.length ? '' : 'No quota data') : agyRes.error },
      claude: { ok: claudeRes.ok && claudeWin.length > 0, windows: claudeWin, error: claudeRes.ok ? (claudeWin.length ? '' : 'No usage data') : claudeRes.error },
      codex: { ok: codexWin.length > 0, windows: codexWin, asOf: latestCodex?.at || '', error: codexWin.length ? '' : 'No Codex rate-limit snapshot yet' },
    },
  };
}

function integer(value, min) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min)
    throw new Error('Expected a valid integer flag value.');
  return Number(value);
}
async function main([command, ...args]) {
  const { values } = parseArgs({ args, options: Object.fromEntries(['days','limit','provider','query','path'].map(k => [k, {type:'string'}])) });
  const provider = values.provider || 'all';
  if (command === 'quota') return fetchQuota();
  if (command === 'preview' && providers.includes(provider)) return preview({ ...values, provider, limit: integer(values.limit ?? '40', 0) });
  if (command !== 'scan' || !['all', ...providers].includes(provider)) throw new Error('Expected scan, preview, or quota with a supported provider.');
  const days = values.days ?? '30';
  if (days !== 'all') integer(days, 1);
  return scan({ days, provider, limit: integer(values.limit ?? '150', 0), query: values.query || '' });
}
try { console.log(JSON.stringify(await main(process.argv.slice(2)))); }
catch (e) { console.log(JSON.stringify({ ok: false, error: e.message })); process.exitCode = 1; }
