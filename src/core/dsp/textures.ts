import type { NoiseColor, TextureId } from "../types.ts";
import { createButterworth2ndOrder, filterCircular, rms } from "./filters.ts";
import { createPrng } from "./prng.ts";

/**
 * Procedural "natural" textures synthesized purely from filtered noise (zero audio files).
 *
 * Loop-repetition safety (Agus, Thorpe & Pressnitzer 2010): listeners learn repeated noise
 * segments quickly, so textures use >= 120 s loops whose every slow feature (wave lengths,
 * peak heights, drop positions/sizes, intensity swells) is randomized inside the loop.
 *
 * Seamlessness by construction (no fold needed after mixing):
 * - beds come from equal-power folded noise (already seamless);
 * - slow modulations are periodic over exactly N frames (integer-cycle sines or
 *   envelopes that start and end at the same floor value);
 * - transient events (raindrops) wrap around modulo N;
 * - extra filtering is circular (`filterCircular`).
 */

export { TEXTURE_LOOP_SEC, TEXTURE_SAMPLE_RATE } from "./presets.ts";

export interface TextureRenderContext {
  readonly frames: number;
  readonly sampleRate: number;
  /** Seed shared by all channels (keeps slow modulation coherent between L/R). */
  readonly sharedSeed: number;
  /** Per-channel seed (decorrelated noise and events). */
  readonly channelSeed: number;
  readonly channelIndex: number;
  /** Seamless folded noise bed of a basic color (pure profile, length = frames). */
  readonly makeBed: (color: NoiseColor, seed: number) => Float32Array;
}

const WAVE_FLOOR = 0.22;
const WARM_SEC = 0.5;

/** Seamless ocean-like swell envelope: random 7-13 s waves, asymmetric raised-cosine rise/fall. */
export function buildWaveEnvelope(frames: number, sampleRate: number, seed: number): Float32Array {
  const rand = createPrng(seed);
  const u = () => (rand() + 1) * 0.5;
  const durations: number[] = [];
  let total = 0;
  while (total < frames) {
    const d = sampleRate * (7 + 6 * u());
    durations.push(d);
    total += d;
  }
  const scale = frames / total;
  const env = new Float32Array(frames);
  let start = 0;
  durations.forEach((raw, idx) => {
    const end = idx === durations.length - 1 ? frames : Math.round(start + raw * scale);
    const len = Math.max(1, end - start);
    const peak = 0.55 + 0.45 * u();
    const rise = 0.3 + 0.2 * u();
    for (let s = 0; s < len; s++) {
      const x = s / len;
      const y =
        x < rise
          ? 0.5 - 0.5 * Math.cos((Math.PI * x) / rise)
          : 0.5 + 0.5 * Math.cos((Math.PI * (x - rise)) / (1 - rise));
      env[start + s] = WAVE_FLOOR + (peak - WAVE_FLOOR) * y;
    }
    start = end;
  });
  return env;
}

/** Periodic slow intensity modulation (1 +/- ~0.3) from 3 random integer-cycle sines. */
export function buildSwell(frames: number, seed: number, depth = 0.3): Float32Array {
  const rand = createPrng(seed);
  const u = () => (rand() + 1) * 0.5;
  const parts = [0, 1, 2].map(() => ({
    cycles: 1 + Math.floor(u() * 6),
    amp: (depth / 3) * (0.5 + u()),
    phase: u() * Math.PI * 2,
  }));
  const out = new Float32Array(frames);
  const w = (2 * Math.PI) / frames;
  for (let i = 0; i < frames; i++) {
    let m = 1;
    for (const p of parts) m += p.amp * Math.sin(w * p.cycles * i + p.phase);
    out[i] = m;
  }
  return out;
}

function renderWaves(ctx: TextureRenderContext): Float32Array {
  const { frames, sampleRate } = ctx;
  const env = buildWaveEnvelope(frames, sampleRate, ctx.sharedSeed);
  const body = ctx.makeBed("brown", ctx.channelSeed);
  const foam = ctx.makeBed("pink", ctx.channelSeed ^ 0x5eed);
  filterCircular(foam, [createButterworth2ndOrder("highpass", 1_200, sampleRate)], sampleRate * WARM_SEC);

  const foamGain = (0.45 * rms(body)) / Math.max(1e-9, rms(foam));
  // ~150 ms inter-channel lag widens the stereo image without changing the swell.
  const lag = Math.round(ctx.channelIndex * 0.15 * sampleRate);
  for (let i = 0; i < frames; i++) {
    const e = env[(i - lag + frames) % frames]!;
    body[i] = body[i]! * (0.3 + 0.7 * e) + foam[i]! * foamGain * e * e * e;
  }
  return body;
}

/**
 * Rain tuning. Dense, soft drops keep the crest factor ~17 dB (close to real rain recordings)
 * instead of ~24 dB for sparse 45/s clicks, which read as startling ticks at bedtime.
 */
export const RAIN_TUNING = { dropsPerSec: 200, tauMinMs: 1.5, tauSpanMs: 4, dropToBed: 0.5 } as const;

function renderRain(ctx: TextureRenderContext): Float32Array {
  const { frames, sampleRate } = ctx;
  const swell = buildSwell(frames, ctx.sharedSeed);
  const bed = ctx.makeBed("pink", ctx.channelSeed);
  filterCircular(bed, [createButterworth2ndOrder("highpass", 300, sampleRate)], sampleRate * WARM_SEC);

  const drops = new Float32Array(frames);
  const rand = createPrng(ctx.channelSeed ^ 0xd209);
  const u = () => (rand() + 1) * 0.5;
  const count = Math.round((RAIN_TUNING.dropsPerSec * frames) / sampleRate);
  for (let d = 0; d < count; d++) {
    const pos = Math.floor(u() * frames);
    // Mostly small drops with a soft tail of larger ones; capped so drops never read as
    // startling clicks (sleep masking is about removing sudden peaks, not adding them).
    const amp = (0.25 + 0.75 * u() ** 3) * swell[pos]!;
    const tau = (RAIN_TUNING.tauMinMs + RAIN_TUNING.tauSpanMs * u()) * 0.001 * sampleRate;
    const len = Math.ceil(5 * tau);
    const k = 0.15 + 0.55 * u(); // per-drop brightness (1-pole low-pass)
    let y = 0;
    for (let s = 0; s < len; s++) {
      y += k * (rand() - y);
      const idx = (pos + s) % frames;
      drops[idx] = drops[idx]! + amp * y * Math.exp(-s / tau);
    }
  }

  const dropGain = (RAIN_TUNING.dropToBed * rms(bed)) / Math.max(1e-9, rms(drops));
  for (let i = 0; i < frames; i++) {
    bed[i] = bed[i]! * swell[i]! * 0.8 + drops[i]! * dropGain;
  }
  return bed;
}

/** Renders one seamless texture channel of exactly `ctx.frames` samples (pre-loudness). */
export function renderTextureChannel(kind: TextureId, ctx: TextureRenderContext): Float32Array {
  return kind === "waves" ? renderWaves(ctx) : renderRain(ctx);
}
