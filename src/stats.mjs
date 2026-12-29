import fs from 'node:fs';
import { loadPolicy, logFile } from './config.mjs';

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
    const r = routes.get(starts.get(id)?.call);
    if (!r) continue;
    const parent = Object.keys(prices).find((k) => (r.parentModel ?? '').includes(k));
    const key = `${r.mode === 'shadow' ? '(shadow) ' : ''}${r.category ?? 'explicit'} -> ${r.model}`;
    const row = rows.get(key) ?? { route: key, runs: 0, blocked: 0, ms: 0, cost: 0, atParent: 0 };
    row.runs++; row.blocked += s.blocked ? 1 : 0; row.ms += s.ms ?? 0;
    for (const u of s.usage) { row.cost += costOf(u, prices) ?? 0; row.atParent += costOf(u, prices, parent) ?? 0; }
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => b.runs - a.runs);
}

if (process.argv[1]?.endsWith('stats.mjs')) {
  let entries = [];
  try { entries = fs.readFileSync(logFile(), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { /* no log yet */ }
  const rows = summarise(entries, loadPolicy().pricesPerMTok);
  if (!rows.length) console.log('No finished subagent runs logged yet.');
  else {
    console.log('| Route | Runs | Blocked | Avg time | API-price cost | Same tokens on parent model |\n|---|---|---|---|---|---|');
    for (const r of rows) console.log(`| ${r.route} | ${r.runs} | ${r.blocked} (${Math.round(100 * r.blocked / r.runs)}%) | ${(r.ms / r.runs / 1000).toFixed(1)}s | $${r.cost.toFixed(4)} | $${r.atParent.toFixed(4)} |`);
    console.log('\nThe last column reprices the tokens used. It is not measured savings: another model would have used a different number of tokens.');
  }
}
