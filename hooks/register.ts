// Main-session routing. Subagents are routed by the command hook in src/hook.mjs.
//
// prompt.submit classifies the prompt (the text is stored or logged only when
// mainSession.logPromptText is on). A short reply with no clear action ("yes", "continue")
// is rated by what it answers: the step Claude offered at the end of its last reply
// (read at turn.complete), else the last clear request. A turn whose tool calls kept
// failing raises the next turn by a tier. Right after a compaction, one smaller prompt is
// enough to move down. The first turn.step of the turn decides once, and every step of
// that turn reuses the choice.
// Anything that goes wrong leaves the request as it was, on the model the user selected.
import type { EngineInterface, Register, TurnStepInput } from 'claude-code';
import { atom, read, update } from 'claude-code';
import type { Choice, MainState, Pending, Rating, TurnStats } from '../types';
import { classify } from '../src/classify.mjs';
import { decide } from '../src/main-route.mjs';
import { emptyTurn, rateFollowUp, readProposal, recordCall, struggled } from '../src/context.mjs';
import { mainMode, merge } from '../src/policy.mjs';

const EMPTY: MainState = { route: null, pending: null, turn: null, disabled: false };
const MAIN = atom({ plugin: 'model-router', key: 'main' } as const, EMPTY);

// Also kept here, so a turn keeps its choice even if a state write fails.
let current: { id: string; choice: Choice } | null = null;
let disabledHere = false;
// The running turn's tool calls, counted here and saved when the turn ends.
let turnStats: TurnStats = emptyTurn();

type Policy = Record<string, any>;

async function loadPolicy($: EngineInterface): Promise<{ policy: Policy; dir: string | null }> {
  const json = async (path: string) => {
    try { return JSON.parse(await $.fs.read(path)); } catch { return {}; }
  };
  const home = await $.env.get('HOME');
  const dir = (await $.env.get('MODEL_ROUTER_HOME')) || (home ? `${home}/.claude/model-router` : null);
  const policy = merge(await json(`${$.plugin.root}/policy.json`), dir ? await json(`${dir}/policy.json`) : {});
  const mode = await $.env.get('MODEL_ROUTER_MODE');
  if (mode) policy.mode = mode;
  return { policy, dir };
}

// One file per session, appended by rewriting: $.fs has no append. Failures are dropped:
// logging must never change what is routed.
let logged: Promise<void> = Promise.resolve();
function log($: EngineInterface, dir: string | null, entry: Record<string, unknown>): Promise<void> {
  if (!dir) return logged;
  logged = logged.then(async () => {
    const session = String(await $.session.id()).replace(/[^\w.-]/g, '_');
    const path = `${dir}/main/${session}.jsonl`;
    let old = '';
    try { old = await $.fs.read(path); } catch { /* first line */ }
    await $.fs.write(path, old + JSON.stringify({ ts: new Date().toISOString(), session, ...entry }) + '\n');
  }).catch(() => {});
  return logged;
}

async function choose($: EngineInterface, e: TurnStepInput): Promise<Choice> {
  if (current?.id === e.turnId) return current.choice;
  const s = await read($, MAIN);
  if (s.turn?.id === e.turnId) return (current = s.turn).choice; // after a reload mid-turn

  // First step of a new turn: decide once.
  let choice: Choice = { mode: 'off', model: null, tier: null };
  let route = s.route;
  try {
    const { policy, dir } = await loadPolicy($);
    const mode = mainMode(policy);
    if (mode !== 'off' && !s.disabled && !disabledHere) {
      let ctx: number | undefined;
      try { ctx = (await $.session.usage()).context.tokens; } catch { /* unknown: never move down */ }
      const hard = struggled(s.lastTurn, policy);
      const compacted = s.compacted === true;
      const r = decide(s.route, s.pending, { baseModel: e.model, contextTokens: ctx, policy, struggled: hard, afterCompaction: compacted });
      choice = { mode, model: r.model, tier: r.tier };
      route = r.state;
      const p = s.pending;
      await log($, dir, {
        ev: 'main-route', turn: e.turnId, mode, selected: e.model, model: r.model ?? e.model, tier: r.tier,
        routed: r.routed, applied: mode === 'on' && r.routed, reason: r.reason, contextTokens: ctx ?? null,
        ...(hard ? { struggled: true } : {}), ...(compacted ? { afterCompaction: true } : {}),
        prompt: p ? { tier: p.tier, category: p.category, risk: p.risk, confidence: p.confidence, reasons: p.reasons,
          ...(p.followUp ? { followUp: p.followUp } : {}), ...(p.text !== undefined ? { text: p.text } : {}) } : null,
      });
    }
  } finally {
    current = { id: e.turnId, choice };
    await update($, MAIN, (v) => ({ ...v, route, pending: null, lastTurn: null, compacted: false, turn: current }));
  }
  return choice;
}

