import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const dataDir = () => process.env.MODEL_ROUTER_HOME || path.join(os.homedir(), '.claude', 'model-router');
export const logFile = () => path.join(dataDir(), 'log.jsonl');

const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {
  if (e.code !== 'ENOENT') process.stderr.write(`model-router: ignoring ${f}: ${e.message}\n`);
  return {};
} };
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const merge = (a, b) => { const o = { ...a }; for (const k in b) o[k] = isObj(a[k]) && isObj(b[k]) ? merge(a[k], b[k]) : b[k]; return o; };

/** Defaults shipped with the plugin, then ~/.claude/model-router/policy.json, then MODEL_ROUTER_MODE. */
export function loadPolicy() {
  const shipped = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'policy.json');
  const p = merge(read(shipped), read(path.join(dataDir(), 'policy.json')));
  if (process.env.MODEL_ROUTER_MODE) p.mode = process.env.MODEL_ROUTER_MODE;
  return p;
}
