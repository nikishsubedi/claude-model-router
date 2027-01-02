import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { classify } from '../src/classify.mjs';
import { decide, tierOf } from '../src/main-route.mjs';
import { mainMode, merge } from '../src/policy.mjs';
import { replaySession, summariseReplay } from '../src/replay.mjs';
import { emptyTurn, lastParagraph, rateFollowUp, readProposal, recordCall, struggled } from '../src/context.mjs';

const POLICY = JSON.parse(fs.readFileSync(new URL('../policy.json', import.meta.url)));
const SIMPLE = 'Find where VAT is calculated';
const STANDARD = 'Implement the CSV export';
const COMPLEX = 'Fix the race condition in reservations';

// Runs prompts through decide() the way the hooks module does: one call per turn,
// each turn's state fed into the next. Returns every turn's choice.
function turns(baseModel, prompts, { ctx = 1000, policy = POLICY, state = null } = {}) {
  const out = [];
  for (const p of prompts) {
    const r = decide(state, p === null ? null : classify(p), { baseModel, contextTokens: typeof ctx === 'function' ? ctx(out.length) : ctx, policy });
    state = r.state; out.push(r);
  }
  return out;
}
const models = (rs) => rs.map((r) => r.model);

test('the prompts these tests lean on classify as assumed', () => {
  assert.equal(classify(SIMPLE).tier, 'simple');
  assert.equal(classify(STANDARD).tier, 'standard');
  assert.equal(classify(COMPLEX).tier, 'complex');
  assert.ok(classify('yes').confidence < POLICY.minConfidence);
});

test('tiers come from the model name, pinned versions and variants included', () => {
  assert.equal(tierOf('claude-opus-5-5[1m]', POLICY.models), 'complex');
  assert.equal(tierOf('claude-sonnet-5-5-20261001', POLICY.models), 'standard');
  assert.equal(tierOf('haiku', POLICY.models), 'simple');
  assert.equal(tierOf('claude-fable-5-2', POLICY.models), null);
});

test('complex work moves up at once, standard work too', () => {
  assert.deepEqual(models(turns('claude-sonnet-5-5', [COMPLEX])), ['opus']);
  assert.deepEqual(models(turns('claude-haiku-5-5', [STANDARD])), ['sonnet']);
});

test('moving down takes three smaller prompts in a row, to the highest of them', () => {
  assert.deepEqual(models(turns('claude-opus-5-5', [SIMPLE, SIMPLE, SIMPLE])), [null, null, 'haiku']);
  assert.deepEqual(models(turns('claude-opus-5-5', [SIMPLE, STANDARD, SIMPLE])), [null, null, 'sonnet']);
});

test('a prompt at the current tier resets the run', () => {
  assert.deepEqual(models(turns('claude-opus-5-5', [SIMPLE, SIMPLE, COMPLEX, SIMPLE, SIMPLE])), [null, null, null, null, null]);
});

test('"yes" after an Opus turn stays on Opus', () => {
  const rs = turns('claude-sonnet-5-5', [COMPLEX, 'yes']);
  assert.deepEqual(models(rs), ['opus', 'opus']);
  assert.match(rs[1].reason, /low confidence: hold/);
});

test('"yes" after a routed Haiku turn returns to the selected model and stays', () => {
  const rs = turns('claude-opus-5-5', [SIMPLE, SIMPLE, SIMPLE, 'yes', 'yes']);
  assert.deepEqual(models(rs), [null, null, 'haiku', null, null]);
  assert.equal(rs[3].tier, 'complex');
});

test('an unclear prompt neither adds to nor resets the run', () => {
  assert.deepEqual(models(turns('claude-opus-5-5', [SIMPLE, SIMPLE, 'yes', SIMPLE])), [null, null, null, 'haiku']);
  assert.deepEqual(models(turns('claude-opus-5-5', [SIMPLE, 'yes', 'yes', SIMPLE])), [null, null, null, null]);
});

