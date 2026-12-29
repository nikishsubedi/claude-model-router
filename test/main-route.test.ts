// Main-session routing through the engine: `claude plugin test .`
// The hooks registered with `on` here stand for the engine beneath the plugin.
import { expect, mock, test } from 'claude-code/testing';

const HOME = '/home/u';
const DIR = `${HOME}/.claude/model-router`;
const POLICY = {
  mode: 'on',
  models: { simple: 'haiku', standard: 'sonnet', complex: 'opus' },
  minConfidence: 0.6,
  mainSession: { mode: 'on', downAfter: 3, downLimits: { simple: 90000, standard: 120000 }, downHeadroom: 20000 },
};
const SIMPLE = 'Find where VAT is calculated';
const STANDARD = 'Implement the CSV export';
const COMPLEX = 'Fix the race condition in reservations';

type World = { sent: string[]; agentSent: string[]; notices: string[]; files: Record<string, string>; log: () => any[] };
type Opts = { policy?: unknown; env?: Record<string, string>; ctx?: number; failModel?: string; logFails?: boolean };

function world(on: any, { policy = POLICY, env = {}, ctx = 1000, failModel, logFails }: Opts = {}): World {
  const w: World = {
    sent: [], agentSent: [], notices: [], files: {},
    log: () => Object.entries(w.files).filter(([p]) => p.startsWith(`${DIR}/main/`))
      .flatMap(([, t]) => t.trim().split('\n').map((l) => JSON.parse(l))),
  };
  mock.env(on, { HOME, ...env });
  on('session.id', () => ({ value: 'sess-1' }));
  on('session.usage', () => ({ value: { startedAt: 0, context: { tokens: ctx, window: 200000 }, rateLimits: [] } }));
  on('ui.log', (_: unknown, e: { text: string }) => { w.notices.push(e.text); return { value: undefined }; });
  on('fs.read', (_: unknown, e: { path: string }) => {
    if (e.path === `${DIR}/policy.json`) return { deny: 'ENOENT' };
    if (e.path.endsWith('/policy.json')) return { value: typeof policy === 'string' ? policy : JSON.stringify(policy) };
    return e.path in w.files ? { value: w.files[e.path] } : { deny: 'ENOENT' };
  });
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    if (logFails) return { deny: 'EACCES' };
    w.files[e.path] = e.text; return { value: undefined };
  });
  on('prompt.submit', (_: unknown, e: { text: string }) => ({ text: e.text }));
  on('turn.step', async function* (_: unknown, e: { turnId: string; index: number; model: string; agentId?: string }) {
    (e.agentId ? w.agentSent : w.sent).push(e.model);
    if (failModel && e.model === failModel) return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: null };
    yield { kind: 'text', index: 0, text: 'ok' };
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: null };
  });
  return w;
}

let turnNo = 0;
/** A prompt typed at the terminal, then its turn of `steps` requests on the selected model. */
async function ask($: any, text: string, selected: string, { steps = 1, extra = {} as Record<string, unknown> } = {}) {
  await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, ...extra });
  const turnId = `t${++turnNo}`;
  for (let index = 0; index < steps; index++) await step($, { turnId, index, model: selected, messageCount: 1 });
  return turnId;
}
async function step($: any, e: Record<string, unknown>) {
  const s = $.turn.step(e);
  for await (const _ of s) { /* drain */ }
  return s.result;
}

test('complex work moves up for every step of the turn; subagent steps are untouched', async ($, on) => {
  const w = world(on);
  const t = await ask($, COMPLEX, 'claude-sonnet-5-5', { steps: 3 });
  await step($, { turnId: t, index: 3, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'a1' });
  expect(w.sent).toEqual(['opus', 'opus', 'opus']);
  expect(w.agentSent).toEqual(['claude-haiku-5-5']);
});

test('"yes" after an Opus turn stays on Opus', async ($, on) => {
  const w = world(on);
  await ask($, COMPLEX, 'claude-sonnet-5-5');
  await ask($, 'yes', 'claude-sonnet-5-5');
  expect(w.sent).toEqual(['opus', 'opus']);
});

