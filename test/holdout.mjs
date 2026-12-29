import { classify } from '../src/classify.mjs'; import { loadPolicy } from '../src/config.mjs'; import { clampTier, TIERS } from '../src/classify.mjs'; import { holdout } from './cases.mjs';
const p = loadPolicy(); let ok = 0, under = 0;
for (const [want, agentType, task] of holdout) {
  const c = classify(task, { agentType });
  let got = c.confidence < p.minConfidence ? clampTier(c.tier, { min: 'standard' }) : c.tier; got = clampTier(got, p.agentBounds[agentType]);
  if (got === want) ok++; else { if (TIERS.indexOf(got) < TIERS.indexOf(want)) under++; console.log(`want ${want}, got ${got}: ${task} [${c.reasons.join('; ')}]`); }
}
console.log(`${ok}/${holdout.length} correct, ${under} sent to a smaller model than wanted`);
