import type { RouteState, Tier } from '../types';
export declare function tierOf(model: string, models: Partial<Record<Tier, string>>): Tier | null;
export declare function initialState(baseModel: string, baseTier: Tier): RouteState;
export declare function decide(
  state: RouteState | null,
  c: { tier: Tier; confidence: number } | null,
  facts: { baseModel: string; contextTokens?: number; policy: Record<string, any>; struggled?: boolean; afterCompaction?: boolean },
): { state: RouteState | null; tier: Tier | null; model: string | null; routed: boolean; reason: string };