test('"yes" after a routed Haiku turn returns to the selected model', async ($, on) => {
  const w = world(on);
  for (const p of [SIMPLE, SIMPLE, SIMPLE, 'yes']) await ask($, p, 'claude-opus-5-5');
  expect(w.sent).toEqual(['claude-opus-5-5', 'claude-opus-5-5', 'haiku', 'claude-opus-5-5']);
});

test('a pinned full model ID goes out unchanged on its own tier', async ($, on) => {
  const w = world(on);
  await ask($, STANDARD, 'claude-sonnet-5-5-20261001');
  await ask($, 'yes', 'claude-sonnet-5-5-20261001');
  expect(w.sent).toEqual(['claude-sonnet-5-5-20261001', 'claude-sonnet-5-5-20261001']);
});

test('a failed routed request turns routing off for the session and says so once', async ($, on) => {
  const w = world(on, { failModel: 'opus' });
  await ask($, COMPLEX, 'claude-sonnet-5-5', { steps: 2 });
  await ask($, COMPLEX, 'claude-sonnet-5-5');
  expect(w.sent).toEqual(['opus', 'claude-sonnet-5-5', 'claude-sonnet-5-5']);
  expect(w.notices.length).toBe(1);
  expect(w.notices[0]).toMatch(/routing is off for the rest of this session/);
  expect(w.log().some((l) => l.ev === 'main-disabled' && l.model === 'opus')).toBe(true);
});

test('slash commands and task notifications are not classified', async ($, on) => {
  const w = world(on);
  await ask($, COMPLEX, 'claude-sonnet-5-5', { extra: { command: { name: 'review', args: COMPLEX } } });
  await ask($, COMPLEX, 'claude-sonnet-5-5', { extra: { origin: { kind: 'task-notification' } } });
  expect(w.sent).toEqual(['claude-sonnet-5-5', 'claude-sonnet-5-5']);
});

test('shadow logs the choice and changes nothing', async ($, on) => {
  const w = world(on, { policy: { ...POLICY, mainSession: { ...POLICY.mainSession, mode: 'shadow' } } });
  await ask($, COMPLEX, 'claude-sonnet-5-5');
  expect(w.sent).toEqual(['claude-sonnet-5-5']);
  const [l] = w.log();
  expect(l).toMatchObject({ ev: 'main-route', mode: 'shadow', model: 'opus', routed: true, applied: false });
});

test('MODEL_ROUTER_MODE=off turns main-session routing off, log included', async ($, on) => {
  const w = world(on, { env: { MODEL_ROUTER_MODE: 'off' } });
  await ask($, COMPLEX, 'claude-sonnet-5-5');
  expect(w.sent).toEqual(['claude-sonnet-5-5']);
  expect(w.log()).toEqual([]);
});

test('a broken policy file keeps the selected model', async ($, on) => {
  const w = world(on, { policy: '{oops' });
  await ask($, COMPLEX, 'claude-sonnet-5-5');
  expect(w.sent).toEqual(['claude-sonnet-5-5']);
});

test('the log is one file per session and holds no prompt text', async ($, on) => {
  const w = world(on);
  await ask($, `${COMPLEX} SECRET_WORD`, 'claude-sonnet-5-5');
  expect(Object.keys(w.files)).toEqual([`${DIR}/main/sess-1.jsonl`]);
  expect(w.files[`${DIR}/main/sess-1.jsonl`]).not.toMatch(/SECRET_WORD/);
  expect(w.log()[0]).toMatchObject({ selected: 'claude-sonnet-5-5', model: 'opus', tier: 'complex', applied: true });
});

test('a logging failure does not change routing', async ($, on) => {
  const w = world(on, { logFails: true });
  await ask($, COMPLEX, 'claude-sonnet-5-5');
  expect(w.sent).toEqual(['opus']);
});
