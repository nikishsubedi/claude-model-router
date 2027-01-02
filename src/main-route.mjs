// Which model the main session's next turn uses. Pure: state and facts in, choice out.
//
// Prompt caches belong to one model, so every switch re-reads the context at full price.
// The rules therefore move up at once, move down only after a run of smaller prompts,
// and never move below the selected model when the context is large.
import { TIERS } from './classify.mjs';

const rank = (tier) => TIERS.indexOf(tier);

/** The tier whose model name appears in `model` (e.g. "claude-opus-5-5[1m]" -> complex), or null. */
export function tierOf(model, models) {
  const m = String(model ?? '').toLowerCase();
  // Highest tier first, so a policy that maps two tiers to one model picks the upper one.
  for (const tier of [...TIERS].reverse()) {
    const name = String(models?.[tier] ?? '').toLowerCase();
    if (name && m.includes(name)) return tier;
  }
  return null;
}

/** State for a session whose selected model is `baseModel`, before any routing. */
export const initialState = (baseModel, baseTier) => ({ baseModel, baseTier, tier: baseTier, streak: [], unclear: 0 });

/**
 * @param {object|null} state     what the previous turn returned, or null
 * @param {{tier:string, confidence:number}|null} c  the turn's classified prompt, or null when none
 * @param {{baseModel:string, contextTokens?:number, policy:object, struggled?:boolean, afterCompaction?:boolean}} facts
 *   `struggled`: the previous turn hit repeated errors or failed checks.
 *   `afterCompaction`: the conversation was compacted since the last turn, so the prompt
 *   cache is being rebuilt anyway and a move down costs nothing extra.
 * @returns {{state:object|null, tier:string|null, model:string|null, routed:boolean, reason:string}}
 *   `model` is null when the request should go out unchanged, on the selected model.
 */
export function decide(state, c, { baseModel, contextTokens, policy, struggled = false, afterCompaction = false }) {
  const ms = policy.mainSession ?? {};
  const limits = ms.downLimits ?? {};
  const downAfter = ms.downAfter ?? 3;
  const unclearAfter = ms.unclearAfter ?? 2;
  const headroom = ms.downHeadroom ?? 0;
  const ctx = Number.isFinite(contextTokens) ? contextTokens : null;

  const baseTier = tierOf(baseModel, policy.models);
  if (!baseTier) return { state: null, tier: null, model: null, routed: false, reason: 'unknown base model' };

  // Going below the selected model needs room to spare under the target's limit, so it isn't left
  // again a turn later. Nothing forces a move off the selected model, so going back to it is always fine.
  const tooBigToMoveDown = (tier) => rank(tier) < rank(baseTier) && (ctx === null || ctx > (limits[tier] ?? 0) - headroom);

  // A new selection (/model, a fallback) starts over from it.
  let s = state && state.baseModel === baseModel && state.baseTier === baseTier ? state : initialState(baseModel, baseTier);
  let tier = s.tier;
  let streak = s.streak ?? [];
  let unclear = s.unclear ?? 0;
  const reasons = [];
  if (s !== state) reasons.push(state ? 'selected model changed' : 'first turn');

  // Haiku costs more past its long-context threshold, so it is left at the start of a turn.
  if (tier === 'simple' && baseTier !== 'simple' && ctx !== null && ctx > (limits.simple ?? Infinity)) {
    tier = baseTier; streak = []; reasons.push('context too large for haiku');
  }

  // A turn that kept failing asks for a stronger model next: at least one tier above the
  // current one, whatever the prompt says. The rules below then move up as for any prompt.
  if (struggled && rank(tier) < TIERS.length - 1) {
    const up = TIERS[rank(tier) + 1];
    c = { tier: c && rank(c.tier) > rank(up) ? c.tier : up, confidence: Math.max(c?.confidence ?? 0, 0.7) };
    reasons.push('previous turn struggled');
  }

  if (!c) reasons.push('no prompt to classify');
  else if (c.confidence < (policy.minConfidence ?? 0.6)) {
    // Unclear: never move below the selected model, and neither add to nor reset the streak.
    if (rank(tier) < rank(baseTier)) { tier = baseTier; reasons.push('low confidence: back to selected model'); }
    else if (rank(tier) > rank(baseTier) && unclearAfter > 0 && ++unclear >= unclearAfter) {
      // Raised above the selected model and nothing clear has asked for it since: go back.
      tier = baseTier; streak = []; unclear = 0; reasons.push(`back to selected model after ${unclearAfter} unclear prompts`);
    } else reasons.push('low confidence: hold');
  } else if (((unclear = 0), rank(c.tier) > rank(tier))) {
    tier = c.tier; streak = []; reasons.push('up');
  } else if (rank(c.tier) === rank(tier)) {
    streak = []; reasons.push('same tier');
  } else {
    streak = [...streak, c.tier].slice(-downAfter);
    // Right after a compaction the cache is rebuilt anyway: one smaller prompt is enough.
    const need = afterCompaction ? 1 : downAfter;
    if (streak.length < need) reasons.push(`hold: ${streak.length} of ${downAfter} smaller prompts`);
    else {
      let target = streak.reduce((a, b) => (rank(b) > rank(a) ? b : a));
      if (rank(tier) > rank(baseTier) && tooBigToMoveDown(target)) target = baseTier;
      if (tooBigToMoveDown(target)) reasons.push('hold: context too large to move down');
      else {
        reasons.push(streak.length < downAfter ? 'down after compaction' : `down after ${downAfter}`);
        tier = target; streak = [];
      }
    }
  }

  s = { ...s, tier, streak, unclear };
  // Compare tiers, never strings: on the selected tier the request goes out untouched,
  // so a pinned version or a [1m] variant is kept.
  const same = tier === baseTier || policy.models[tier] === policy.models[baseTier];
  return { state: s, tier, model: same ? null : policy.models[tier], routed: !same, reason: reasons.join('; ') };
}
