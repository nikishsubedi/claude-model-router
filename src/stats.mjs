import fs from 'node:fs';
import path from 'node:path';
import { dataDir, loadPolicy, logFile } from './config.mjs';
import { priceAll } from './cost.mjs';

export function costOf(u, prices, as) {
  const name = as ?? Object.keys(prices).find((k) => (u.model ?? '').includes(k));
  const p = prices[name];
  if (!p) return null;
  const mult = p.longAbove && u.in + u.read + u.w5m + u.w1h > p.longAbove ? p.longMultiplier : 1;
  return mult * (u.in * p.in + u.out * p.out + u.read * p.read + u.w5m * p.write5m + u.w1h * p.write1h) / 1e6;
}

export function summarise(entries, prices) {
  const starts = new Map(entries.filter((e) => e.ev === 'start').map((e) => [e.agentId, e]));
  const routes = new Map(entries.filter((e) => e.ev === 'route').map((e) => [e.call, e]));
  // A resumed agent stops more than once and its transcript is cumulative: keep the last stop.
  const stops = new Map(entries.filter((e) => e.ev === 'stop').map((e) => [e.agentId, e]));
  const rows = new Map();
  for (const [id, s] of stops) {
    const start = starts.get(id);
    const r = routes.get(start?.call);
    // Runs the router left alone (forks, agents with their own model) still count, on their own row.
    // A stop with no usage and no start is not a run.
    if (!r && !s.usage?.length) continue;
    const model = r?.model ?? start?.resolvedModel ?? s.usage[0]?.model ?? 'unknown';
    const parent = r && Object.keys(prices).find((k) => (r.parentModel ?? '').includes(k));
    const key = r
      ? `${r.mode === 'shadow' ? '(shadow) ' : ''}${r.category ?? 'explicit'} -> ${r.model}`
      : `${s.agent || 'unknown'} (not routed) -> ${model}`;
    const row = rows.get(key) ?? { route: key, routed: !!r, runs: 0, blocked: 0, ms: 0, cost: 0, atParent: r ? 0 : null };
    row.runs++; row.blocked += s.blocked ? 1 : 0; row.ms += s.ms ?? 0;
    for (const u of s.usage ?? []) { row.cost += costOf(u, prices) ?? 0; if (r) row.atParent += costOf(u, prices, parent) ?? 0; }
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.runs - a.runs);
}

/**
 * Main-session turns from the per-session logs: turns by selected and chosen model, and how
 * often the model would change between turns. Each change re-reads the context at full price.
 */
export function summariseMain(entries) {
  const rows = new Map();
  const sessions = new Map();
  let turns = 0, switches = 0, disabled = 0, followUps = 0, struggles = 0, compactions = 0;
  for (const e of entries) {
    if (e.ev === 'main-disabled') { disabled++; continue; }
    if (e.ev !== 'main-route') continue;
    turns++;
    if (e.prompt?.followUp) followUps++;
    if (e.struggled) struggles++;
    if (e.afterCompaction && /down after compaction/.test(e.reason ?? '')) compactions++;
    const prev = sessions.get(e.session);
    // A change of selected model (/model, a fallback) is the user's, not the router's.
    if (prev && prev.selected === e.selected && prev.model !== e.model) switches++;
    sessions.set(e.session, e);
    const key = `${e.mode === 'shadow' ? '(shadow) ' : ''}${e.selected} -> ${e.model}`;
    const row = rows.get(key) ?? { route: key, turns: 0 };
    row.turns++; rows.set(key, row);
  }
  return { rows: [...rows.values()].sort((a, b) => b.turns - a.turns), sessions: sessions.size, turns, switches, disabled, followUps, struggles, compactions };
}

const readJsonl = (f) => {
  try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); }
  catch { return []; }
};

function mainEntries() {
  const dir = path.join(dataDir(), 'main');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort(); } catch { /* none yet */ }
  return files.flatMap((f) => readJsonl(path.join(dir, f)));
}

if (process.argv[1]?.endsWith('stats.mjs')) {
  const entries = readJsonl(logFile());
  const rows = summarise(entries, loadPolicy().pricesPerMTok);
  console.log('## Subagents\n');
  if (!rows.length) console.log('No finished subagent runs logged yet.');
  else {
    console.log('| Route | Runs | Blocked | Avg time | API-price cost | Same tokens on parent model |\n|---|---|---|---|---|---|');
    for (const r of rows) console.log(`| ${r.route} | ${r.runs} | ${r.blocked} (${Math.round(100 * r.blocked / r.runs)}%) | ${(r.ms / r.runs / 1000).toFixed(1)}s | $${r.cost.toFixed(4)} | ${r.atParent === null ? '-' : `$${r.atParent.toFixed(4)}`} |`);
    console.log('\nThe last column reprices the tokens used. It is not measured savings: another model would have used a different number of tokens.');
    if (rows.some((r) => !r.routed)) console.log('"(not routed)" rows are agents the router left on their own model: forks share the parent\'s prompt cache, and agents with a set model keep it.');
  }

  const hints = entries.filter((e) => e.ev === 'hint');
  if (hints.length) {
    const n = (k) => hints.filter((h) => h.kind === k).length;
    const low = loadPolicy().models.simple;
    const routed = entries.filter((e) => e.ev === 'route' && e.mode === 'on' && e.model === low).length;
    console.log(`\nHints to the main model: ${n('offload')} to hand search and explain work to a ${low} subagent, ${n('escalate')} to hand hard work to a stronger one. Subagent runs sent to ${low}: ${routed}.`);
  }

  const main = summariseMain(mainEntries());
  console.log('\n## Main session\n');
  if (!main.turns) console.log('No main-session turns logged yet.');
  else {
    console.log('| Selected -> chosen | Turns |\n|---|---|');
    for (const r of main.rows) console.log(`| ${r.route} | ${r.turns} |`);
    console.log(`\n${main.turns} turn${main.turns === 1 ? "" : "s"} in ${main.sessions} session${main.sessions === 1 ? "" : "s"}. Model changes between turns: ${main.switches}; each one rebuilds the prompt cache.`);
    console.log(`Short replies rated from context: ${main.followUps}. Turns raised after a struggling turn: ${main.struggles}. Moves down right after a compaction: ${main.compactions}.`);
    if (main.disabled) console.log(`Routing was turned off after a failed request in ${main.disabled} session${main.disabled === 1 ? '' : 's'}.`);
    console.log('"(shadow)" rows are what the router would have picked; those turns ran on the selected model.');
    const cost = priceAll(mainEntries(), loadPolicy().pricesPerMTok);
    if (cost.turns) {
      const $ = (n) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
      console.log('\n### Main-session cost\n\n| Router\'s choice | Turns | Cost | Same tokens on the selected model | Difference |\n|---|---|---|---|---|');
      for (const r of cost.rows) console.log(`| ${r.route} | ${r.turns} | ${$(r.actual)} | ${$(r.atSelected)} | ${r.route.startsWith('kept') ? '-' : $(r.actual - r.atSelected)} |`);
      console.log(`\nTotal ${$(cost.total)} over ${cost.turns} turns, at API list prices, from ${cost.found} of ${cost.sessions} session transcripts.`);
      console.log(`Where the router changed the model: ${$(cost.changeDiff)} against the selected model. Model changes also rebuilt the cache for about ${$(cost.rebuild)} (an estimate, already in the costs above).`);
      console.log('The "same tokens" column reprices the tokens used; another model would have used a different number of tokens, so the difference is not measured savings.');
    }
  }
}
