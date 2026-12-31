// What model-router keeps in the session's $.state. Cleared with the session (and by
// /clear, which also empties the prompt cache the routing rules protect).

export type Tier = 'simple' | 'standard' | 'complex';

/** decide()'s state between turns: the selected model, the current tier and the run of smaller prompts. */
export type RouteState = { baseModel: string; baseTier: Tier; tier: Tier; streak: Tier[] };

/**
 * The last prompt's classification, waiting for its turn. `followUp` says where a short reply's
 * rating came from. `text` is there only when `mainSession.logPromptText` is on.
 */
export type Pending = {
  tier: Tier; category: string; risk: 'low' | 'high'; confidence: number; reasons: string[];
  followUp?: 'proposal' | 'last request'; text?: string;
};

/** A rating with no text: what Claude's last reply offered to do next, or the last clear request. */
export type Rating = { tier: Tier; confidence: number };

/** One turn's choice. `model` null: send the request unchanged, on the selected model. */
export type Choice = { mode: 'on' | 'shadow' | 'off'; model: string | null; tier: Tier | null };

export type MainState = {
  route: RouteState | null;
  pending: Pending | null;
  turn: { id: string; choice: Choice } | null;
  /** Set when a routed request fails: no more routing this session. */
  disabled: boolean;
  /** The next step Claude offered at the end of its last reply, rated. */
  proposal?: Rating | null;
  /** The last prompt with a clear action, rated. */
  lastClear?: Rating | null;
  /** How the last finished turn went: tool calls, failures, failed checks. Read by the next turn's choice. */
  lastTurn?: TurnStats | null;
  /** The conversation was compacted since the last choice. */
  compacted?: boolean;
};

export type TurnStats = { calls: number; errors: number; failedChecks: number; aborted?: boolean };

declare module 'claude-code' {
  interface PluginState {
    'model-router': { main: MainState };
  }
}