test('after moving up, three smaller prompts return to the selected model at any context size', () => {
  const back = (base, prompts, ctx) => models(turns(base, prompts, { ctx }));
  assert.deepEqual(back('claude-sonnet-5-6', [COMPLEX, SIMPLE, SIMPLE, SIMPLE, SIMPLE], 150000), ['opus', 'opus', 'opus', null, null]);
  assert.deepEqual(back('claude-sonnet-5-6', [COMPLEX, STANDARD, STANDARD, STANDARD], 150000), ['opus', 'opus', 'opus', null]);
  assert.deepEqual(back('claude-haiku-5-5', [STANDARD, SIMPLE, SIMPLE, SIMPLE], 80000), ['sonnet', 'sonnet', 'sonnet', null]);
  // Below the selected model the limits still hold.
  assert.deepEqual(back('claude-opus-5-6', [STANDARD, STANDARD, STANDARD, STANDARD], 150000), [null, null, null, null]);
  // An unknown context size doesn't trap it either.
  assert.deepEqual(back('claude-sonnet-5-6', [COMPLEX, STANDARD, STANDARD, STANDARD], undefined), ['opus', 'opus', 'opus', null]);
});

test('moving down respects each target tier\'s limit less the headroom', () => {
  // Sonnet: 120,000 limit - 20,000 headroom = 100,000. Haiku: 90,000 - 20,000 = 70,000.
  const three = (p, ctx, base = 'claude-opus-5-5') => models(turns(base, [p, p, p], { ctx }));
  assert.deepEqual(three(STANDARD, 100000), [null, null, 'sonnet']);
  assert.deepEqual(three(STANDARD, 100001), [null, null, null]);
  assert.deepEqual(three(SIMPLE, 70000), [null, null, 'haiku']);
  assert.deepEqual(three(SIMPLE, 70001), [null, null, null]);
  assert.deepEqual(three(SIMPLE, 95000), [null, null, null]);
});

test('the VS Code case: no one-turn Haiku stint at 87,000 tokens', () => {
  // Seen in a real session: down to Haiku at 87,376, then forced back at 90,394.
  const ctx = [1000, 82359, 87376, 90394];
  const rs = turns('claude-opus-5-5', [SIMPLE, SIMPLE, SIMPLE, SIMPLE], { ctx: (i) => ctx[i] });
  assert.deepEqual(models(rs), [null, null, null, null]);
  assert.match(rs[2].reason, /context too large to move down/);
});

test('Sonnet now takes the middle of a long session from Opus', () => {
  const rs = turns('claude-opus-5-5', [STANDARD, STANDARD, STANDARD], { ctx: 90000 });
  assert.deepEqual(models(rs), [null, null, 'sonnet']);
});

test('headroom 0 moves down right up to the limit', () => {
  const policy = merge(POLICY, { mainSession: { downHeadroom: 0 } });
  assert.deepEqual(models(turns('claude-opus-5-5', [SIMPLE, SIMPLE, SIMPLE], { ctx: 90000, policy })), [null, null, 'haiku']);
});

test('the leave-Haiku limit is not affected by the headroom', () => {
  // Already on Haiku at 80,000 (inside the 20,000 headroom): it stays until 90,000 is passed.
  const rs = turns('claude-opus-5-5', [SIMPLE, SIMPLE, SIMPLE, null, null], { ctx: (i) => [1000, 1000, 1000, 80000, 90001][i] });
  assert.deepEqual(models(rs), [null, null, 'haiku', 'haiku', null]);
});

test('an unknown context size never moves down', () => {
  assert.deepEqual(models(turns('claude-opus-5-5', [SIMPLE, SIMPLE, SIMPLE], { ctx: null })), [null, null, null]);
  assert.deepEqual(models(turns('claude-sonnet-5-5', [COMPLEX], { ctx: null })), ['opus']);
});

