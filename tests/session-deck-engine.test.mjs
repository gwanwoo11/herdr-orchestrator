import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as zlib from 'node:zlib';

const engine = fileURLToPath(new URL('../mods/session-deck/engine.mjs', import.meta.url));
const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const at = (offset, hour = 1) => day(offset) + 'T' + String(hour).padStart(2, '0') + ':00:00.000Z';
const encode = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-deck-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, AGY_HOME: path.join(root, 'agy'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'),
    CODEX_HOME: path.join(root, 'codex'), SESSION_DECK_CACHE_DIR: path.join(root, 'cache') };
  function write(relative, rows) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Array.isArray(rows) ? encode(rows) : rows);
    return file;
  }
  function run(...args) {
    const p = spawnSync(process.execPath, [engine, ...args], { env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    assert.equal(p.status, 0, p.stderr + p.stdout.slice(0, 300));
    return JSON.parse(p.stdout);
  }
  return { root, env, write, run };
}
const agyFile = id => 'agy/brain/' + id + '/.system_generated/logs/transcript.jsonl';
const claudeFile = id => 'claude/projects/proj/' + id + '.jsonl';
const codexFile = id => 'codex/sessions/2026/12/01/rollout-' + id + '.jsonl';
const code = (type, payload, timestamp = at(0)) => ({ timestamp, type, payload });
const meta = id => code('session_meta', { id, cwd: '/work/engine', timestamp: at(-12) }, at(-12));
const context = (model, ts) => code('turn_context', { model }, ts);
function count(input, cached, output, thinking, ts, write = 0) {
  return code('event_msg', { type: 'token_count', info: {total_token_usage: {
    input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: write, output_tokens: output,
    reasoning_output_tokens: thinking, total_tokens: input + output,
  }}}, ts);
}
const assistant = (id, output, ts, extra = {}) => ({ type: 'assistant', timestamp: ts, requestId: 'req-' + id,
  message: { id, role: 'assistant', model: 'claude-opus-5-5', content: [{type:'text',text:'Answer'}],
    usage: { input_tokens: 10, cache_read_input_tokens: 6, cache_creation_input_tokens: 4, output_tokens: output,
      output_tokens_details: { thinking_tokens: 2 }, ...extra } } });

test('real CLI separates transcript lifetime, UTC window, unique sessions, days, models and filters', t => {
  const { run, write } = fixture(t);
  const repeated = assistant('msg', 3, at(-1));
  write(claudeFile('chat'), [
    { type:'user', timestamp: at(-14), cwd:'/work/core', message:{ content:'<system-reminder>internal</system-reminder>' } },
    { type:'user', timestamp: at(-12), cwd:'/work/core', message:{ content:'Original prompt' } },
    repeated, assistant('msg', 8, at(-1)), repeated,
    { type:'summary', summary:'Generated summary' }, { type:'custom-title', customTitle:'My Investigation' },
  ]);
  write('claude/projects/proj/nested/subagents/child.jsonl', [assistant('invisible', 1000, at(0))]);
  write(agyFile('agy1'), [
    {type:'USER_INPUT', created_at:at(-12), content:'hidden\n<USER_REQUEST>Investigate</USER_REQUEST>'},
    {type:'PLANNER_RESPONSE',created_at:at(-10),model:'gemini-4-neon',input_tokens:20,cache_read_tokens:10,output_tokens:4},
    {type:'PLANNER_RESPONSE',created_at:at(0),model:'gemini-flash',input_tokens:10,cache_read_tokens:5,output_tokens:3},
  ]);
  write(codexFile('c1'), [meta('c1'), context('gpt-6.2-astra',at(-10)), count(100,30,10,3,at(-10),5),
    count(100,30,10,3,at(-10),5), context('gpt-6.2-sol',at(0)), count(150,50,25,8,at(0),7)]);
  write('codex/session_index.jsonl', [{id:'c1',thread_name:'Old index'}, {id:'c1',thread_name:'Index title'}]);
  write(codexFile('old'), [meta('old'),context('o3',at(-10)),count(1,0,1,0,at(-10))]);
  const all = run('scan','--days','all');
  assert.equal(all.ok, true);
  assert.equal(all.usage.totals.sessions, 4);
  assert.equal(all.sessions.find(x => x.id === 'c1').title, 'Index title');
  assert.equal(all.sessions.find(x => x.id === 'agy1').canFork, false);
  assert.deepEqual(all.sessions.find(x => x.id === 'c1').tokens, { input:93,output:25,cacheRead:50,cacheWrite:7,reasoning:8,total:175 });
  assert.equal(all.usage.byProvider.agy.total, 52);
  assert.equal(all.usage.byProvider.claude.total, 28);
  assert.equal(all.usage.byProvider.claude.reasoning, 2);
  assert.equal(all.usage.totals.total, 257);
  assert.equal(all.sessions.find(x => x.id === 'chat').turns, 1);
  const period = run('scan','--days','7','--provider','claude','--query','InVeStIgAtIoN','--limit','1');
  assert.deepEqual(period.sessions.map(x => x.id), ['chat']);
  assert.equal(period.usage.totals.sessions, 3);
  assert.equal(period.usage.totals.total, 111);
  assert.equal(period.usage.byProvider.codex.total, 65);
  assert.equal(period.usage.byModel.find(x => x.model === 'gpt-6.2-sol').total, 65);
  assert.equal(period.usage.byModel.some(x => x.model === 'gpt-6.2-astra'), false);
  assert.deepEqual(period.usage.byDay.map(x => [x.day,x.total]), [[day(-1),28],[day(0),83]]);
  assert.ok(Math.abs(period.usage.byProvider.claude.costUsd - (10*4 + 8*20 + 6*0.2 + 4*5)/1e6) < 1e-12);
  for (const group of [Object.values(period.usage.byProvider), period.usage.byModel, period.usage.byDay])
    assert.ok(Math.abs(group.reduce((sum,x) => sum + x.costUsd, 0) - period.usage.totals.costUsd) < 1e-12);
  assert.deepEqual(run('scan','--days','7','--query','unmatched','--limit','0').usage, period.usage);
});

test('Claude falls back to requestId, merges late IDs, and avoids billing copied fork messages twice', t => {
  const { write, run } = fixture(t);
  const a = assistant('key', 2, at(-2)), partial = structuredClone(a);
  delete partial.message.id;
  write(claudeFile('original'), [partial, assistant('key', 6, at(-1)), partial]);
  write(claudeFile('copy'), [assistant('key', 6, at(0)), assistant('other',2,at(0))]);
  write(claudeFile('legacy'), [{...assistant('side', 1000, at(0)), isSidechain:true}]);
  const r = run('scan');
  assert.equal(r.sessions.length, 2);
  assert.equal(r.usage.totals.total, 48);
  assert.equal(r.usage.byModel[0].sessions, 2);
});

test('preview cleans wrappers and tools, preserves UTF-8, and reports a real extra message', t => {
  const { write, run } = fixture(t);
  const f = write(agyFile('a'), [
    {type:'USER_INPUT',content:'<USER_REQUEST>Résumé 🌱</USER_REQUEST> context',created_at:at(0)},
    {type:'PLANNER_RESPONSE', model:'gemini-4-neon', content:'Response',created_at:at(0)},
    {type:'GENERIC',content:'tool result'},
  ]);
  const preview = (p,file,limit) => run('preview','--provider',p,'--path',file,'--limit',String(limit));
  assert.equal(preview('agy',f,1).truncated, true);
  assert.deepEqual(preview('agy',f,2), {ok:true,provider:'agy',messages:[
    {role:'user',text:'Résumé 🌱',ts:at(0),model:''},{role:'assistant',text:'Response',ts:at(0),model:'gemini-4-neon'}],truncated:false});
  const cl = write(claudeFile('z'), [
    {type:'user',message:{content:'<command-name>/clear</command-name>'}},
    {type:'user',message:{content:[{type:'tool_result',content:'sensitive output'}]}},
    {type:'user',message:{content:[{type:'text',text:'hello'}]}}, assistant('id',2,at(0)),
  ]);
  assert.deepEqual(preview('claude',cl,9).messages.map(m=>m.text), ['hello','Answer']);
  const cx = write(codexFile('z'), [meta('z'), context('o3'),
    code('response_item',{role:'user',type:'message',content:[{type:'input_text',text:'prompt'}]}),
    code('event_msg',{type:'user_message',message:'prompt'}), code('event_msg',{type:'agent_message',message:'reply'}),
    code('response_item',{role:'assistant',type:'message',content:[{type:'output_text',text:'reply'}]}),
    code('event_msg',{type:'user_message',message:'prompt'})]);
  assert.deepEqual(preview('codex',cx,9).messages.map(m=>m.text), ['prompt','reply','prompt']);
  assert.equal(run('scan','--provider','codex').sessions[0].turns, 2);
});

test('head/tail boundary, middle model switches, cache invalidation, partial rows and deletion', t => {
  const { root, write, run } = fixture(t);
  const opaque = code('response_item',{type:'function_call_output',output:'🌏'.repeat(90_000)});
  const f = write(codexFile('big'), [meta('big'), context('o3',at(-1)), count(12,0,2,1,at(-1)),opaque,
    context('gpt-6.2-sol'),count(32,0,5,1,at(0)),opaque,context('o3'),count(50,0,8,2,at(0))]);
  const scan = () => run('scan','--days','all');
  const r = scan();
  assert.equal(r.usage.byModel.find(m=>m.model === 'gpt-6.2-sol').total, 23);
  assert.equal(r.usage.totals.total, 58);
  const cache = path.join(root,'cache','cache-v1.json');
  assert.equal(JSON.parse(fs.readFileSync(cache)).files[f].size, fs.statSync(f).size);
  assert.deepEqual(scan().usage, r.usage);
  fs.appendFileSync(f, encode([count(80,0,20,2,at(0))]) + '{"type":');
  assert.equal(scan().usage.totals.total, 100);
  fs.writeFileSync(cache, '{interrupted');
  assert.equal(scan().usage.totals.total, 100);
  fs.unlinkSync(f);
  assert.equal(scan().usage.totals.sessions, 0);
});

test('Antigravity uses SQLite metadata read-only, excludes children and falls back to transcripts', async t => {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import('node:sqlite')); } catch { t.skip('node:sqlite unavailable'); return; }
  const { env, write, run } = fixture(t);
  for (const id of ['parent','child']) write(agyFile(id), [{type:'USER_INPUT',created_at:at(0),content:'From transcript'}]);
  const file = path.join(env.AGY_HOME,'conversation_summaries.db'), db = new DatabaseSync(file);
  db.exec('CREATE TABLE conversation_summaries(conversation_id TEXT, parent_conversation_id TEXT, title TEXT, workspace_uris TEXT, last_modified_time TEXT)');
  const insert = db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?)');
  insert.run('parent','','DB title', JSON.stringify([process.platform === 'win32' ? 'file:///c%3A/My%20Project' : 'file:///home/My%20Project']),at(0));
  insert.run('child','parent','child','[]',at(0)); db.close();
  let r = run('scan');
  assert.deepEqual(r.sessions.map(s=>s.id), ['parent']);
  assert.equal(r.sessions[0].cwd, process.platform === 'win32' ? 'C:\\My Project' : '/home/My Project');
  assert.equal(r.sessions[0].title,'DB title');
  fs.writeFileSync(file,'invalid database');
  r = run('scan');
  assert.equal(r.sessions.length,2);
  assert.equal(r.sessions[0].title,'From transcript');
  assert.equal(r.warnings.length,1);
});

test('compressed rollouts share scan and preview behavior when the runtime supplies zstd', {skip:!zlib.zstdCompressSync}, t => {
  const { write, run } = fixture(t);
  const file = write(codexFile('compressed') + '.zst', zlib.zstdCompressSync(Buffer.from(encode([
    meta('compressed'), context('o3'), code('event_msg',{type:'user_message',message:'compressed prompt'}),count(50,10,5,0,at(0))]))));
  assert.equal(run('scan').usage.byProvider.codex.total,55);
  assert.equal(run('preview','--provider','codex','--path',file).messages[0].text,'compressed prompt');
});
