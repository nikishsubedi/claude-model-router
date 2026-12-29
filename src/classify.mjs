// Pure classification: text in, decision out. No I/O, so other tools can import it.

// Topics that are hard to change but easy to ask about ("what does the locking helper do?").
const TOPIC_ONLY = new Set(['concurrency', 'architecture', 'security review']);
const ASKS_FOR_JUDGEMENT = /\b(why|should|design (?:a|an|the)|decide|evaluate|review|audit|plan|investigate|diagnose|debug|look for)\b/i;

export const TIERS = ['simple', 'standard', 'complex'];

const READ_VERBS = /\b(find|locate|list|search|grep|look up|show|read|summari[sz]e|explain|describe|trace|check (?:where|which|if|whether)|identify|where (?:is|are|do|does)|what (?:is|are|does|do)|which files?|how (?:does|do|is|are|many))\b/i;
const WRITE_VERBS = /\b(implement|add|create|build|write|fix|change|update|modify|edit|refactor|remove|delete|drop|rename|replace|migrate|rewrite|convert|move|split|extract|integrate|upgrade|optimi[sz]e|apply|run|deploy|bump|format|backfill|correct)\b/i;
const READ_ONLY = /\b(read[- ]only|do(?:n't| not) (?:edit|change|modify|write)|no (?:edits|changes)|without (?:editing|changing|modifying)|report back only)\b/i;

// "Summarize the deploy script": opens with a read verb, and the write verb is not an instruction.
const OPENS_READ = new RegExp(`^\\s*(?:please )?${READ_VERBS.source}`, 'im');
const TOLD_TO_WRITE = new RegExp(`(?:^|[.;:,]|\\b(?:and|then|to|please))\\s*${WRITE_VERBS.source}`, 'im');

const MECHANICAL = /\b(typo|spelling|rename|format(?:ting)?|lint|prettier|comment|jsdoc|readme|changelog|docs?|documentation|bump (?:the )?version|unused imports?|log message|copy change)\b/i;

const DEEP = [
  ['concurrency', /\b(race conditions?|deadlocks?|concurren(?:t(?! index)|cy)|locking|isolation level|double[- ](?:charge|post|submit)\w*)\b/i],
  ['unknown cause', /\b(root cause|intermittent(?:ly)?|investigate why|why [^.?\n]{0,60}sometimes|flaky|sporadic(?:ally)?|cannot reproduce|can't reproduce|not sure why|(?:no idea|nobody knows|don't know|unclear|figure out|find out) why|drifts?|inconsisten(?:t|cies|cy)|(?:does|do)(?:n't| not) (?:match|tally|reconcile)|why do(?:es)? [^.?\n]{0,60} not (?:match|tally|reconcile)|memory leak)\b/i],
  ['architecture', /\b(architect(?:ure|ural)?|system design|design (?:a|an|the|how)|trade-?offs?|rfc|decide between|evaluate (?:options|approaches))\b/i],
  ['security review', /\b(security (?:audit|review|holes?)|threat model|vulnerabilit(?:y|ies)|tenant isolation|cross-tenant|data leaks?)\b/i],
];

const RISK = /\b(migrat(?:e|ion|ions|ing)|schema|production|prod|payments?|billing|invoices?|ledger|auth(?:entication|orization)?|permissions?|credentials?|secrets?|encrypt\w*|drop (?:table|column)|delete|truncate|backfill|rollback|deploy|tenants?)\b/i;
const WIDE = /\b(across (?:the|all|every|multiple|several)|all (?:services|modules|endpoints|repositories|controllers|clients)|every (?:service|module|endpoint|controller|client)|multiple (?:services|modules|files)|multi[- ]module|entire (?:codebase|repo|project|system)|codebase[- ]wide|end[- ]to[- ]end|(?:several|\d+) (?:services|modules))\b/i;

const FILE = /[\w./-]+\.(?:ts|tsx|js|mjs|jsx|py|go|rs|java|kt|rb|php|sql|ya?ml|json|md|css|html|sh|vue|cs)\b/g;

/** @returns {{tier:string, category:string, risk:'low'|'high', confidence:number, reasons:string[]}} */
export function classify(text, { agentType } = {}) {
  // Quoted code and logs carry words that say nothing about the task itself.
  const t = String(text || '').replace(/```[\s\S]*?```/g, ' ').slice(0, 6000);
  const reasons = [];

  const readOnly = READ_ONLY.test(t) || agentType === 'Explore' || agentType === 'Plan'
    || (READ_VERBS.test(t) && !WRITE_VERBS.test(t))
    || (OPENS_READ.test(t) && !TOLD_TO_WRITE.test(t));
  const writes = !readOnly && WRITE_VERBS.test(t);
  let deep = DEEP.filter(([, re]) => re.test(t)).map(([name]) => name);
  // A plain lookup about a hard topic is still a lookup.
  if (readOnly && !ASKS_FOR_JUDGEMENT.test(t) && deep.every((d) => TOPIC_ONLY.has(d))) deep = [];
  const files = new Set(t.match(FILE) || []).size;
  const wide = WIDE.test(t) || files >= 5;
  const risky = RISK.test(t);
  const mechanical = MECHANICAL.test(t);
  const long = t.length > 2500;

  let score = 0;
  const add = (n, why) => { score += n; reasons.push(why); };
  if (deep.length) add(deep.length > 1 ? 5 : 4, `needs deep reasoning (${deep.join(', ')})`);
  if (writes && !mechanical) add(2, 'changes code');
  if (writes && mechanical) reasons.push('mechanical edit');
  if (readOnly) reasons.push('read-only');
  if (writes && risky) add(1, 'touches a high-risk area');
  if (writes && wide) add(mechanical ? 1 : 2, 'spans many modules');
  if (long) add(1, 'long brief');

  let tier = score >= 4 ? 'complex' : score >= 2 ? 'standard' : 'simple';
  // A wrong write in a risky area costs more than the tokens saved.
  if (writes && risky && tier === 'simple') { tier = 'standard'; reasons.push('risk floor'); }
  // Searching for a deep topic is still searching, so one signal is a step up and not two.
  if (agentType === 'Explore' && tier === 'complex') { tier = 'standard'; reasons.push('search only'); }

  let confidence;
  if (deep.length && score >= 4) confidence = 0.85; // "design" and "review" are neither read nor write verbs
  else if (!readOnly && !writes) { confidence = 0.3; reasons.push('no clear action'); }
  else if (score === 0) confidence = 0.9;
  else if (score === 2 || score >= 5) confidence = 0.8;
  else confidence = 0.65; // one point from a boundary

  const category = deep.length ? deep[0] : readOnly ? 'read' : mechanical && writes ? 'mechanical' : writes ? 'implementation' : 'unclear';
  return { tier, category, risk: writes && risky ? 'high' : 'low', confidence, reasons };
}

export function clampTier(tier, { min, max } = {}) {
  let i = TIERS.indexOf(tier);
  if (min) i = Math.max(i, TIERS.indexOf(min));
  if (max) i = Math.min(i, TIERS.indexOf(max));
  return TIERS[i];
}

export function nextTier(tier) {
  return TIERS[TIERS.indexOf(tier) + 1] ?? null;
}
