import { describe, expect, it } from "vitest";
import { generateNoiseAsset } from "../src/core/dsp/generateAsset.ts";
import { generateNoiseChannels, NOISE_PRESETS, PEAK_CEILING_DBFS } from "../src/core/dsp/noiseGenerator.ts";
import { parseWavHeader } from "../src/core/dsp/wavEncoder.ts";
import {
  buildSwell,
  buildWaveEnvelope,
  TEXTURE_LOOP_SEC,
  TEXTURE_SAMPLE_RATE,
} from "../src/core/dsp/textures.ts";
import type { TextureId } from "../src/core/types.ts";

const SR = TEXTURE_SAMPLE_RATE;
const TEXTURES: readonly TextureId[] = ["waves", "rain"];

/** RMS (dB) of consecutive windows: the slow "shape" a listener could learn. */
function windowRmsDb(buf: Float32Array, windowFrames: number): number[] {
  const out: number[] = [];
  for (let s = 0; s + windowFrames <= buf.length; s += windowFrames) {
    let sum = 0;
    for (let i = s; i < s + windowFrames; i++) sum += buf[i]! * buf[i]!;
    out.push(10 * Math.log10(sum / windowFrames + 1e-20));
  }
  return out;
}

function stdDev(xs: readonly number[]): number {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length);
}

describe("Procedural textures (waves / rain)", () => {
  const durationSec = 30; // shorter than production 120 s to keep the suite fast
  const sleep = Object.fromEntries(
    TEXTURES.map((t) => [t, generateNoiseChannels({ color: t, spectralProfile: "sleep", channels: 2, durationSec })])
  ) as Record<TextureId, ReturnType<typeof generateNoiseChannels>>;

  it("defaults to >= 120 s loops at 32 kHz (Agus 2010 repetition guard)", () => {
    for (const t of TEXTURES) {
      expect(NOISE_PRESETS[t].defaultDurationSec).toBeGreaterThanOrEqual(120);
      expect(NOISE_PRESETS[t].sampleRate).toBe(32_000);
    }
    expect(TEXTURE_LOOP_SEC).toBeGreaterThanOrEqual(120);
  });

  it.each(TEXTURES)("%s: loudness-normalized, never clips, sleep filters applied", (t) => {
    const { stats } = sleep[t];
    expect(stats.sampleRate).toBe(SR);
    expect(stats.peakDbfs).toBeLessThanOrEqual(PEAK_CEILING_DBFS + 0.01);
    const target = NOISE_PRESETS[t].targetLufs + NOISE_PRESETS[t].sleepLoudnessTrimDb;
    // Either on target, or quieter only because the -1 dBFS peak ceiling limited the gain.
    expect(stats.kWeightedLufs).toBeLessThanOrEqual(target + 0.5);
    expect(stats.kWeightedLufs).toBeGreaterThan(target - 6);
    expect(stats.highPassHz).toBe(NOISE_PRESETS[t].sleepHighPassHz);
    expect(stats.lowPassHz).toBe(NOISE_PRESETS[t].sleepLowPassHz);
    expect(Math.abs(stats.dcOffset)).toBeLessThan(1e-4);
  });

  it.each(TEXTURES)("%s: loop wrap is seamless (seam step ~ ordinary sample step)", (t) => {
    const { stats } = sleep[t];
    expect(stats.seamDeltaMax).toBeLessThanOrEqual(stats.internalDeltaP99 * 2.5);
  });

  it("waves: slow swell with random, non-periodic wave lengths", () => {
    const env = buildWaveEnvelope(SR * 120, SR, NOISE_PRESETS.waves.seed);
    expect(Math.abs(env[0]! - env[env.length - 1]!)).toBeLessThan(1e-3); // periodic envelope

    // Wave lengths = distance between successive troughs (envelope back at its floor).
    const floor = Math.min(...env.filter((_, i) => i % 64 === 0));
    const troughs: number[] = [];
    for (let i = 1; i < env.length; i++) {
      if (env[i]! <= floor + 1e-6 && env[i - 1]! > floor + 1e-6) troughs.push(i);
    }
    const lengthsSec = troughs.slice(1).map((v, i) => (v - troughs[i]!) / SR);
    expect(lengthsSec.length).toBeGreaterThan(8);
    expect(Math.min(...lengthsSec)).toBeGreaterThan(5);
    expect(Math.max(...lengthsSec)).toBeLessThan(15);
    expect(stdDev(lengthsSec)).toBeGreaterThan(0.8); // not a metronome

    // Audible level actually breathes (several dB between 1 s windows).
    const levels = windowRmsDb(sleep.waves.channels[0]!, SR);
    expect(Math.max(...levels) - Math.min(...levels)).toBeGreaterThan(4);
  });

  it("rain: periodic intensity swell and impulsive drops over a steady bed", () => {
    const swell = buildSwell(SR * 120, NOISE_PRESETS.rain.seed);
    expect(Math.abs(swell[0]! - swell[swell.length - 1]!)).toBeLessThan(1e-3);
    expect(Math.min(...swell.filter((_, i) => i % 97 === 0))).toBeGreaterThan(0.5);

    const ch = sleep.rain.channels[0]!;
    let peak = 0;
    let sum = 0;
    for (const v of ch) {
      peak = Math.max(peak, Math.abs(v));
      sum += v * v;
    }
    const crestDb = 20 * Math.log10(peak / Math.sqrt(sum / ch.length));
    // Drops make it spikier than Gaussian-ish noise (~12-13 dB) but never startling (> ~20 dB).
    expect(crestDb).toBeGreaterThan(14);
    expect(crestDb).toBeLessThan(20);
  });

  it("stereo channels are decorrelated noise but share the same swell", () => {
    const [l, r] = sleep.waves.channels as [Float32Array, Float32Array];
    let lr = 0;
    let ll = 0;
    let rr = 0;
    for (let i = 0; i < l.length; i++) {
      lr += l[i]! * r[i]!;
      ll += l[i]! * l[i]!;
      rr += r[i]! * r[i]!;
    }
    expect(Math.abs(lr / Math.sqrt(ll * rr))).toBeLessThan(0.2);
    const envL = windowRmsDb(l, SR / 2);
    const envR = windowRmsDb(r, SR / 2);
    const diffs = envL.map((v, i) => Math.abs(v - envR[i]!));
    expect(diffs.reduce((a, b) => a + b, 0) / diffs.length).toBeLessThan(2.5);
  });

  it("is deterministic for the same seed", () => {
    const a = generateNoiseChannels({ color: "rain", channels: 1, durationSec: 3 }).channels[0]!;
    const b = generateNoiseChannels({ color: "rain", channels: 1, durationSec: 3 }).channels[0]!;
    expect(a).toEqual(b);
  });

  it("full production asset: 120 s @ 32 kHz WAV, generated within a mobile-friendly budget", () => {
    const t0 = performance.now();
    const asset = generateNoiseAsset({ color: "waves", channels: 2 });
    const ms = performance.now() - t0;
    const header = parseWavHeader(asset.loopWav);
    expect(header.sampleRate).toBe(SR);
    expect(header.channels).toBe(2);
    expect(asset.loopDurationSec).toBe(120);
    expect(asset.loopPcm.length).toBe(SR * 120 * 2);
    expect(ms).toBeLessThan(4_000); // desktop Node; reported in telemetry as generationMs
    console.log(`[textures] waves 120s stereo generated in ${ms.toFixed(0)} ms, WAV ${(asset.loopWav.byteLength / 1e6).toFixed(1)} MB`);
  });
});
