// Re-run the main-session rules over logged sessions, with changed settings, to see what
// they would have chosen. Uses only what the log holds: each turn's prompt rating, context
// size and selected model. Prompt text is not needed.
//
//   node src/replay.mjs [--down-after=N] [--headroom=N] [--unclear-after=N] [--no-follow-ups] [--no-struggle] [--no-compaction]
//                       [--estimate-follow-ups]
//
// --estimate-follow-ups: logs written before 0.3.0 don't say which unclear prompts were short
// replies. This treats every one of them as continuing the last clear request: an upper bound.
import fs from 'node:fs';
import path from 'node:path';
import { decide, tierOf } from './main-route.mjs';
import { dataDir, loadPolicy } from './config.mjs';
import { merge } from './policy.mjs';

const TIER_NAMES = { simple: 'Haiku', standard: 'Sonnet', complex: 'Opus' };

/**
 * @param {object[]} entries  one session's log lines, oldest first
 * @param {object} policy
 * @param {{followUps?:boolean, struggle?:boolean, compaction?:boolean, estimateFollowUps?:boolean}} use  which signals to keep
 * @returns {{tier:string|null, model:string, logged:string, reason:string}[]}  one per turn
 */
export function replaySession(entries, policy, { followUps = true, struggle = true, compaction = true, estimateFollowUps = false } = {}) {
  const min = policy.minConfidence ?? 0.6;
  let state = null, lastClear = null;
  const out = [];
  for (const e of entries) {
    if (e.ev !== 'main-route') continue;
    let c = e.prompt ? { tier: e.prompt.tier, confidence: e.prompt.confidence } : null;
    // Without follow-ups, a short reply is as unclear as it was before 0.3.0.
    if (c && e.prompt.followUp && !followUps) c = { tier: 'simple', confidence: 0.3 };
    if (c && !e.prompt.followUp && c.confidence >= min) lastClear = c.tier;
    if (c && estimateFollowUps && followUps && c.confidence < min && lastClear) c = { tier: lastClear, confidence: 0.65 };
    const r = decide(state, c, {
      baseModel: e.selected, contextTokens: e.contextTokens ?? undefined, policy,
      struggled: struggle && e.struggled === true, afterCompaction: compaction && e.afterCompaction === true,
    });
    state = r.state;
    const model = r.model ?? e.selected;
    out.push({ tier: r.tier, model, name: TIER_NAMES[tierOf(model, policy.models)] ?? model, logged: e.model, reason: r.reason });
  }
  return out;
}

/** Turns by model, model changes between turns, and turns that differ from the log. */
export function summariseReplay(sessions) {
  const byModel = {};
  let turns = 0, switches = 0, differ = 0, holds = 0;
  for (const turnsOf of sessions) {
    let prev = null;
    for (const t of turnsOf) {
      turns++;
      byModel[t.name ?? t.model] = (byModel[t.name ?? t.model] ?? 0) + 1;
      if (prev !== null && prev !== t.model) switches++;
      if (t.model !== t.logged) differ++;
      if (/low confidence/.test(t.reason)) holds++;
      prev = t.model;
    }
  }
  return { turns, byModel, switches, differ, lowConfidence: holds };
}

function readSessions(dir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { /* none */ }
  return files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean)
    .flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }));
}

if (process.argv[1]?.endsWith('replay.mjs')) {
  const args = Object.fromEntries(process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? true];
  }));
  const base = loadPolicy();
  const changed = merge(base, { mainSession: {
    ...(args['down-after'] ? { downAfter: Number(args['down-after']) } : {}),
    ...(args['unclear-after'] ? { unclearAfter: Number(args['unclear-after']) } : {}),
    ...(args.headroom ? { downHeadroom: Number(args.headroom) } : {}),
  } });
  const use = { followUps: !args['no-follow-ups'], struggle: !args['no-struggle'], compaction: !args['no-compaction'],
    estimateFollowUps: !!args['estimate-follow-ups'] };
  const sessions = readSessions(path.join(dataDir(), 'main'));
  const now = summariseReplay(sessions.map((s) => replaySession(s, base)));
  const what = summariseReplay(sessions.map((s) => replaySession(s, changed, use)));
  const row = (name, s) => `| ${name} | ${s.turns} | ${Object.entries(s.byModel).sort((a, b) => b[1] - a[1]).map(([m, n]) => `${m} ${n}`).join(', ')} | ${s.switches} | ${s.lowConfidence} |`;
  console.log('| Rules | Turns | Turns by model | Model changes | Low-confidence holds |\n|---|---|---|---|---|');
  console.log(row('Current settings', now));
  console.log(row('With your changes', what));
  console.log(`\nTurns where the current settings differ from the log: ${now.differ} of ${now.turns} (older logs were written by earlier rules).`);
  if (use.estimateFollowUps) console.log('Follow-ups are estimated: every unclear prompt in older logs counts as continuing the last clear request, so this is an upper bound.');
}
