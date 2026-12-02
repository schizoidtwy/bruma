/**
 * Deterministic, fast seeded PRNG (Mulberry32) returning uniform floats in [-1, 1).
 * Pure TypeScript, zero allocations per sample.
 */
export function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const u = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    return u * 2 - 1;
  };
}

/**
 * Derives an uncorrelated deterministic seed for each audio channel.
 */
export function deriveChannelSeed(baseSeed: number, channelIndex: number): number {
  const mixed = Math.imul((baseSeed >>> 0) ^ ((channelIndex + 1) * 0x9e3779b1), 0x85ebca6b);
  return (mixed ^ (mixed >>> 13)) >>> 0;
}
