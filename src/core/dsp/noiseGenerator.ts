import type { ChannelMode, DspBufferStats, NoiseColor, NoisePresetSpec } from "../types.ts";
import { computePeakAndRms, computeSeamMetrics, measureKWeightedLufs } from "./kWeighting.ts";
import { createPrng, deriveChannelSeed } from "./prng.ts";

export const DEFAULT_SAMPLE_RATE = 48_000;
export const DEFAULT_TARGET_LUFS = -22.0;
export const PEAK_CEILING_DBFS = -1.0;
export const PEAK_CEILING_LINEAR = Math.pow(10, PEAK_CEILING_DBFS / 20); // ~0.89125
const WARMUP_SECONDS = 1.5;
const CROSSFADE_SECONDS = 0.15;
const BROWN_HPF_CUTOFF_HZ = 15.0;

export const NOISE_PRESETS: Record<NoiseColor, NoisePresetSpec> = {
  white: {
    color: "white",
    label: "Branco",
    subtitle: "Espectro plano · mascara sons agudos",
    defaultDurationSec: 30,
    seed: 0x57484954, // "WHIT"
    targetLufs: DEFAULT_TARGET_LUFS,
  },
  pink: {
    color: "pink",
    label: "Rosa",
    subtitle: "−3 dB/oitava · equilibrado e natural",
    defaultDurationSec: 30,
    seed: 0x50494e4b, // "PINK"
    targetLufs: DEFAULT_TARGET_LUFS,
  },
  brown: {
    color: "brown",
    label: "Marrom",
    subtitle: "−6 dB/oitava · grave, profundo e acolhedor",
    defaultDurationSec: 60,
    seed: 0x42524f57, // "BROW"
    targetLufs: DEFAULT_TARGET_LUFS,
  },
};

export interface GenerateNoiseOptions {
  readonly color: NoiseColor;
  readonly sampleRate?: number;
  readonly channels?: ChannelMode;
  readonly durationSec?: number;
  readonly seed?: number;
  readonly targetLufs?: number;
}

export interface GeneratedChannelsResult {
  readonly channels: Float32Array[];
  readonly stats: DspBufferStats;
}

function fillRawChannel(
  color: NoiseColor,
  totalFrames: number,
  warmupFrames: number,
  sampleRate: number,
  seed: number
): Float32Array {
  const rand = createPrng(seed);
  const out = new Float32Array(totalFrames);

  if (color === "white") {
    for (let i = 0; i < totalFrames; i++) {
      out[i] = rand();
    }
    return out;
  }

  if (color === "pink") {
    // Paul Kellet 7-stage accurate IIR pink filter (-3 dB/oct, ±0.05 dB)
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;

    const totalIterations = warmupFrames + totalFrames;
    for (let i = 0; i < totalIterations; i++) {
      const w = rand();
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      const y = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;

      if (i >= warmupFrames) {
        out[i - warmupFrames] = y;
      }
    }
    return out;
  }

  // Brown noise: leaky integrator + 1-pole DC-blocking HPF (~15 Hz)
  const hpfR = Math.exp((-2 * Math.PI * BROWN_HPF_CUTOFF_HZ) / sampleRate);
  let acc = 0;
  let prevAcc = 0;
  let prevHpf = 0;

  const totalIterations = warmupFrames + totalFrames;
  for (let i = 0; i < totalIterations; i++) {
    const w = rand();
    acc = (acc + 0.02 * w) / 1.02;
    const y = acc - prevAcc + hpfR * prevHpf;
    prevAcc = acc;
    prevHpf = y;

    if (i >= warmupFrames) {
      out[i - warmupFrames] = y;
    }
  }
  return out;
}

/**
 * Equal-power (cos/sin) overlap crossfade folding [N .. N+F) into [0 .. F).
 * Preserves constant RMS power for uncorrelated noise across the loop boundary.
 */
function foldSeamlessLoop(raw: Float32Array, targetFrames: number, fadeFrames: number): Float32Array {
  const out = new Float32Array(targetFrames);
  const f = Math.min(fadeFrames, Math.floor(targetFrames / 4));
  const halfPi = Math.PI * 0.5;

  for (let i = 0; i < f; i++) {
    const t = i / f;
    const fadeIn = Math.sin(halfPi * t);
    const fadeOut = Math.cos(halfPi * t);
    out[i] = raw[i]! * fadeIn + raw[targetFrames + i]! * fadeOut;
  }

  out.set(raw.subarray(f, targetFrames), f);
  return out;
}

function removeDcOffset(buf: Float32Array): void {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    sum += buf[i]!;
  }
  const mean = buf.length > 0 ? sum / buf.length : 0;
  for (let i = 0; i < buf.length; i++) {
    buf[i] = buf[i]! - mean;
  }
}