test('routed Haiku goes back to the selected model once context passes 90,000', () => {
  const rs = turns('claude-opus-5-5', [SIMPLE, SIMPLE, SIMPLE, null, null], { ctx: (i) => (i < 4 ? 1000 : 95000) });
  assert.deepEqual(models(rs), [null, null, 'haiku', 'haiku', null]);
  assert.match(rs[4].reason, /context too large for haiku/);
  // Selected Haiku is not routing, so it is left alone.
  assert.deepEqual(models(turns('claude-haiku-5-5', [SIMPLE], { ctx: 95000 })), [null]);
});

test('a pinned full model ID goes out unchanged whenever the chosen tier is its own', () => {
  const pinned = 'claude-sonnet-5-5-20261001';
  // Back down from Opus takes the usual three prompts; then the pinned ID is kept.
  const rs = turns(pinned, [STANDARD, COMPLEX, STANDARD, STANDARD, STANDARD]);
  assert.deepEqual(models(rs), [null, 'opus', 'opus', 'opus', null]);
  assert.equal(rs[4].tier, 'standard');
});

test('turns with no prompt hold the current model', () => {
  assert.deepEqual(models(turns('claude-sonnet-5-5', [COMPLEX, null, null])), ['opus', 'opus', 'opus']);
});

test('a model the policy does not name is left alone', () => {
  const [r] = turns('claude-fable-5-2', [SIMPLE]);
  assert.equal(r.model, null); assert.equal(r.routed, false); assert.equal(r.reason, 'unknown base model');
});

test('changing the selected model starts over from it', () => {
  const [a] = turns('claude-sonnet-5-5', [COMPLEX]);
  const b = decide(a.state, classify('yes'), { baseModel: 'claude-haiku-5-5', contextTokens: 1000, policy: POLICY });
  assert.equal(b.tier, 'simple'); assert.equal(b.model, null); assert.match(b.reason, /selected model changed/);
});

test('main mode follows mainSession.mode but never exceeds the plugin mode', () => {
  const m = (mode, main) => mainMode(merge(POLICY, { mode, mainSession: { mode: main } }));
  assert.equal(mainMode(POLICY), 'shadow');
  assert.equal(m('on', 'on'), 'on');
  assert.equal(m('off', 'on'), 'off');
  assert.equal(m('shadow', 'on'), 'shadow');
  assert.equal(m('on', 'off'), 'off');
  assert.equal(m('on', 'bogus'), 'off');
});

import { summariseMain } from '../src/stats.mjs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const turn = (session, selected, model, mode = 'on') => ({ ev: 'main-route', session, selected, model, mode });

test('main stats: turns by route, model changes within a session, disabled sessions', () => {
  const s = summariseMain([
    turn('a', 'claude-opus-5-5', 'claude-opus-5-5'), turn('a', 'claude-opus-5-5', 'haiku'), turn('a', 'claude-opus-5-5', 'claude-opus-5-5'),
    turn('a', 'claude-sonnet-5-5', 'claude-sonnet-5-5'), // the user's /model: not counted
    turn('b', 'claude-sonnet-5-5', 'opus', 'shadow'),     // another session: not a change
    { ev: 'main-disabled', session: 'a' },
  ]);
  assert.equal(s.turns, 5); assert.equal(s.sessions, 2); assert.equal(s.switches, 2); assert.equal(s.disabled, 1);
  assert.deepEqual(s.rows[0], { route: 'claude-opus-5-5 -> claude-opus-5-5', turns: 2 });
  assert.ok(s.rows.some((r) => r.route === '(shadow) claude-sonnet-5-5 -> opus'));
});

