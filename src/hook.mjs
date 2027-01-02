// One entry point for every hook event. Whatever goes wrong, exit 0 with no output:
// Claude Code then picks the model exactly as it would without the router.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { classify, clampTier, nextTier } from './classify.mjs';
import { askProvider } from './provider.mjs';
import { loadPolicy, dataDir, logFile } from './config.mjs';

export const BLOCKED = 'ROUTER_BLOCKED';

function log(entry) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    fs.appendFileSync(logFile(), JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
  } catch { /* logging must never break a session */ }
}

const emit = (out) => process.stdout.write(JSON.stringify({ hookSpecificOutput: out }));

// Travels with the task, because a background agent's result never passes through a hook the
// main session can see. The line itself tells the main session what to do next.
function escalationNote(next) {
  const then = next
    ? `re-dispatch with model: "${next}" and include these findings`
    : 'already on the top tier, ask the user';
  return `\n\nIf you cannot finish this, cannot verify your result, or find it is much larger or riskier than described, stop instead of guessing. End your report with one line: ${BLOCKED} (${then}): <what you tried and what you learned>`;
}

async function preToolUse(i, policy) {
  const input = i.tool_input ?? {};
  const agent = input.subagent_type || 'general-purpose';
  const base = { ev: 'route', session: i.session_id, call: i.tool_use_id, agent, parentModel: i.model, mode: policy.mode };

  // Agents that define their own model, and models Claude or the user picked, are left alone.
  if (!policy.routeAgents.includes(agent)) return;
  if (input.model) return log({ ...base, model: input.model, source: 'explicit' });

  const text = `${input.description ?? ''}\n${input.prompt ?? ''}`;
  const c = classify(text, { agentType: agent });
  let { tier } = c;
  let source = 'rules';
  if (c.confidence < policy.minConfidence) {
    const second = await askProvider(text, policy.provider);
    if (second) { tier = second; source = policy.provider.type; if (c.risk === 'high') tier = clampTier(tier, { min: 'standard' }); }
    else { tier = clampTier(tier, { min: 'standard' }); source = 'low-confidence default'; }
  }
  tier = clampTier(tier, policy.agentBounds?.[agent]);
  const model = policy.models[tier];

  log({ ...base, tier, model, source, category: c.category, risk: c.risk, confidence: c.confidence, reasons: c.reasons,
    task: crypto.createHash('sha256').update(text).digest('hex').slice(0, 12), ...(policy.logPrompts ? { text } : {}) });
  if (policy.mode !== 'on') return;

  const next = nextTier(tier);
  // updatedInput replaces the whole input, so spread the original. No permissionDecision:
  // the router picks a model, it does not approve anything.
  emit({ hookEventName: 'PreToolUse', updatedInput: { ...input, model, prompt: input.prompt + escalationNote(next && policy.models[next]) } });
}

function postToolUse(i) {
  const r = i.tool_response ?? {};
  if (r.agentId) log({ ev: 'start', call: i.tool_use_id, agentId: r.agentId, resolvedModel: r.resolvedModel });
}

function subagentStop(i) {
  // Usage in the hook payload covers only the last request, so add up the transcript instead.
  const seen = new Map();
  let first, last;
  let report = i.last_assistant_message ?? '';
  try {
    for (const line of fs.readFileSync(i.agent_transcript_path, 'utf8').split('\n')) {
      if (!line) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.timestamp) { first ??= e.timestamp; last = e.timestamp; }
      if (e.type !== 'assistant' || !e.message) continue;
      for (const b of e.message.content ?? []) if (b.type === 'tool_use' && b.name === 'SubagentHandback') report += '\n' + (b.input?.message ?? '');
      if (e.message.usage) seen.set(e.message.id, { model: e.message.model, u: e.message.usage });
    }
  } catch { /* no transcript */ }
  // A stop with no transcript to read is not a subagent run the stats can use: don't log it.
  if (first === undefined && !seen.size) return;
  const usage = [...seen.values()].map(({ model, u }) => {
    const w1h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    return { model, in: u.input_tokens ?? 0, out: u.output_tokens ?? 0, read: u.cache_read_input_tokens ?? 0, w1h, w5m: (u.cache_creation_input_tokens ?? 0) - w1h };
  });
  log({ ev: 'stop', session: i.session_id, agentId: i.agent_id, agent: i.agent_type, ms: first ? Date.parse(last) - Date.parse(first) : null,
    blocked: new RegExp(`^\\W*${BLOCKED}\\b`, 'm').test(report), usage });
}

function userPromptSubmit(i, policy) {
  const p = i.prompt ?? '';
  // Finished background agents arrive here as prompts too, starting with a tag.
  // Wrapped prompts (an open IDE file, a paste) are still the user's; the classifier reads past the wrapper.
  if (policy.mode !== 'on' || /^\s*(?:\/|<(?!ide_opened_file>|ide_selection>|pasted_content ))/.test(p)) return;
  const c = classify(p);
  const base = { ev: 'hint', session: i.session_id };
  if (policy.hintOnComplexPrompt && c.tier === 'complex' && c.confidence >= 0.8) {
    const top = policy.models.complex;
    log({ ...base, kind: 'escalate' });
    return emit({ hookEventName: 'UserPromptSubmit', additionalContext:
      `Model router: this looks complex (${c.reasons.join('; ')}). If you are running on a smaller model than ${top}, dispatch the hard part (diagnosis or design) to an Agent with model: "${top}" and a self-contained brief, then carry out its conclusion yourself. If you are already on ${top} or higher, ignore this.` });
  }
  // Search and explain work read a lot and answer in a few lines. In a subagent it reads in a fresh,
  // small context on the cheapest model, so the main session neither pays for the reading nor
  // switches model (which would rebuild its prompt cache).
  const low = policy.models.simple;
  if (policy.hintOffloadSimple && c.tier === 'simple' && c.category === 'read' && c.confidence >= 0.8 && !String(i.model ?? '').includes(low)) {
    log({ ...base, kind: 'offload' });
    emit({ hookEventName: 'UserPromptSubmit', additionalContext:
      `Model router: this looks like read-only search or explanation work. If answering means reading several files or searching across the codebase, send it to an Agent with model: "${low}" and a self-contained brief that asks for a short answer, then pass its answer on. If it is a single small lookup you can answer directly, do that instead.` });
  }
}

try {
  let raw = ''; for await (const chunk of process.stdin) raw += chunk;
  const i = JSON.parse(raw);
  const policy = loadPolicy();
  if (policy.mode === 'on' || policy.mode === 'shadow') {
    if (i.hook_event_name === 'PreToolUse' && i.tool_name === 'Agent') await preToolUse(i, policy);
    else if (i.hook_event_name === 'PostToolUse' && i.tool_name === 'Agent') postToolUse(i);
    else if (i.hook_event_name === 'SubagentStop') subagentStop(i);
    else if (i.hook_event_name === 'UserPromptSubmit') userPromptSubmit(i, policy);
  }
} catch (e) { process.stderr.write(`model-router: ${e.message}\n`); }
