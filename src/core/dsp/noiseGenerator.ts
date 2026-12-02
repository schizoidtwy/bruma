import type {
  ChannelMode,
  DspBufferStats,
  NoiseColor,
  NoisePresetSpec,
  SpectralProfile,
} from "../types.ts";
import { dbToLinear, evaluateFadeOutEnvelope } from "../sleep/sleepProgram.ts";
import { computePeakAndRms, computeSeamMetrics, measureKWeightedLufs } from "./kWeighting.ts";
import { createPrng, deriveChannelSeed } from "./prng.ts";

export const DEFAULT_SAMPLE_RATE = 48_000;
export const DEFAULT_TARGET_LUFS = -22.0;
export const PEAK_CEILING_DBFS = -1.0;
export const PEAK_CEILING_LINEAR = Math.pow(10, PEAK_CEILING_DBFS / 20); // ~0.89125
const WARMUP_SECONDS = 1.5;
const CROSSFADE_SECONDS = 0.15;
const PURE_BROWN_HPF_CUTOFF_HZ = 15.0;
export const FOCUS_SPEECH_HPF_HZ = 110;
export const FOCUS_SPEECH_LPF_HZ = 5_000;

/**
 * Evidence-based noise presets grounded in sleep psychoacoustics:
 * - Sleep profile applies 2nd-order Butterworth HPF (30 Hz White/Pink, 40 Hz Brown) to remove
 *   inaudible sub-bass pressure/speaker waste, and gentle LPF (8 kHz White, 13 kHz Pink, 8 kHz Brown)
 *   to tame harsh >8 kHz hiss while keeping exact target slopes inside 200-3200 Hz.
 * - Perceptual trims compensate for BS.1770 K-weighting's low-frequency roll-off across colors.
 */
export const NOISE_PRESETS: Record<NoiseColor, NoisePresetSpec> = {
  white: {
    color: "white",
    label: "Branco",
    sleepLabel: "Branco (suave)",
    subtitle: "Espectro plano · LPF 8 kHz p/ suavizar agudos",
    defaultDurationSec: 30,
    seed: 0x57484954, // "WHIT"
    targetLufs: DEFAULT_TARGET_LUFS,
    sleepLoudnessTrimDb: -1.0,
    sleepHighPassHz: 30,
    sleepLowPassHz: 8_000,
  },
  pink: {
    color: "pink",
    label: "Rosa",
    sleepLabel: "Rosa",
    subtitle: "−3 dB/oitava · melhor mascaramento em 63 Hz–2 kHz",
    defaultDurationSec: 30,
    seed: 0x50494e4b, // "PINK"
    targetLufs: DEFAULT_TARGET_LUFS,
    sleepLoudnessTrimDb: 0.0,
    sleepHighPassHz: 30,
    sleepLowPassHz: 13_000,
  },
  brown: {
    color: "brown",
    label: "Marrom",
    sleepLabel: "Marrom",
    subtitle: "−6 dB/oitava · grave acolhedor · HPF 40 Hz",
    defaultDurationSec: 60,
    seed: 0x42524f57, // "BROW"
    targetLufs: DEFAULT_TARGET_LUFS,
    sleepLoudnessTrimDb: 1.5,
    sleepHighPassHz: 40,
    sleepLowPassHz: 8_000,
  },
};

export interface GenerateNoiseOptions {
  readonly color: NoiseColor;
  readonly spectralProfile?: SpectralProfile;
  readonly sampleRate?: number;
  readonly channels?: ChannelMode;
  readonly durationSec?: number;
  readonly loopGainDb?: number;
  readonly seed?: number;
  readonly targetLufs?: number;
}

export interface GeneratedChannelsResult {
  readonly channels: Float32Array[];
  readonly stats: DspBufferStats;
}

interface BiquadState {
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly a1: number;
  readonly a2: number;
  z1: number;
  z2: number;
}