test('/stats prints a main-session section from the per-session logs', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'router-stats-'));
  const run = () => execFileSync('node', [new URL('../src/stats.mjs', import.meta.url).pathname], { env: { ...process.env, MODEL_ROUTER_HOME: home }, encoding: 'utf8' });
  assert.match(run(), /## Main session\n\nNo main-session turns logged yet\./);
  fs.mkdirSync(path.join(home, 'main'));
  fs.writeFileSync(path.join(home, 'main', 's1.jsonl'), [turn('s1', 'claude-sonnet-5-5', 'opus'), turn('s1', 'claude-sonnet-5-5', 'opus')].map((e) => JSON.stringify(e)).join('\n') + '\nnot json\n');
  const out = run();
  assert.match(out, /\| claude-sonnet-5-5 -> opus \| 2 \|/);
  assert.match(out, /2 turns in 1 session\. Model changes between turns: 0/);
});

test('readProposal rates the step offered in the last paragraph only', () => {
  assert.deepEqual(readProposal('Done.\n\nWant me to fix the race condition in the payment worker?'), { tier: 'complex', confidence: 0.85 });
  assert.equal(readProposal('Done.\n\nWant me to bump the version and push?').tier, 'simple');
  assert.equal(readProposal('Shall I investigate why the totals don\'t reconcile?').tier, 'complex');
  assert.equal(readProposal('Want me to fix the race condition?\n\nAll tests pass.'), null, 'offer not in the last paragraph');
  assert.equal(readProposal('Fixed the race condition.'), null, 'no offer');
  assert.equal(readProposal('Want me to?'), null, 'an unclear offer');
  assert.equal(readProposal(''), null);
  assert.equal(lastParagraph('a\n\n  b  \n'), 'b');
});

test('rateFollowUp: short replies take the offer, else the last clear request', () => {
  const unclear = classify('yes');
  const proposal = { tier: 'complex', confidence: 0.85 };
  const lastClear = { tier: 'standard', confidence: 0.8 };
  assert.deepEqual(rateFollowUp('yes', unclear, { proposal, lastClear }), { tier: 'complex', confidence: 0.7, source: 'proposal' });
  assert.deepEqual(rateFollowUp('continue', unclear, { lastClear }), { tier: 'standard', confidence: 0.65, source: 'last request' });
  assert.equal(rateFollowUp('yes', unclear, {}), null, 'nothing to go on');
  for (const no of ['no', 'No, wait', 'wait', 'stop', 'hmm', "don't", 'not yet', 'never mind', 'revert that'])
    assert.equal(rateFollowUp(no, classify(no), { proposal, lastClear }), null, no);
  assert.equal(rateFollowUp('x'.repeat(201), { confidence: 0.3 }, { lastClear }), null, 'too long');
  assert.equal(rateFollowUp(STANDARD, classify(STANDARD), { lastClear }), null, 'clear prompts keep their own rating');
  assert.equal(rateFollowUp('ok', unclear, { lastClear, maxLength: 1 }), null, 'maxLength from policy');
});

test('struggle: three failed calls or two failed checks; interrupted turns never', () => {
  const run = (calls) => calls.reduce((s, c) => recordCall(s, c), emptyTurn());
  const fail = (command, tool = 'Bash') => ({ tool, command, isError: true });
  assert.equal(struggled(run([fail('ls a'), fail('ls b')]), POLICY), false);
  assert.equal(struggled(run([fail('ls a'), fail('ls b'), fail('x', 'Edit')]), POLICY), true);
  assert.equal(struggled(run([fail('npm test'), fail('npx tsc --noEmit')]), POLICY), true);
  assert.equal(struggled(run([fail('npm test'), { tool: 'Bash', command: 'npm test', isError: false }]), POLICY), false);
  assert.equal(struggled({ ...run([fail('a'), fail('b'), fail('c')]), aborted: true }, POLICY), false);
  assert.equal(struggled(null, POLICY), false);
  assert.equal(struggled(run([fail('a')]), { mainSession: { struggle: { errors: 1 } } }), true, 'thresholds from policy');
});

