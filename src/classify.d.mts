import type { Tier } from '../types';
export declare const TIERS: readonly Tier[];
export type Classification = { tier: Tier; category: string; risk: 'low' | 'high'; confidence: number; reasons: string[] };
export declare function classify(text: string, options?: { agentType?: string }): Classification;
export declare function clampTier(tier: Tier, bounds?: { min?: Tier; max?: Tier }): Tier;
export declare function nextTier(tier: Tier): Tier | null;
