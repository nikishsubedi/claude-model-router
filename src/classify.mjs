// Pure classification: text in, decision out. No I/O, so other tools can import it.

// Topics that are hard to change but easy to ask about ("what does the locking helper do?").
const TOPIC_ONLY = new Set(['concurrency', 'architecture', 'security review']);
const ASKS_FOR_JUDGEMENT = /\b(why|should|design (?:a|an|the)|decide|evaluate|review|audit|plan|investigate|diagnose|debug|look for)\b/i;

export const TIERS = ['simple', 'standard', 'complex'];

const READ_VERBS = /\b(find|locate|list|search|grep|look up|show|read|summari[sz]e|explain|describe|trace|check (?:where|which|if|whether)|identify|where (?:is|are|do|does)|what (?:is|are|does|do)|which files?|how (?:does|do|is|are|many))\b/i;
const WRITE_VERBS = /\b(implement|add|create|build|write|fix|change|update|modify|edit|refactor|remove|delete|drop|rename|replace|migrate|rewrite|convert|move|split|extract|integrate|upgrade|optimi[sz]e|apply|run|deploy|bump|format|backfill|correct|commit|push|merge|rebase|cherry-pick|sync|install|undo|squash)\b/i;
// The whole task is read-only: "read-only task", "do not edit any files". Not "add a read-only flag".
const READ_ONLY = new RegExp([
  String.raw`(?:^|[.;:,(\n]\s*|\bthis is (?:a )?|\b(?:strictly|stay|remain) )read[- ]only\b(?! (?:replica|flag|field|role|user|access|view|property|attribute|mode)s?\b)`,
  String.raw`\bread[- ]only (?:task|investigation|research|audit|review|analysis|exploration|search|pass)\b`,
  String.raw`\breport back only\b`,
  String.raw`\b(?:(?:do not|don['\u2019]t|never) (?:edit|change|modify|write)|without (?:editing|changing|modifying)|no (?:edits|changes))(?: (?:to )?(?:anything|(?:any |the |any of the )?(?:files?|code)))?\s*(?=[.;,:!)\n]|$|(?:yet|or|and|just|only)\b)`,
].join('|'), 'i');
// "Do not change the public API" and "follow the existing architecture" limit a task; they don't describe one.
// Taken out before looking for verbs and deep topics.
const LIMIT = new RegExp([
  String.raw`\b(?:(?:do not|don['\u2019]t|never) (?:edit|change|modify|write|touch|alter|break|remove|delete|rename|add|update|refactor|create)|(?:without|avoid) (?:editing|changing|modifying|touching|altering|breaking|removing|deleting|renaming|adding|updating)|no (?:edits|changes))\b[^.,;\n]*`,
  String.raw`\b(?:follow(?:ing)?|keep(?:ing)? to|stick(?:ing)? to|respect(?:ing)?|preserv(?:e|ing)|reus(?:e|ing)|match(?:ing)?|(?:stay(?:ing)? )?(?:consistent|in line) with) (?:the |our )?(?:existing|current|established) [^.,;\n]*`,
].join('|'), 'gi');
// Visual work: an "inconsistent" here is a mismatch to fix, not a cause to find.
const VISUAL = /\b(designs?|typography|spacing|layouts?|styl(?:e|es|ing)|colou?rs?|alignment|fonts?|font sizes?|padding|margins?|visual(?:ly)?|pixels?|css|figma|mock-?ups?)\b/i;
const INCONSISTENT = /\binconsisten(?:t|cies|cy)\b/i;

// "Summarize the deploy script": opens with a read verb, and the write verb is not an instruction.
const OPENS_READ = new RegExp(`^\\s*(?:(?:please|can you|could you|would you) )*${READ_VERBS.source}`, 'im');
const TOLD_TO_WRITE = new RegExp(`(?:^|[.;:,]|\\b(?:and|then|to|please))\\s*${WRITE_VERBS.source}`, 'im');
// Verbs that ask for a change only when they give the order: "make the list load faster", not "find where we handle errors".
const ORDER = String.raw`(?:^|[.;:,\n]|\b(?:and|then|please|can you|could you))\s*`;
const ORDERS_CHANGE = new RegExp(`${ORDER}(?:${[
  String.raw`make (?!(?:sure|sense|note)\b|(?:me )?(?:a |an )?(?:\w+ )?list of\b)`,
  String.raw`(?:produce|generate) (?!(?:a |an |the |your )?(?:\w+ )?(?:summary|report|list|table|overview)\b)`,
  String.raw`(?:handle|wire|hook up|set up|configure|enable|disable|support|improve|clean up|speed up|port|revert|hide|resolve|reject)\b`,
  String.raw`show an? (?:\w+ ){0,3}(?:dialog|modal|button|error|message|warning|toast|banner|spinner|tooltip|badge)\b`,
].join('|')})`, 'im');
const ORDERS_WRITE = new RegExp(`${ORDER}${WRITE_VERBS.source}`, 'im');
const WRITES_REPORT = /\b(?:write|create|build)(?: up)? (?:a |an |the |your )?(?:\w+ ){0,2}(?:summary|report|list|table|overview|findings)\b/gi;

