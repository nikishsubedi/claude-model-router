// Context for the main session's routing: what a short reply refers to, and how the
// previous turn went. Pure: text and counts in, ratings out. No text is kept.
import { classify, ownWords } from './classify.mjs';

// A reply that turns something down or pauses. It says nothing about the next piece of work.
const NEGATIVE = /^\W*(?:no\b|nope\b|nah\b|wait\b|stop\b|hold on\b|hm+\b|don'?t\b|do not\b|not yet\b|cancel\b|never ?mind\b|undo\b|revert\b)/i;

// Claude's last paragraph offering the next step.
const PROPOSAL = /\b(?:want me to|should i|shall i|do you want(?: me)? to|would you like(?: me)? to|ready (?:for me )?to|ok(?:ay)? to)\b|^\W*next step\b/im;

/** The final paragraph of a reply, at most `max` characters from its end. */
export function lastParagraph(text, max = 600) {
  const parts = String(text ?? '').trim().split(/\n\s*\n/);
  return (parts[parts.length - 1] ?? '').trim().slice(-max);
}

/**
 * The rating of the next step Claude offered at the end of its reply, or null when the
 * reply offered none or the offer itself is unclear.
 * @returns {{tier:string, confidence:number}|null}
 */
export function readProposal(answer, { minConfidence = 0.6 } = {}) {
  const p = lastParagraph(answer);
  if (!p || !PROPOSAL.test(p)) return null;
  const c = classify(p);
  return c.confidence < minConfidence ? null : { tier: c.tier, confidence: c.confidence };
}

/**
 * A rating for a short reply with no clear action ("yes", "continue", "do it") from what it
 * answers: the step Claude offered, else the session's last clear request. Null leaves the
 * prompt as classified (low confidence, so the turn holds).
 * @param {string} text  the prompt
 * @param {{confidence:number}} c  its own classification
 * @returns {{tier:string, confidence:number, source:'proposal'|'last request'}|null}
 */
export function rateFollowUp(text, c, { proposal, lastClear, maxLength = 200, minConfidence = 0.6 } = {}) {
  if (!c || c.confidence >= minConfidence) return null;
  // A screenshot sent with no words continues the work in hand, as a "yes" does.
  const t = ownWords(text) || (/\[Image\b/.test(String(text ?? '')) ? 'image' : '');
  if (!t || t.length > maxLength || NEGATIVE.test(t)) return null;
  if (proposal) return { tier: proposal.tier, confidence: 0.7, source: 'proposal' };
  if (lastClear) return { tier: lastClear.tier, confidence: 0.65, source: 'last request' };
  return null;
}

// A Bash command that checks the work: tests, type checks, builds, linters.
const CHECK = /\b(?:test|tests|jest|vitest|pytest|mocha|playwright|cypress|tsc|typecheck|type-check|build|lint|eslint|cargo (?:test|build|check)|go (?:test|build|vet)|mvn|gradle|make)\b/i;

export const emptyTurn = () => ({ calls: 0, errors: 0, failedChecks: 0 });

/** The turn's counts after one more tool call. */
export function recordCall(stats, { tool, command, isError }) {
  const s = { ...(stats ?? emptyTurn()) };
  s.calls++;
  if (isError) {
    s.errors++;
    if (tool === 'Bash' && CHECK.test(String(command ?? ''))) s.failedChecks++;
  }
  return s;
}

/** Whether the finished turn was a struggle: enough failed calls or failed checks. Interrupted turns never count. */
export function struggled(stats, policy) {
  if (!stats || stats.aborted) return false;
  const t = policy?.mainSession?.struggle ?? {};
  return stats.errors >= (t.errors ?? 3) || stats.failedChecks >= (t.failedChecks ?? 2);
}
