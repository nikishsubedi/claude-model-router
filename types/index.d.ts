// What model-router keeps in the session's $.state. Cleared with the session (and by
// /clear, which also empties the prompt cache the routing rules protect).

export type Tier = 'simple' | 'standard' | 'complex';

/** decide()'s state between turns: the selected model, the current tier and the run of smaller prompts. */
export type RouteState = { baseModel: string; baseTier: Tier; tier: Tier; streak: Tier[] };

/** The last prompt's classification, waiting for its turn. Never the prompt text. */
export type Pending = { tier: Tier; category: string; risk: 'low' | 'high'; confidence: number; reasons: string[] };

/** One turn's choice. `model` null: send the request unchanged, on the selected model. */
export type Choice = { mode: 'on' | 'shadow' | 'off'; model: string | null; tier: Tier | null };

export type MainState = {
  route: RouteState | null;
  pending: Pending | null;
  turn: { id: string; choice: Choice } | null;
  /** Set when a routed request fails: no more routing this session. */
  disabled: boolean;
};

declare module 'claude-code' {
  interface PluginState {
    'model-router': { main: MainState };
  }
}