const MECHANICAL = /\b(typo|spelling|rename|format(?:ting)?|lint|prettier|comment|jsdoc|readme|changelog|docs?(?!\/)|documentation|bump (?:the )?version|unused imports?|log message|copy change)\b/i;
// Source control on its own is mechanical work. Next to another change ("fix it and push") it is not the task.
const GIT = /\b(?:commit(?:s|ted)?|push(?:ed)?|merge(?:d)?|rebase|cherry-pick|sync|squash|pull|tag|(?:open|raise|create) (?:an? )?(?:mrs?|prs?|merge requests?|pull requests?)|force[- ]push)\b/gi;

const SYMPTOM = "wrong|incorrect|off by|missing|fail(?:s|ed|ing)?|crash(?:es|ed|ing)?|hang(?:s|ing)?|slow|broken|breaks|empty|duplicated?|twice|stop(?:s|ped)|stuck|tim(?:es|ed|ing) out";
const DEEP = [
  ['concurrency', /\b(race conditions?|deadlocks?|concurren(?:t(?! index)|cy)|locking|isolation level|double[- ](?:charge|post|submit)\w*)\b/i],
  ['unknown cause', /\b(root cause|rca|intermittent(?:ly)?|investigate why|why [^.?\n]{0,60}sometimes|flaky|sporadic(?:ally)?|cannot reproduce|can't reproduce|not sure why|(?:no idea|nobody knows|don't know|unclear|figure out|find out) why|drifts?|(?:does|do)(?:n't| not) (?:match|tally|reconcile)|why do(?:es)? [^.?\n]{0,60} not (?:match|tally|reconcile)|memory leak)\b/i],
  ['unknown cause', new RegExp([
    String.raw`\b(?:find|identify|locate|track down|trace|determine|diagnose|pinpoint) (?:the |a |any |what )?(?:\w+ ){0,2}(?:bugs?(?! (?:reports?|tracker|template|ids?)\b)|causes?|culprit|regression)\b`,
    String.raw`\bwhy\b[^.?\n]{0,80}\b(?:${SYMPTOM})\b`,
    String.raw`\b(?:work|figure|find) out what(?:'s| is| went) (?:going on|going wrong|wrong|happening)\b`,
    String.raw`\bwhat(?:'s| is) causing\b`,
    String.raw`(?:^|[.;:,\n]|\b(?:and|then|please|to|me|you))\s*debug\b(?! (?:logs?|logging|mode|flag|output|level|build|info|statements?|prints?|endpoint|page|panel|menu|symbols|options?|messages?|lines?)\b)`,
  ].join('|'), 'im')],
  ['data isolation', /\bone (tenant|user|customer|client|distributor)\b[^.\n]{0,40}\b(?:another|other) \1/i],
  ['architecture', /\b(architect(?:ure|ural)?|system design|design (?:a|an|the|how)|trade-?offs?|rfc|decide between|evaluate (?:options|approaches))\b/i],
  ['security review', /\b(security (?:audit|review|holes?)|threat model|vulnerabilit(?:y|ies)|tenant isolation|cross-tenant|data leaks?)\b/i],
];

const RISK = /\b(migrat(?:e|ion|ions|ing)|schema|production|prod|payments?|billing|invoices?|ledger|auth(?:entication|orization)?|permissions?|credentials?|secrets?|encrypt\w*|drop (?:table|column)|delete|truncate|backfill|rollback|deploy|tenants?|force[- ]push|reset --hard)\b/i;
const WIDE = /\b(across (?:the|all|every|multiple|several)|all (?:services|modules|endpoints|repositories|controllers|clients)|every (?:service|module|endpoint|controller|client)|multiple (?:services|modules|files)|multi[- ]module|entire (?:codebase|repo|project|system)|codebase[- ]wide|end[- ]to[- ]end|(?:several|\d+) (?:services|modules))\b/i;

const FILE = /[\w./-]+\.(?:ts|tsx|js|mjs|jsx|py|go|rs|java|kt|rb|php|sql|ya?ml|json|md|css|html|sh|vue|cs)\b/g;

// What the client wraps around a typed prompt: attached images and the file open in the IDE.
// They say what the prompt is about, not what to do with it.
const WRAPPERS = [/<(ide_opened_file|ide_selection|system-reminder)>[\s\S]*?<\/\1>/g, /\[Image(?:[: #][^\]]*)?\]/g];
const PASTED = /<pasted_content id="([\w-]+)">([\s\S]*?)<\/pasted_content id="\1">/g;

/**
 * The words the user typed themselves: wrappers taken out, and pasted blocks too when the user
 * wrote something around them. A prompt that is only a paste is the paste.
 */
export function ownWords(text) {
  const t = WRAPPERS.reduce((a, re) => a.replace(re, ' '), String(text || ''));
  const own = t.replace(PASTED, ' ').replace(/\s+/g, ' ').trim();
  return own || t.replace(PASTED, '$2').replace(/\s+/g, ' ').trim();
}

/** @returns {{tier:string, category:string, risk:'low'|'high', confidence:number, reasons:string[]}} */
export function classify(text, { agentType } = {}) {
  // Quoted code and logs carry words that say nothing about the task itself.
  const t = ownWords(text).replace(/```[\s\S]*?```/g, ' ').slice(0, 6000);
  const reasons = [];

  const asked = t.replace(LIMIT, ' ');
  const orders = ORDERS_CHANGE.test(asked);
  const toldToWrite = orders || TOLD_TO_WRITE.test(asked);
  const noEdits = READ_ONLY.test(t) && !orders && !ORDERS_WRITE.test(asked.replace(WRITES_REPORT, ' '));
  const lookup = OPENS_READ.test(asked) && !toldToWrite;
  const searchAgent = agentType === 'Explore' || agentType === 'Plan';
  const hasWrite = orders || WRITE_VERBS.test(asked);

  const readOnly = searchAgent || noEdits || lookup || (READ_VERBS.test(asked) && !hasWrite);
  const writes = !readOnly && hasWrite;
  let deep = [...new Set(DEEP.filter(([, re]) => re.test(asked)).map(([name]) => name))];
  if (INCONSISTENT.test(asked) && !VISUAL.test(asked) && !deep.includes('unknown cause')) deep.push('unknown cause');
  // A plain lookup about a hard topic is still a lookup.
  if (readOnly && !ASKS_FOR_JUDGEMENT.test(asked) && deep.every((d) => TOPIC_ONLY.has(d))) deep = [];
  const files = new Set(t.match(FILE) || []).size;
  const wide = WIDE.test(asked) || files >= 5;
  const risky = RISK.test(t);
  const gitOnly = GIT.test(asked) && !WRITE_VERBS.test(asked.replace(GIT, ' '));
  GIT.lastIndex = 0;
  const mechanical = MECHANICAL.test(asked) || gitOnly;
  // Matching a design across many screens repeats one kind of fix, as a mechanical edit does.
  const visual = VISUAL.test(asked);
  const long = t.length > 2500;

  let score = 0;
  const add = (n, why) => { score += n; reasons.push(why); };
  if (deep.length) add(deep.length > 1 ? 5 : 4, `needs deep reasoning (${deep.join(', ')})`);
  if (writes && !mechanical) add(2, 'changes code');
  if (writes && mechanical) reasons.push('mechanical edit');
  if (readOnly) reasons.push('read-only');
  if (writes && risky) add(1, 'touches a high-risk area');
  if (writes && wide) add(mechanical || visual ? 1 : 2, 'spans many modules');
  if (long) add(1, 'long brief');

  let tier = score >= 4 ? 'complex' : score >= 2 ? 'standard' : 'simple';
  // A wrong write in a risky area costs more than the tokens saved.
  // Unless the task is plainly a lookup, don't rely on having recognised its verb.
  if (risky && tier === 'simple' && !searchAgent && !noEdits && !lookup) { tier = 'standard'; reasons.push('risk floor'); }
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