async function disable($: EngineInterface, e: TurnStepInput, model: string, error: string) {
  if (disabledHere) return;
  disabledHere = true;
  try { await update($, MAIN, (v) => ({ ...v, disabled: true })); } catch { /* the module flag still holds */ }
  $.ui.log(`model-router: a request routed to ${model} failed, so main-session routing is off for the rest of this session. Your selected model (${e.model}) is used from now on.`);
  try { await log($, (await loadPolicy($)).dir, { ev: 'main-disabled', turn: e.turnId, step: e.index, selected: e.model, model, error }); } catch { /* logged or not, routing stays off */ }
}

export const register: Register = (on) => {
  on('prompt.submit', async ($, e, next) => {
    // A prompt delivered into a running turn can't change that turn's model.
    if (e.turnId === undefined) {
      try {
        const skip = e.command !== undefined || e.isMeta === true || e.origin.kind === 'task-notification';
        let pending: Pending | null = null;
        let lastClear: Rating | null | undefined;
        if (!skip) {
          const { policy } = await loadPolicy($);
          const ms = policy.mainSession ?? {};
          const minConfidence = policy.minConfidence ?? 0.6;
          const c = classify(e.text);
          pending = { tier: c.tier, category: c.category, risk: c.risk, confidence: c.confidence, reasons: c.reasons };
          if (c.confidence >= minConfidence) lastClear = { tier: c.tier, confidence: c.confidence };
          else if (ms.followUps !== false) {
            const s = await read($, MAIN);
            const f = rateFollowUp(e.text, c, { proposal: s.proposal, lastClear: s.lastClear, maxLength: ms.followUpMaxLength, minConfidence });
            if (f) pending = { ...pending, tier: f.tier, confidence: f.confidence, followUp: f.source,
              reasons: [...c.reasons, f.source === 'proposal' ? 'answers the step offered' : 'continues the last request'] };
          }
          if (ms.logPromptText === true) pending = { ...pending, text: e.text };
        }
        await update($, MAIN, (v) => ({ ...v, pending, ...(lastClear ? { lastClear } : {}) }));
      } catch { /* no classification: the turn holds its model */ }
    }
    return next(e);
  }).catch(($, e, next) => next(e)); // the prompt always goes through as typed

  // Count the main conversation's tool calls and failures. Only observes: the call and its
  // result pass through as they are.
  on('tool.call', async ($, e, next) => {
    const r = await next(e);
    if (e.agentId === undefined) {
      try {
        const command = e.tool === 'Bash' ? e.command : undefined;
        turnStats = recordCall(turnStats, { tool: e.tool, command, isError: r.deny === undefined && r.isError === true });
      } catch { /* not counted */ }
    }
    return r;
  }).catch(($, e, next) => next(e)); // never stand between a tool call and its tool

  // A compaction rebuilds the prompt cache, so the next turn can change model for free.
  on('session.compact', async ($, e, next) => {
    const r = await next(e);
    if (e.agentId === undefined && 'messages' in r) {
      try { await update($, MAIN, (v) => ({ ...v, compacted: true })); } catch { /* the next turn waits as usual */ }
    }
    return r;
  }).catch(($, e, next) => next(e)); // compaction always goes ahead as it would

  // What Claude offered to do next, so a reply of "yes" can be rated, and how the turn went.
  // Only the rating and the counts are kept.
  on('turn.complete', async ($, e, next) => {
    const r = await next(e);
    if (e.agentId === undefined) {
      const lastTurn: TurnStats = { ...turnStats, aborted: e.isAborted || e.reason !== 'answer' };
      turnStats = emptyTurn();
      try {
        const { policy } = await loadPolicy($);
        const proposal = readProposal(e.answer, { minConfidence: policy.minConfidence ?? 0.6 });
        await update($, MAIN, (v) => ({ ...v, proposal, lastTurn }));
      } catch { /* no proposal or counts: the next turn is rated on its prompt alone */ }
    }
    return r;
  });

  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) return yield* next(e); // subagents are routed by src/hook.mjs

    let choice: Choice | null = null;
    try { choice = await choose($, e); } catch { /* fall through unchanged */ }
    if (!choice || choice.mode !== 'on' || !choice.model || disabledHere) return yield* next(e);

    const model = choice.model;
    let result;
    try {
      result = yield* next({ ...e, model });
    } catch (err) {
      if (!next.signal.aborted) await disable($, e, model, err instanceof Error ? err.message : String(err));
      throw err;
    }
    if (result.stopReason === null && !next.signal.aborted) await disable($, e, model, 'no response');
    return result;
  });
};