function createButterworth2ndOrder(
  type: "lowpass" | "highpass",
  cutoffHz: number,
  sampleRate: number
): BiquadState {
  const safeCutoff = Math.max(5, Math.min(sampleRate * 0.45, cutoffHz));
  const q = Math.SQRT1_2; // Butterworth Q = 0.70710678
  const omega = (2 * Math.PI * safeCutoff) / sampleRate;
  const sinW = Math.sin(omega);
  const cosW = Math.cos(omega);
  const alpha = sinW / (2 * q);
  const a0 = 1 + alpha;

  if (type === "lowpass") {
    const oneMinusCos = 1 - cosW;
    return {
      b0: (oneMinusCos * 0.5) / a0,
      b1: oneMinusCos / a0,
      b2: (oneMinusCos * 0.5) / a0,
      a1: (-2 * cosW) / a0,
      a2: (1 - alpha) / a0,
      z1: 0,
      z2: 0,
    };
  }

  const onePlusCos = 1 + cosW;
  return {
    b0: (onePlusCos * 0.5) / a0,
    b1: -onePlusCos / a0,
    b2: (onePlusCos * 0.5) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
    z1: 0,
    z2: 0,
  };
}

function processBiquad(st: BiquadState, x: number): number {
  const y = st.b0 * x + st.z1;
  st.z1 = st.b1 * x - st.a1 * y + st.z2;
  st.z2 = st.b2 * x - st.a2 * y;
  return y;
}

function fillRawChannel(
  color: NoiseColor,
  spectralProfile: SpectralProfile,
  totalFrames: number,
  warmupFrames: number,
  sampleRate: number,
  seed: number
): { samples: Float32Array; highPassHz: number | null; lowPassHz: number | null } {
  const rand = createPrng(seed);
  const out = new Float32Array(totalFrames);
  const preset = NOISE_PRESETS[color];

  const highPassHz =
    spectralProfile === "focus-speech"
      ? FOCUS_SPEECH_HPF_HZ
      : spectralProfile === "sleep"
        ? preset.sleepHighPassHz
        : color === "brown"
          ? PURE_BROWN_HPF_CUTOFF_HZ
          : null;
  const lowPassHz =
    spectralProfile === "focus-speech"
      ? FOCUS_SPEECH_LPF_HZ
      : spectralProfile === "sleep"
        ? preset.sleepLowPassHz
        : null;

  const hpf =
    highPassHz !== null && (spectralProfile === "sleep" || spectralProfile === "focus-speech")
      ? createButterworth2ndOrder("highpass", highPassHz, sampleRate)
      : null;
  const lpf =
    lowPassHz !== null && lowPassHz < sampleRate * 0.45
      ? createButterworth2ndOrder("lowpass", lowPassHz, sampleRate)
      : null;

  // Paul Kellet pink states
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;

  // Brown leaky integrator + 1-pole DC blocker
  const pureBrownHpfR = Math.exp((-2 * Math.PI * PURE_BROWN_HPF_CUTOFF_HZ) / sampleRate);
  let acc = 0;
  let prevAcc = 0;
  let prevHpf = 0;

  const totalIterations = warmupFrames + totalFrames;
  for (let i = 0; i < totalIterations; i++) {
    const w = rand();
    let sample: number;

    if (color === "white") {
      sample = w;
    } else if (color === "pink") {
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      sample = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    } else {
      acc = (acc + 0.02 * w) / 1.02;
      sample = acc - prevAcc + pureBrownHpfR * prevHpf;
      prevAcc = acc;
      prevHpf = sample;
    }

    if (hpf) sample = processBiquad(hpf, sample);
    if (lpf) sample = processBiquad(lpf, sample);

    if (i >= warmupFrames) {
      out[i - warmupFrames] = sample;
    }
  }

  return { samples: out, highPassHz, lowPassHz: lpf ? lowPassHz : null };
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
  const spectralProfile: SpectralProfile = options.spectralProfile ?? "sleep";
  const sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const channelCount: ChannelMode = options.channels ?? 2;
  const durationSec = options.durationSec ?? preset.defaultDurationSec;
  const baseSeed = options.seed ?? preset.seed;
  const baseTargetLufs = options.targetLufs ?? preset.targetLufs;
  const effectiveTargetLufs =
    spectralProfile === "sleep" ? baseTargetLufs + preset.sleepLoudnessTrimDb : baseTargetLufs;

  const frameCount = Math.max(1, Math.round(durationSec * sampleRate));
  const fadeFrames = Math.max(16, Math.round(CROSSFADE_SECONDS * sampleRate));
  const warmupFrames = Math.round(WARMUP_SECONDS * sampleRate);

  let appliedHighPassHz: number | null = null;
  let appliedLowPassHz: number | null = null;
  const channels: Float32Array[] = [];

  for (let c = 0; c < channelCount; c++) {
    const chSeed = deriveChannelSeed(baseSeed, c);
    const { samples: raw, highPassHz, lowPassHz } = fillRawChannel(
      options.color,
      spectralProfile,
      frameCount + fadeFrames,
      warmupFrames,
      sampleRate,
      chSeed
    );
    appliedHighPassHz = highPassHz;
    appliedLowPassHz = lowPassHz;
    const looped = foldSeamlessLoop(raw, frameCount, fadeFrames);
    removeDcOffset(looped);
    channels.push(looped);
  }

  // Perceptual loudness normalization via ITU-R BS.1770 K-weighting + sleep trim + optional baked gain
  const rawLufs = measureKWeightedLufs(channels, sampleRate);
  const bakedGainDb = options.loopGainDb ?? 0;
  let gainLinear = Number.isFinite(rawLufs)
    ? Math.pow(10, (effectiveTargetLufs + bakedGainDb - rawLufs) / 20)
    : 1.0;

  // Enforce hard peak ceiling <= -1 dBFS via pure linear scaling (never clip)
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
    spectralProfile,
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
    highPassHz: appliedHighPassHz,
    lowPassHz: appliedLowPassHz,
    seamDeltaMax: Number(seam.seamDeltaMax.toFixed(5)),
    internalDeltaP99: Number(seam.internalDeltaP99.toFixed(5)),
  };

  return { channels, stats };
}