test('decide: after a struggle the turn goes at least one tier up, never past the top', () => {
  const opusBase = { baseModel: 'claude-opus-5-5', contextTokens: 1000, policy: POLICY };
  const sonnetBase = { ...opusBase, baseModel: 'claude-sonnet-5-5' };
  const unclear = { tier: 'simple', confidence: 0.3 };
  let r = decide(null, unclear, { ...sonnetBase, struggled: true });
  assert.equal(r.tier, 'complex'); assert.match(r.reason, /previous turn struggled; up/);
  r = decide(null, { tier: 'standard', confidence: 0.8 }, { ...opusBase, struggled: true });
  assert.equal(r.tier, 'complex'); assert.equal(r.model, null, 'already at the top: unchanged');
  const onHaiku = { baseModel: 'claude-opus-5-5', baseTier: 'complex', tier: 'simple', streak: [] };
  r = decide(onHaiku, { tier: 'simple', confidence: 0.9 }, { ...opusBase, struggled: true });
  assert.equal(r.tier, 'standard', 'one tier up from Haiku');
  r = decide(onHaiku, { tier: 'complex', confidence: 0.85 }, { ...opusBase, struggled: true });
  assert.equal(r.tier, 'complex', 'a harder prompt still wins');
});

test('decide: right after a compaction one smaller prompt moves down, within the limits', () => {
  const facts = { baseModel: 'claude-opus-5-5', contextTokens: 20000, policy: POLICY };
  const std = { tier: 'standard', confidence: 0.8 };
  let r = decide(null, std, { ...facts, afterCompaction: true });
  assert.equal(r.model, POLICY.models.standard); assert.match(r.reason, /down after compaction/);
  r = decide(null, std, facts);
  assert.equal(r.model, null); assert.match(r.reason, /hold: 1 of 3/);
  r = decide(null, { tier: 'simple', confidence: 0.3 }, { ...facts, afterCompaction: true });
  assert.equal(r.model, null, 'low confidence still never moves down');
  r = decide(null, std, { ...facts, contextTokens: 110000, afterCompaction: true });
  assert.equal(r.model, null, 'the context limit still applies'); assert.match(r.reason, /too large/);
  const onOpus = { baseModel: 'claude-sonnet-5-5', baseTier: 'standard', tier: 'complex', streak: [] };
  r = decide(onOpus, { tier: 'simple', confidence: 0.9 }, { ...facts, baseModel: 'claude-sonnet-5-5', afterCompaction: true });
  assert.equal(r.tier, 'simple', 'routed Opus down to Haiku at a small context');
});

test('replay: logs written by decide() replay to the same choices', () => {
  const prompts = [COMPLEX, STANDARD, STANDARD, STANDARD, 'yes', SIMPLE, SIMPLE, SIMPLE];
  let state = null;
  const log = prompts.map((p, i) => {
    const c = classify(p);
    const r = decide(state, c, { baseModel: 'claude-sonnet-5-5', contextTokens: 1000 * i, policy: POLICY });
    state = r.state;
    return { ev: 'main-route', selected: 'claude-sonnet-5-5', model: r.model ?? 'claude-sonnet-5-5', contextTokens: 1000 * i,
      prompt: { tier: c.tier, confidence: c.confidence } };
  });
  const turns = replaySession(log, POLICY);
  assert.deepEqual(turns.map((t) => t.model), log.map((l) => l.model));
  assert.equal(summariseReplay([turns]).differ, 0);
  assert.equal(summariseReplay([turns]).byModel.Opus, 3, 'up, then two turns before three smaller prompts bring it back');
});

