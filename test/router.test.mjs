import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import { spawn } from 'node:child_process';
import { classify } from '../src/classify.mjs';
import { costOf, summarise } from '../src/stats.mjs';
import { dev, regressions } from './cases.mjs';

const HOOK = new URL('../src/hook.mjs', import.meta.url).pathname;
function setup(policy) { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'router-')); if (policy) fs.writeFileSync(path.join(d, 'policy.json'), typeof policy === 'string' ? policy : JSON.stringify(policy)); return d; }
function run(dir, payload) {
  return new Promise((res) => {
    const env = { ...process.env, MODEL_ROUTER_HOME: dir }; delete env.MODEL_ROUTER_MODE;
    const p = spawn('node', [HOOK], { env }); let out = '';
    p.stdout.on('data', (d) => (out += d)); p.on('close', (code) => res({ code, out: out ? JSON.parse(out).hookSpecificOutput : null }));
    p.stdin.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
}
const logs = (d) => fs.readFileSync(path.join(d, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const agent = (prompt, extra = {}) => ({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 't1', session_id: 's', model: 'claude-sonnet-5-6', tool_input: { description: 'd', prompt, subagent_type: 'general-purpose', ...extra } });

for (const [tier, agentType, task] of [...dev, ...regressions]) test(`classify ${tier}: ${task}`, () => assert.equal(classify(task, { agentType }).tier, tier));

test('complex design and review work is not marked low confidence', () => {
  for (const t of ['Design the architecture for multi-tenant reports', 'Review the auth middleware for security holes'])
    assert.ok(classify(t).confidence >= 0.8, t);
});
test('a design-fidelity audit brief is not read as a bug hunt or design work', () => {
  const brief = [
    'Audit every screen of the application against the supplied designs and fix the differences.',
    'Correct inconsistencies in typography, spacing, alignment, colors and components across the entire application.',
    'Follow existing codebase architecture and component patterns.',
    'Preserve existing business logic and functionality.',
  ].join('\n');
  const c = classify(brief);
  assert.notEqual(c.tier, 'complex');
  assert.ok(!c.reasons.some((r) => /deep reasoning/.test(r)), c.reasons.join('; '));
});
test('simple, standard and complex tasks get haiku, sonnet and opus', async () => {
  const d = setup();
  for (const [m, p] of [['haiku', 'Find where VAT is calculated'], ['sonnet', 'Implement the CSV export'], ['opus', 'Fix the race condition in reservations']])
    assert.equal((await run(d, agent(p))).out.updatedInput.model, m);
});
test('other input fields survive and nothing is auto-approved', async () => {
  const { out } = await run(setup(), agent('Find x', { run_in_background: false, isolation: 'worktree' }));
  assert.equal(out.updatedInput.isolation, 'worktree'); assert.equal(out.updatedInput.run_in_background, false); assert.equal(out.permissionDecision, undefined);
});
test('escalation note names the next model, and the user at the top', async () => {
  const d = setup();
  assert.match((await run(d, agent('Find x'))).out.updatedInput.prompt, /model: "sonnet"/);
  assert.match((await run(d, agent('Fix the deadlock'))).out.updatedInput.prompt, /ask the user/);
});
test('high-risk mechanical edit never goes to haiku', async () => assert.equal((await run(setup(), agent('Rename the column in the payments migration'))).out.updatedInput.model, 'sonnet'));
test('billing and auth changes never go to haiku, whatever limit the brief adds', async () => {
  const d = setup();
  for (const limit of ['', ' Do not change the public API.', " Don't modify the tests.", ' Do not edit unrelated files.', ' No changes to the database schema.', ' Do it without changing the response shape.'])
    for (const task of ['Refactor the ledger posting module.', 'Rewrite the auth middleware to use JWT.', 'Make the invoice list load faster.'])
      assert.notEqual((await run(d, agent(task + limit))).out.updatedInput.model, 'haiku', task + limit);
});
test('low confidence defaults to sonnet', async () => assert.equal((await run(setup(), agent('the thing from before'))).out.updatedInput.model, 'sonnet'));
test('explicit model and custom agents are untouched', async () => {
  const d = setup();
  assert.equal((await run(d, agent('Find x', { model: 'opus' }))).out, null);
  assert.equal((await run(d, agent('Find x', { subagent_type: 'my-reviewer' }))).out, null);
});
test('shadow logs without changing, off does nothing', async () => {
  const s = setup({ mode: 'shadow' }); assert.equal((await run(s, agent('Find x'))).out, null); assert.equal(logs(s)[0].model, 'haiku');
  const o = setup({ mode: 'off' }); assert.equal((await run(o, agent('Find x'))).out, null); assert.ok(!fs.existsSync(path.join(o, 'log.jsonl')));
});
test('bad input and a broken policy file fail open', async () => {
  assert.deepEqual(await run(setup(), 'not json'), { code: 0, out: null });
  assert.equal((await run(setup('{oops'), agent('Find x'))).out.updatedInput.model, 'haiku');
});
test('prompts are not logged by default', async () => { const d = setup(); await run(d, agent('Find SECRET_WORD')); assert.doesNotMatch(fs.readFileSync(path.join(d, 'log.jsonl'), 'utf8'), /SECRET_WORD/); });
test('local provider decides unclear tasks, is skipped for clear ones, and may be down', async () => {
  let calls = 0;
  const srv = http.createServer((q, r) => { calls++; q.resume(); r.end(JSON.stringify({ message: { content: '{"tier":"complex"}' } })); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const d = setup({ provider: { type: 'ollama', url: `http://127.0.0.1:${srv.address().port}` } });
  assert.equal((await run(d, agent('the thing from before'))).out.updatedInput.model, 'opus');
  assert.equal((await run(d, agent('Find x'))).out.updatedInput.model, 'haiku');
  assert.equal(calls, 1); srv.close();
  assert.equal((await run(setup({ provider: { type: 'ollama', url: 'http://127.0.0.1:1' } }), agent('the thing from before'))).out.updatedInput.model, 'sonnet');
});
test('prompt hint: complex only, never for agent notifications or commands', async () => {
  const d = setup(); const p = (prompt) => run(d, { hook_event_name: 'UserPromptSubmit', prompt });
  assert.match((await p('Fix the race condition in checkout')).out.additionalContext, /opus/);
  assert.equal((await p('Add an endpoint')).out, null);
  assert.equal((await p('<task-notification>fix the race condition</task-notification>')).out, null);
  assert.equal((await p('/review the race condition')).out, null);
});
test('stop event sums usage once per message and detects a blocked report', async () => {
  const d = setup(); const f = path.join(d, 't.jsonl');
  const m = (id) => JSON.stringify({ type: 'assistant', timestamp: '2026-01-01T00:00:00Z', message: { id, model: 'claude-haiku-5-5', content: [], usage: { input_tokens: 10, output_tokens: 5 } } });
  fs.writeFileSync(f, [m('a'), m('a'), m('b')].join('\n'));
  const stop = (msg) => run(d, { hook_event_name: 'SubagentStop', agent_id: 'x', agent_transcript_path: f, last_assistant_message: msg });
  await stop('tried\nROUTER_BLOCKED (…): no idea'); await stop('All good, no ROUTER_BLOCKED needed');
  const [a, b] = logs(d); assert.equal(a.usage.length, 2); assert.equal(a.blocked, true); assert.equal(b.blocked, false);
});
test('stop with no transcript is not logged', async () => {
  const d = setup();
  await run(d, { hook_event_name: 'SubagentStop', agent_id: 'x', agent_type: '', agent_transcript_path: path.join(d, 'missing.jsonl') });
  await run(d, { hook_event_name: 'SubagentStop', agent_id: 'y' });
  assert.equal(fs.existsSync(path.join(d, 'log.jsonl')), false);
});
test('stats: unrouted runs (forks) get their own row; empty stops are skipped', () => {
  const prices = JSON.parse(fs.readFileSync(new URL('../policy.json', import.meta.url))).pricesPerMTok;
  const u = { model: 'claude-sonnet-5-6', in: 0, out: 1000, read: 0, w5m: 0, w1h: 0 };
  const rows = summarise([
    { ev: 'start', call: 'f1', agentId: 'a', resolvedModel: 'claude-sonnet-5-6' }, { ev: 'stop', agentId: 'a', agent: 'fork', blocked: false, ms: 80000, usage: [u] },
    { ev: 'start', call: 'f2', agentId: 'b', resolvedModel: 'claude-sonnet-5-6' }, { ev: 'stop', agentId: 'b', agent: 'fork', blocked: false, ms: 70000, usage: [u] },
    { ev: 'stop', agentId: 'c', agent: '', blocked: false, ms: null, usage: [] },
  ], prices);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].route, 'fork (not routed) -> claude-sonnet-5-6');
  assert.equal(rows[0].runs, 2); assert.equal(rows[0].routed, false); assert.equal(rows[0].atParent, null);
  assert.ok(rows[0].cost > 0);
});
test('cost: haiku long-prompt price, and join from stop to route', () => {
  const prices = JSON.parse(fs.readFileSync(new URL('../policy.json', import.meta.url))).pricesPerMTok;
  const u = (n) => ({ model: 'claude-haiku-5-5', in: n, out: 0, read: 0, w5m: 0, w1h: 0 });
  assert.equal(costOf(u(100000), prices).toFixed(4), '0.0100'); assert.equal(costOf(u(200000), prices).toFixed(4), '0.1000');
  const [row] = summarise([{ ev: 'route', call: 'c', category: 'read', model: 'haiku', parentModel: 'claude-opus-5-6', mode: 'on' }, { ev: 'start', call: 'c', agentId: 'a' }, { ev: 'stop', agentId: 'a', blocked: false, ms: 1, usage: [u(100000)] }], prices);
  assert.equal(row.atParent.toFixed(2), '0.40');
});
test('prompt hint: read-only work is offered to a haiku subagent, once, and not when already on haiku', async () => {
  const d = setup(); const p = (prompt, model) => run(d, { hook_event_name: 'UserPromptSubmit', session_id: 's', prompt, model });
  const o = await p('Find where the retry logic is defined and summarise it, read-only', 'claude-sonnet-5-6');
  assert.match(o.out.additionalContext, /model: "haiku"/);
  assert.equal((await p('Find where the retry logic is defined and summarise it, read-only', 'claude-haiku-5-5')).out, null);
  assert.equal((await p('Add an endpoint', 'claude-sonnet-5-6')).out, null);
  assert.deepEqual(logs(d).map((l) => [l.ev, l.kind]), [['hint', 'offload']]);
  const off = setup({ hintOffloadSimple: false });
  assert.equal((await run(off, { hook_event_name: 'UserPromptSubmit', prompt: 'Find where the retry logic is defined, read-only' })).out, null);
});
test('prompt hint: a prompt wrapped by the IDE still gets its hint; commands and notifications do not', async () => {
  const d = setup(); const p = (prompt) => run(d, { hook_event_name: 'UserPromptSubmit', session_id: 's', prompt, model: 'claude-sonnet-5-6' });
  assert.match((await p('<ide_opened_file>The user opened a.ts</ide_opened_file> Fix the race condition in checkout')).out.additionalContext, /opus/);
  assert.equal((await p('<task-notification>fix the race condition</task-notification>')).out, null);
});