/**
 * Produces a smooth dB-linear fade-out tail (0 dB -> -50 dB + final linear ramp to exact 0.0).
 * Supports optional downsampling / mono conversion (e.g. 16 kHz mono for compact long iOS tails).
 */
export function generateFadeOutChannels(
  loopChannels: readonly Float32Array[],
  fadeDurationSec: number,
  sourceSampleRate: number,
  options: {
    readonly targetSampleRate?: number;
    readonly forceMono?: boolean;
    readonly initialGainDb?: number;
  } = {}
): Float32Array[] {
  const targetSampleRate = options.targetSampleRate ?? sourceSampleRate;
  const fadeFrames = Math.max(1, Math.round(fadeDurationSec * targetSampleRate));
  const fadeDurationMs = fadeDurationSec * 1000;
  const initGain = options.initialGainDb !== undefined ? dbToLinear(options.initialGainDb) : 1.0;
  const ratio = sourceSampleRate / targetSampleRate;

  const sourceList = options.forceMono && loopChannels.length > 0 ? [loopChannels[0]!] : loopChannels;

  return sourceList.map((src) => {
    const out = new Float32Array(fadeFrames);
    const srcLen = src.length;
    for (let i = 0; i < fadeFrames; i++) {
      const progress = i / Math.max(1, fadeFrames - 1);
      const env = evaluateFadeOutEnvelope(progress, fadeDurationMs) * initGain;
      const srcIdx = Math.floor(i * ratio) % srcLen;
      out[i] = src[srcIdx]! * env;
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