test('replay: settings and signals can be switched off', () => {
  const e = (tier, confidence, extra = {}) => ({ ev: 'main-route', selected: 'claude-opus-5-5', model: 'claude-opus-5-5', contextTokens: 1000,
    prompt: { tier, confidence, ...extra } });
  const log = [e('standard', 0.8), e('standard', 0.65, { followUp: 'last request' }), e('standard', 0.65, { followUp: 'last request' })];
  assert.equal(replaySession(log, POLICY).at(-1).name, 'Sonnet');
  assert.equal(replaySession(log, POLICY, { followUps: false }).at(-1).name, 'Opus');
  const two = { ...POLICY, mainSession: { ...POLICY.mainSession, downAfter: 2 } };
  assert.equal(replaySession(log, two).at(1).name, 'Sonnet');
  const old = [e('standard', 0.8), e('simple', 0.3), e('simple', 0.3)];
  assert.equal(replaySession(old, POLICY).at(-1).name, 'Opus');
  assert.equal(replaySession(old, POLICY, { estimateFollowUps: true }).at(-1).name, 'Sonnet');
  const compacted = [e('complex', 0.85), { ...e('standard', 0.8), afterCompaction: true }];
  assert.equal(replaySession(compacted, POLICY).at(-1).name, 'Sonnet');
  assert.equal(replaySession(compacted, POLICY, { compaction: false }).at(-1).name, 'Opus');
});

test('stats: counts short replies rated from context, struggles and moves down after compaction', () => {
  const r = (extra) => ({ ev: 'main-route', session: 's', selected: 'claude-opus-5-5', model: 'claude-opus-5-5', mode: 'on', reason: 'same tier', ...extra });
  const m = summariseMain([
    r({ prompt: { tier: 'standard', confidence: 0.65, followUp: 'last request' } }),
    r({ prompt: { tier: 'complex', confidence: 0.7, followUp: 'proposal' } }),
    r({ struggled: true, reason: 'previous turn struggled; up' }),
    r({ afterCompaction: true, model: 'sonnet', reason: 'down after compaction' }),
    r({ afterCompaction: true, reason: 'hold: context too large to move down' }),
  ]);
  assert.equal(m.followUps, 2); assert.equal(m.struggles, 1); assert.equal(m.compactions, 1);
});

test('decide: two unclear prompts in a row bring a raised session back to the selected model', () => {
  const base = { baseModel: 'claude-sonnet-5-5', contextTokens: 50000, policy: POLICY };
  const unclear = { tier: 'simple', confidence: 0.3 };
  let r = decide(null, { tier: 'complex', confidence: 0.85 }, base);
  assert.equal(r.tier, 'complex');
  r = decide(r.state, unclear, base);
  assert.equal(r.tier, 'complex'); assert.match(r.reason, /low confidence: hold/);
  r = decide(r.state, unclear, base);
  assert.equal(r.tier, 'standard'); assert.equal(r.model, null); assert.match(r.reason, /after 2 unclear/);
  // A clear prompt in between restarts the count.
  r = decide(null, { tier: 'complex', confidence: 0.85 }, base);
  r = decide(r.state, unclear, base);
  r = decide(r.state, { tier: 'complex', confidence: 0.85 }, base);
  r = decide(r.state, unclear, base);
  assert.equal(r.tier, 'complex');
  // unclearAfter: 0 turns it off.
  const off = merge(POLICY, { mainSession: { unclearAfter: 0 } });
  r = decide(null, { tier: 'complex', confidence: 0.85 }, { ...base, policy: off });
  for (let i = 0; i < 4; i++) r = decide(r.state, unclear, { ...base, policy: off });
  assert.equal(r.tier, 'complex');
});

import { mainMessages, priceSession, summariseCost, priceAll } from '../src/cost.mjs';

