import type { Tier } from '../types';
export type Rating = { tier: Tier; confidence: number };
export declare function lastParagraph(text: string, max?: number): string;
export declare function readProposal(answer: string, opts?: { minConfidence?: number }): Rating | null;
export declare function rateFollowUp(
  text: string,
  c: { confidence: number } | null,
  opts?: { proposal?: Rating | null; lastClear?: { tier: Tier } | null; maxLength?: number; minConfidence?: number },
): (Rating & { source: 'proposal' | 'last request' }) | null;
export type TurnStats = { calls: number; errors: number; failedChecks: number; aborted?: boolean };
export declare function emptyTurn(): TurnStats;
export declare function recordCall(stats: TurnStats | null, call: { tool: string; command?: string; isError?: boolean }): TurnStats;
export declare function struggled(stats: TurnStats | null | undefined, policy: Record<string, any>): boolean;
