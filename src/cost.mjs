// What the main session's turns cost, priced from Claude Code's own transcripts.
// The router logs only its choices, so each turn's tokens are found in the session
// transcript by time: a turn runs from its route entry to the next one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { costOf } from './stats.mjs';

const family = (model, prices) => Object.keys(prices).find((k) => String(model ?? '').includes(k));

/** The main conversation's assistant messages, oldest first, one per message id (the last write has the full usage). */
export function mainMessages(lines) {
  const byId = new Map();
  for (const l of lines) {
    let e; try { e = JSON.parse(l); } catch { continue; }
    const m = e.message;
    if (e.type !== 'assistant' || e.isSidechain || !m?.usage || !m.id || m.model === '<synthetic>') continue;
    const u = m.usage, w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    byId.set(m.id, { ts: byId.get(m.id)?.ts ?? e.timestamp, model: m.model, in: u.input_tokens ?? 0, out: u.output_tokens ?? 0,
      read: u.cache_read_input_tokens ?? 0, w1h, w5m: (u.cache_creation_input_tokens ?? 0) - w1h });
  }
  return [...byId.values()].sort((a, b) => (a.ts < b.ts ? -1 : 1));
}

/**
 * Price one session's turns.
 * @param {object[]} entries   the session's main-route entries, oldest first
 * @param {object[]} messages  mainMessages() of its transcript
 * @returns {{changed:boolean, shadow:boolean, selected:string, actual:number, atSelected:number, rebuild:number}[]}
 *   one per turn that has usage. `rebuild` is what the model change added: the first request
 *   of a turn that runs on another model than the turn before writes the whole context to
 *   a new cache instead of reading it, so the extra is writes priced over reads.
 */
export function priceSession(entries, messages, prices) {
  const out = [];
  entries.forEach((e, i) => {
    const end = entries[i + 1]?.ts ?? '\uffff';
    const us = messages.filter((m) => m.ts >= e.ts && m.ts < end);
    if (!us.length) return;
    const sel = family(e.selected, prices);
    const changed = e.mode === 'on' && family(e.model, prices) !== sel;
    const prev = entries[i - 1];
    const switched = prev && prev.selected === e.selected && prev.model !== e.model;
    const p = prices[family(us[0].model, prices)];
    out.push({
      changed, shadow: e.mode === 'shadow', selected: sel, model: family(e.model, prices),
      actual: us.reduce((s, u) => s + (costOf(u, prices) ?? 0), 0),
      atSelected: us.reduce((s, u) => s + (costOf(u, prices, sel) ?? 0), 0),
      rebuild: switched && p ? (us[0].w5m * (p.write5m - p.read) + us[0].w1h * (p.write1h - p.read)) / 1e6 : 0,
    });
  });
  return out;
}

/** Group priced turns by what the router did. */
export function summariseCost(turns) {
  const rows = new Map();
  let total = 0, rebuild = 0;
  for (const t of turns) {
    const key = t.changed ? `${t.selected} -> ${t.model}` : 'kept the selected model';
    const r = rows.get(key) ?? { route: key, turns: 0, actual: 0, atSelected: 0 };
    r.turns++; r.actual += t.actual; r.atSelected += t.atSelected;
    rows.set(key, r); total += t.actual; rebuild += t.rebuild;
  }
  const list = [...rows.values()].sort((a, b) => (a.route.startsWith('kept') ? 1 : 0) - (b.route.startsWith('kept') ? 1 : 0) || b.turns - a.turns);
  return { rows: list, total, rebuild, turns: turns.length,
    changeDiff: list.filter((r) => !r.route.startsWith('kept')).reduce((s, r) => s + r.actual - r.atSelected, 0) };
}

/** Transcript lines for a session id, found under the projects folder, or null. */
export function readTranscript(session, projectsDir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects')) {
  try {
    for (const d of fs.readdirSync(projectsDir)) {
      const f = path.join(projectsDir, d, `${session}.jsonl`);
      if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
    }
  } catch { /* no projects folder */ }
  return null;
}

/** Price every logged session whose transcript is still there. */
export function priceAll(entries, prices, projectsDir) {
  const bySession = new Map();
  for (const e of entries) if (e.ev === 'main-route') bySession.set(e.session, [...(bySession.get(e.session) ?? []), e]);
  const turns = []; let found = 0;
  for (const [session, es] of bySession) {
    const lines = readTranscript(session, projectsDir);
    if (!lines) continue;
    found++;
    turns.push(...priceSession(es.sort((a, b) => (a.ts < b.ts ? -1 : 1)), mainMessages(lines), prices));
  }
  return { ...summariseCost(turns), sessions: bySession.size, found };
}