test('cost: turns priced from the transcript, against the selected model, with the cache rebuild', () => {
  const prices = POLICY.pricesPerMTok;
  const msg = (id, ts, model, u, extra = {}) => JSON.stringify({ type: 'assistant', timestamp: ts, ...extra, message: { id, model, usage: u } });
  const lines = [
    msg('a', '2027-01-01T00:00:01Z', 'claude-sonnet-5-5', { input_tokens: 0, output_tokens: 1000, cache_read_input_tokens: 100000 }),
    msg('b', '2027-01-01T00:00:11Z', 'claude-opus-5-6', { input_tokens: 0, output_tokens: 1000, cache_creation_input_tokens: 100000, cache_creation: { ephemeral_1h_input_tokens: 0 } }),
    msg('b', '2027-01-01T00:00:12Z', 'claude-opus-5-6', { input_tokens: 0, output_tokens: 1000, cache_creation_input_tokens: 100000, cache_creation: { ephemeral_1h_input_tokens: 0 } }),
    msg('s', '2027-01-01T00:00:13Z', 'claude-opus-5-6', { input_tokens: 999999, output_tokens: 0 }, { isSidechain: true }),
    msg('x', '2027-01-01T00:00:14Z', '<synthetic>', { input_tokens: 999999, output_tokens: 0 }),
  ];
  const m = mainMessages(lines);
  assert.equal(m.length, 2, 'one per message id; subagent and synthetic messages left out');
  const e = (ts, model) => ({ ts, ev: 'main-route', mode: 'on', selected: 'claude-sonnet-5-5', model });
  const t = priceSession([e('2027-01-01T00:00:00Z', 'claude-sonnet-5-5'), e('2027-01-01T00:00:10Z', 'claude-opus-5-6')], m, prices);
  assert.equal(t.length, 2);
  assert.equal(t[0].changed, false); assert.equal(t[1].changed, true);
  const sonnet = 0.01 + 0.01; // 1000 out at $10 + 100k read at $0.10 per MTok
  assert.ok(Math.abs(t[0].actual - sonnet) < 1e-9);
  // Opus: 1000 out at $20 + 100k written at $5. The same tokens on Sonnet: $10 + $2.5 per MTok.
  assert.ok(Math.abs(t[1].actual - (0.02 + 0.5)) < 1e-9);
  assert.ok(Math.abs(t[1].atSelected - (0.01 + 0.25)) < 1e-9);
  assert.ok(Math.abs(t[1].rebuild - 100000 * (5 - 0.2) / 1e6) < 1e-9, 'writes priced over reads');
  const s = summariseCost(t);
  assert.equal(s.rows[0].route, 'sonnet -> opus'); assert.equal(s.rows[1].route, 'kept the selected model');
  assert.ok(Math.abs(s.changeDiff - (0.52 - 0.26)) < 1e-9);
});

test('cost: a session with no transcript is left out, not guessed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'router-proj-'));
  const r = priceAll([{ ev: 'main-route', session: 'gone', ts: '2027-01-01T00:00:00Z', mode: 'on', selected: 'claude-sonnet-5-5', model: 'claude-sonnet-5-5' }], POLICY.pricesPerMTok, dir);
  assert.equal(r.turns, 0); assert.equal(r.sessions, 1); assert.equal(r.found, 0);
});

import { ownWords } from '../src/classify.mjs';

test('ownWords: wrappers out, a paste kept only when it is the whole prompt', () => {
  assert.equal(ownWords('[Image: source: /tmp/a.png] this is not nice'), 'this is not nice');
  assert.equal(ownWords('<ide_opened_file>The user opened x.ts</ide_opened_file> yes do it'), 'yes do it');
  assert.equal(ownWords('<pasted_content id="a">long review text</pasted_content id="a"> this is what the reviewer said'), 'this is what the reviewer said');
  assert.equal(ownWords('<pasted_content id="a">Read the README and run phase 1</pasted_content id="a">'), 'Read the README and run phase 1');
  assert.equal(ownWords('[Image: source: /tmp/a.png]'), '');
});

test('rateFollowUp: a wrapped short reply or a bare screenshot continues the work', () => {
  const last = { lastClear: { tier: 'standard', confidence: 0.8 } };
  const wrapped = '<ide_opened_file>The user opened a.ts</ide_opened_file> continue';
  assert.equal(rateFollowUp(wrapped, classify(wrapped), last).tier, 'standard');
  const shot = '[Image: source: /tmp/a.png]';
  assert.equal(rateFollowUp(shot, classify(shot), last).source, 'last request');
  assert.equal(rateFollowUp('', classify(''), last), null, 'no prompt at all is not a reply');
});