export function generateNoiseChannels(options: GenerateNoiseOptions): GeneratedChannelsResult {
  const startTime = typeof performance !== "undefined" ? performance.now() : Date.now();
  const preset = NOISE_PRESETS[options.color];
  const sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const channelCount: ChannelMode = options.channels ?? 2;
  const durationSec = options.durationSec ?? preset.defaultDurationSec;
  const baseSeed = options.seed ?? preset.seed;
  const targetLufs = options.targetLufs ?? preset.targetLufs;

  const frameCount = Math.max(1, Math.round(durationSec * sampleRate));
  const fadeFrames = Math.max(16, Math.round(CROSSFADE_SECONDS * sampleRate));
  const warmupFrames = Math.round(WARMUP_SECONDS * sampleRate);

  const channels: Float32Array[] = [];
  for (let c = 0; c < channelCount; c++) {
    const chSeed = deriveChannelSeed(baseSeed, c);
    const raw = fillRawChannel(options.color, frameCount + fadeFrames, warmupFrames, sampleRate, chSeed);
    const looped = foldSeamlessLoop(raw, frameCount, fadeFrames);
    removeDcOffset(looped);
    channels.push(looped);
  }

  // Perceptual loudness normalization via ITU-R BS.1770 K-weighting
  const rawLufs = measureKWeightedLufs(channels, sampleRate);
  let gainLinear = Number.isFinite(rawLufs) ? Math.pow(10, (targetLufs - rawLufs) / 20) : 1.0;

  // Enforce hard peak ceiling <= -1 dBFS via pure scaling (never clip)
  const preMetrics = computePeakAndRms(channels);
  if (preMetrics.peak * gainLinear > PEAK_CEILING_LINEAR) {
    gainLinear = PEAK_CEILING_LINEAR / preMetrics.peak;
  }

  for (let c = 0; c < channelCount; c++) {
    const buf = channels[c]!;
    for (let i = 0; i < buf.length; i++) {
      buf[i] = buf[i]! * gainLinear;
    }
  }

  const finalMetrics = computePeakAndRms(channels);
  const finalLufs = measureKWeightedLufs(channels, sampleRate);
  const seam = computeSeamMetrics(channels);
  const endTime = typeof performance !== "undefined" ? performance.now() : Date.now();

  const stats: DspBufferStats = {
    color: options.color,
    sampleRate,
    channels: channelCount,
    durationSec,
    frameCount,
    generationMs: Number((endTime - startTime).toFixed(2)),
    byteLength: 44 + frameCount * channelCount * 2,
    dcOffset: Number(finalMetrics.dcOffset.toExponential(3)),
    rmsDb: Number(finalMetrics.rmsDb.toFixed(2)),
    peakDbfs: Number(finalMetrics.peakDbfs.toFixed(2)),
    kWeightedLufs: Number(finalLufs.toFixed(2)),
    appliedGainDb: Number((20 * Math.log10(Math.max(gainLinear, 1e-12))).toFixed(2)),
    seamDeltaMax: Number(seam.seamDeltaMax.toFixed(5)),
    internalDeltaP99: Number(seam.internalDeltaP99.toFixed(5)),
  };

  return { channels, stats };
}

/**
 * Produces a smooth equal-power fade-out tail (ending at exact silence) from loop channels.
 * Used by HtmlAudioEngine on iOS where audio.volume is read-only.
 */
export function generateFadeOutChannels(
  loopChannels: readonly Float32Array[],
  fadeDurationSec: number,
  sampleRate: number
): Float32Array[] {
  const fadeFrames = Math.max(1, Math.round(fadeDurationSec * sampleRate));
  const halfPi = Math.PI * 0.5;

  return loopChannels.map((src) => {
    const out = new Float32Array(fadeFrames);
    const srcLen = src.length;
    for (let i = 0; i < fadeFrames; i++) {
      const progress = i / Math.max(1, fadeFrames - 1);
      // Equal-power cosine envelope from 1.0 down to 0.0
      const env = Math.cos(halfPi * progress);
      out[i] = src[i % srcLen]! * env;
    }
    return out;
  });
}

/**
 * Quantizes Float32 channels in [-1, 1] into interleaved signed 16-bit PCM.
 */
export function floatToInt16Interleaved(channels: readonly Float32Array[]): Int16Array {
  const channelCount = channels.length;
  const frameCount = channels[0]?.length ?? 0;
  const pcm = new Int16Array(frameCount * channelCount);

  for (let i = 0; i < frameCount; i++) {
    const base = i * channelCount;
    for (let c = 0; c < channelCount; c++) {
      const sample = channels[c]![i]!;
      const clamped = sample > 1 ? 1 : sample < -1 ? -1 : sample;
      pcm[base + c] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
  }

  return pcm;
}
