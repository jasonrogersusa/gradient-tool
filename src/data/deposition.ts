/** Exponential source-over transfer: small amounts build gradually toward 1. */
export const depositAlpha = (amount: number): number => 1 - Math.exp(-Math.max(0, amount) * 2.2);
