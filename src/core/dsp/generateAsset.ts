import type {
  ChannelMode,
  GenerateAssetOptions,
  GeneratedNoiseAsset,
  SpectralProfile,
} from "../types.ts";
import {
  floatToInt16Interleaved,
  generateFadeOutChannels,
  generateNoiseChannels,
} from "./noiseGenerator.ts";
import { encodePcm16ToWav } from "./wavEncoder.ts";

export { DEFAULT_FADE_OUT_SEC } from "./presets.ts";
import { DEFAULT_FADE_OUT_SEC } from "./presets.ts";

/**
 * Generates a complete portable noise asset (loop WAV, fade-out WAV, raw Int16 PCM, and DSP telemetry).
 * Runs identically in Node tests, Web Workers, or main thread.
 */
export function generateNoiseAsset(options: GenerateAssetOptions): GeneratedNoiseAsset {
  const spectralProfile: SpectralProfile = options.spectralProfile ?? "sleep";
  const channels: ChannelMode = options.channels ?? 2;
  const fadeDurationSec = options.fadeDurationSec ?? DEFAULT_FADE_OUT_SEC;
  const fadeChannelsCount = options.fadeMono ? 1 : channels;

  // Rate and length are resolved by the generator (custom tilt / layer mixes pick their own).
  const { channels: loopChannels, stats } = generateNoiseChannels({
    color: options.color,
    spectralProfile,
    sampleRate: options.sampleRate,
    channels,
    durationSec: options.loopDurationSec,
    loopGainDb: options.loopGainDb,
    seed: options.seed,
    targetLufs: options.targetLufs,
    tone: options.tone,
    layer: options.layer,
  });
  const sampleRate = stats.sampleRate;
  const loopDurationSec = stats.durationSec;
  const fadeSampleRate = options.fadeSampleRate ?? sampleRate;

  // Note: if loopGainDb is already baked into loopChannels, fadeGainDb defaults to 0 so it isn't double-applied
  const extraFadeGainDb =
    options.fadeGainDb !== undefined && options.loopGainDb === undefined ? options.fadeGainDb : 0;

  const fadeChannels = generateFadeOutChannels(loopChannels, fadeDurationSec, sampleRate, {
    targetSampleRate: fadeSampleRate,
    forceMono: Boolean(options.fadeMono),
    initialGainDb: extraFadeGainDb,
  });

  const loopPcm = floatToInt16Interleaved(loopChannels);
  const fadePcm = floatToInt16Interleaved(fadeChannels);

  const relayFadeSec = Math.max(0, Math.min(options.relayFadeSec ?? 0, loopDurationSec / 4));
  const loopWav = encodePcm16ToWav(
    relayFadeSec > 0 ? applyRelayFades(loopPcm, channels, Math.round(relayFadeSec * sampleRate)) : loopPcm,
    sampleRate,
    channels
  );
  const fadeWav = encodePcm16ToWav(fadePcm, fadeSampleRate, fadeChannelsCount);

  return {
    color: options.color,
    spectralProfile,
    sampleRate,
    channels,
    loopDurationSec,
    fadeDurationSec,
    loopWav,
    fadeWav,
    loopPcm,
    stats,
    ...(relayFadeSec > 0 ? { relayFadeSec } : {}),
  };
}

/**
 * Copy of an interleaved loop with an equal-power fade-in (sin) over the first `fadeFrames` and
 * fade-out (cos) over the last. Two players overlapping by `fadeFrames` (A's tail with B's head)
 * then sum to constant power: the regions are different noise, so sin^2 + cos^2 = 1, and small
 * start-time jitter only bends the curve slightly instead of leaving a silent gap.
 */
export function applyRelayFades(pcm: Int16Array, channels: ChannelMode, fadeFrames: number): Int16Array {
  const out = new Int16Array(pcm);
  const frames = Math.floor(pcm.length / channels);
  const f = Math.max(1, Math.min(fadeFrames, Math.floor(frames / 4)));
  for (let i = 0; i < f; i++) {
    const a = (Math.PI * 0.5 * i) / f;
    const gIn = Math.sin(a);
    const gOut = Math.cos(a);
    const head = i * channels;
    const tail = (frames - f + i) * channels;
    for (let c = 0; c < channels; c++) {
      out[head + c] = Math.round(pcm[head + c]! * gIn);
      out[tail + c] = Math.round(pcm[tail + c]! * gOut);
    }
  }
  return out;
}

export interface CrossfadeBridgeOptions {
  readonly primaryPcm: Int16Array;
  readonly secondaryPcm: Int16Array;
  readonly sourceSampleRate: number;
  readonly channels: ChannelMode;
  readonly durationSec: number;
  readonly targetSampleRate?: number;
}

/**
 * Pre-renders a true sample-by-sample equal-power (cos/sin) crossfade bridge WAV between
 * two pre-generated PCM loops (e.g., 180s Pink 0 dB -> Brown -4 dB at 16 kHz).
 * Uses simple box-filter decimation when downsampling (48 kHz -> 16 kHz = 3:1 integer ratio)
 * to prevent aliasing while keeping mobile RAM compact (~11 MB stereo / ~5.7 MB mono for 3 min).
 */
export function generateCrossfadeBridgeWav(options: CrossfadeBridgeOptions): ArrayBuffer {
  const { primaryPcm, secondaryPcm, sourceSampleRate, channels, durationSec } = options;
  const targetSampleRate = options.targetSampleRate ?? 16_000;
  const targetFrames = Math.max(16, Math.round(durationSec * targetSampleRate));
  const primaryFrames = Math.max(1, Math.floor(primaryPcm.length / channels));
  const secondaryFrames = Math.max(1, Math.floor(secondaryPcm.length / channels));
  const ratio = sourceSampleRate / targetSampleRate;
  const avgTapCount = Math.max(1, Math.round(ratio));
  const halfPi = Math.PI * 0.5;

  const outPcm = new Int16Array(targetFrames * channels);

  for (let i = 0; i < targetFrames; i++) {
    const t = i / Math.max(1, targetFrames - 1);
    const wPrimary = Math.cos(halfPi * t);
    const wSecondary = Math.sin(halfPi * t);
    const srcStart = Math.floor(i * ratio);
    const dstBase = i * channels;

    for (let c = 0; c < channels; c++) {
      let sumP = 0;
      let sumS = 0;
      for (let tap = 0; tap < avgTapCount; tap++) {
        const pf = (srcStart + tap) % primaryFrames;
        const sf = (srcStart + tap) % secondaryFrames;
        sumP += primaryPcm[pf * channels + c]!;
        sumS += secondaryPcm[sf * channels + c]!;
      }
      const pVal = sumP / avgTapCount;
      const sVal = sumS / avgTapCount;
      const mixed = Math.round(pVal * wPrimary + sVal * wSecondary);
      outPcm[dstBase + c] = mixed > 32767 ? 32767 : mixed < -32768 ? -32768 : mixed;
    }
  }

  return encodePcm16ToWav(outPcm, targetSampleRate, channels);
}
