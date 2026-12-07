import type {
  ChannelMode,
  DspBufferStats,
  LayerMix,
  NoiseColor,
  SoundSource,
  SpectralProfile,
  ToneShape,
} from "../types.ts";
import { dbToLinear, evaluateFadeOutEnvelope } from "../sleep/sleepProgram.ts";
import { computePeakAndRms, computeSeamMetrics, measureKWeightedLufs } from "./kWeighting.ts";
import {
  createButterworth2ndOrder,
  createShelf,
  createTiltCascade,
  filterCircular,
  foldSeamlessLoop,
  processBiquad,
  processTilt,
  removeDcOffset,
  type BiquadState,
} from "./filters.ts";
import { createPrng, deriveChannelSeed } from "./prng.ts";
import {
  BASS_SHELF_HZ,
  CUSTOM_LOOP_SEC,
  FOCUS_SPEECH_HPF_HZ,
  FOCUS_SPEECH_LPF_HZ,
  isNeutralTone,
  isTexture,
  NOISE_PRESETS,
  PEAK_CEILING_LINEAR,
  presetSampleRate,
  SHELF_LIMIT_DB,
  TEXTURE_LOOP_SEC,
  TEXTURE_SAMPLE_RATE,
  TREBLE_SHELF_HZ,
} from "./presets.ts";
import { renderTextureChannel } from "./textures.ts";

// Re-exported so existing imports (tests, docs) keep working.
export {
  DEFAULT_SAMPLE_RATE,
  DEFAULT_TARGET_LUFS,
  FOCUS_SPEECH_HPF_HZ,
  FOCUS_SPEECH_LPF_HZ,
  isTexture,
  NOISE_PRESETS,
  PEAK_CEILING_DBFS,
  PEAK_CEILING_LINEAR,
  presetSampleRate,
} from "./presets.ts";

const WARMUP_SECONDS = 1.5;
const CROSSFADE_SECONDS = 0.15;
const PURE_BROWN_HPF_CUTOFF_HZ = 15.0;

export interface GenerateNoiseOptions {
  readonly color: SoundSource;
  readonly spectralProfile?: SpectralProfile;
  readonly sampleRate?: number;
  readonly channels?: ChannelMode;
  readonly durationSec?: number;
  readonly loopGainDb?: number;
  readonly seed?: number;
  readonly targetLufs?: number;
  readonly tone?: ToneShape;
  readonly layer?: LayerMix | null;
}

export interface GeneratedChannelsResult {
  readonly channels: Float32Array[];
  readonly stats: DspBufferStats;
}

/** Texture cutoffs: sleep profile uses the preset's HPF/LPF; pure keeps only a 20 Hz rumble guard. */
function resolveProfileCutoffs(
  source: SoundSource,
  spectralProfile: SpectralProfile,
  sampleRate: number
): { highPassHz: number | null; lowPassHz: number | null } {
  const preset = NOISE_PRESETS[source];
  if (spectralProfile === "pure") return { highPassHz: 20, lowPassHz: null };
  const lp = preset.sleepLowPassHz;
  return {
    highPassHz: preset.sleepHighPassHz,
    lowPassHz: lp !== null && lp < sampleRate * 0.45 ? lp : null,
  };
}

interface ColorChain {
  readonly highPassHz: number | null;
  readonly lowPassHz: number | null;
  readonly trimDb: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Sleep-profile cutoffs/trim for a custom tilt: piecewise between the white/pink/brown presets
 * (log-frequency for cutoffs, linear dB for the trim).
 */
function tiltChain(tilt: number): ColorChain {
  const [lo, hi] = tilt <= 3 ? (["white", "pink"] as const) : (["pink", "brown"] as const);
  const t = tilt <= 3 ? tilt / 3 : (tilt - 3) / 3;
  const a = NOISE_PRESETS[lo];
  const b = NOISE_PRESETS[hi];
  return {
    highPassHz: Math.round(a.sleepHighPassHz * Math.pow(b.sleepHighPassHz / a.sleepHighPassHz, t)),
    lowPassHz: Math.round(a.sleepLowPassHz! * Math.pow(b.sleepLowPassHz! / a.sleepLowPassHz!, t)),
    trimDb: lerp(a.sleepLoudnessTrimDb, b.sleepLoudnessTrimDb, t),
  };
}

function shelfFilters(tone: ToneShape | undefined, sampleRate: number): BiquadState[] {
  const out: BiquadState[] = [];
  if (!tone) return out;
  const clamp = (v: number) => Math.max(-SHELF_LIMIT_DB, Math.min(SHELF_LIMIT_DB, v));
  if (tone.bassDb !== 0) out.push(createShelf("lowshelf", BASS_SHELF_HZ, clamp(tone.bassDb), sampleRate));
  if (tone.trebleDb !== 0) out.push(createShelf("highshelf", TREBLE_SHELF_HZ, clamp(tone.trebleDb), sampleRate));
  return out;
}

function fillRawChannel(
  color: NoiseColor,
  spectralProfile: SpectralProfile,
  totalFrames: number,
  warmupFrames: number,
  sampleRate: number,
  seed: number,
  tone?: ToneShape
): { samples: Float32Array; highPassHz: number | null; lowPassHz: number | null } {
  const rand = createPrng(seed);
  const out = new Float32Array(totalFrames);
  const preset = NOISE_PRESETS[color];
  const tiltDb = tone?.tiltDbPerOct ?? null;
  const tilt = tiltDb !== null ? createTiltCascade(tiltDb, sampleRate) : null;
  const custom = tiltDb !== null ? tiltChain(tiltDb) : null;

  const highPassHz =
    spectralProfile === "focus-speech"
      ? FOCUS_SPEECH_HPF_HZ
      : spectralProfile === "sleep"
        ? (custom?.highPassHz ?? preset.sleepHighPassHz)
        : color === "brown" || tilt
          ? PURE_BROWN_HPF_CUTOFF_HZ
          : null;
  const lowPassHz =
    spectralProfile === "focus-speech"
      ? FOCUS_SPEECH_LPF_HZ
      : spectralProfile === "sleep"
        ? (custom?.lowPassHz ?? preset.sleepLowPassHz)
        : null;

  // Pure tilt uses a real 2nd-order HPF; pure brown keeps its historical 1-pole DC blocker.
  const hpf =
    highPassHz !== null && (spectralProfile !== "pure" || tilt)
      ? createButterworth2ndOrder("highpass", highPassHz, sampleRate)
      : null;
  const lpf =
    lowPassHz !== null && lowPassHz < sampleRate * 0.45
      ? createButterworth2ndOrder("lowpass", lowPassHz, sampleRate)
      : null;
  const shelves = shelfFilters(tone, sampleRate);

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

    if (tilt) {
      sample = processTilt(tilt, w);
    } else if (color === "white") {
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
    for (const sh of shelves) sample = processBiquad(sh, sample);

    if (i >= warmupFrames) {
      out[i - warmupFrames] = sample;
    }
  }

  return { samples: out, highPassHz, lowPassHz: lpf ? lowPassHz : null };
}

/** Scales channels in place to the target loudness, capped by the -1 dBFS peak ceiling. */
function normalizeLoudness(channels: Float32Array[], sampleRate: number, targetLufs: number): number {
  const rawLufs = measureKWeightedLufs(channels, sampleRate);
  let gainLinear = Number.isFinite(rawLufs) ? Math.pow(10, (targetLufs - rawLufs) / 20) : 1.0;
  const { peak } = computePeakAndRms(channels);
  if (peak * gainLinear > PEAK_CEILING_LINEAR) gainLinear = PEAK_CEILING_LINEAR / peak;
  for (const buf of channels) {
    for (let i = 0; i < buf.length; i++) buf[i] = buf[i]! * gainLinear;
  }
  return gainLinear;
}

function buildStats(
  channels: Float32Array[],
  base: Omit<
    DspBufferStats,
    "byteLength" | "dcOffset" | "rmsDb" | "peakDbfs" | "kWeightedLufs" | "seamDeltaMax" | "internalDeltaP99"
  >
): DspBufferStats {
  const m = computePeakAndRms(channels);
  const seam = computeSeamMetrics(channels);
  return {
    ...base,
    byteLength: 44 + base.frameCount * base.channels * 2,
    dcOffset: Number(m.dcOffset.toExponential(3)),
    rmsDb: Number(m.rmsDb.toFixed(2)),
    peakDbfs: Number(m.peakDbfs.toFixed(2)),
    kWeightedLufs: Number(measureKWeightedLufs(channels, base.sampleRate).toFixed(2)),
    seamDeltaMax: Number(seam.seamDeltaMax.toFixed(5)),
    internalDeltaP99: Number(seam.internalDeltaP99.toFixed(5)),
  };
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function generateNoiseChannels(options: GenerateNoiseOptions): GeneratedChannelsResult {
  if (options.layer && options.layer.share > 0 && options.layer.source !== options.color) {
    return generateLayeredChannels(options, options.layer);
  }
  const startTime = now();
  const preset = NOISE_PRESETS[options.color];
  const spectralProfile: SpectralProfile = options.spectralProfile ?? "sleep";
  const sampleRate = options.sampleRate ?? presetSampleRate(options.color);
  const channelCount: ChannelMode = options.channels ?? 2;
  const tone = isNeutralTone(options.tone) ? undefined : options.tone;
  const tiltDb = isTexture(options.color) ? null : (tone?.tiltDbPerOct ?? null);
  const durationSec =
    options.durationSec ?? (tiltDb !== null ? CUSTOM_LOOP_SEC : preset.defaultDurationSec);
  const baseSeed = (options.seed ?? preset.seed) ^ (tiltDb !== null ? 0x54494c54 : 0); // "TILT"
  const baseTargetLufs = options.targetLufs ?? preset.targetLufs;
  const trimDb = tiltDb !== null ? tiltChain(tiltDb).trimDb : preset.sleepLoudnessTrimDb;
  const effectiveTargetLufs = spectralProfile === "sleep" ? baseTargetLufs + trimDb : baseTargetLufs;

  const frameCount = Math.max(1, Math.round(durationSec * sampleRate));
  const fadeFrames = Math.max(16, Math.round(CROSSFADE_SECONDS * sampleRate));
  const warmupFrames = Math.round(WARMUP_SECONDS * sampleRate);

  let appliedHighPassHz: number | null = null;
  let appliedLowPassHz: number | null = null;
  const channels: Float32Array[] = [];

  const makeBed = (color: NoiseColor, seed: number): Float32Array =>
    foldSeamlessLoop(
      fillRawChannel(color, "pure", frameCount + fadeFrames, warmupFrames, sampleRate, seed).samples,
      frameCount,
      fadeFrames
    );

  for (let c = 0; c < channelCount; c++) {
    const chSeed = deriveChannelSeed(baseSeed, c);
    let looped: Float32Array;
    if (isTexture(options.color)) {
      looped = renderTextureChannel(options.color, {
        frames: frameCount,
        sampleRate,
        sharedSeed: baseSeed,
        channelSeed: chSeed,
        channelIndex: c,
        makeBed,
      });
      // Profile filters + shelves applied circularly so the 120 s loop stays seamless.
      const { highPassHz, lowPassHz } = resolveProfileCutoffs(options.color, spectralProfile, sampleRate);
      const filters = shelfFilters(tone, sampleRate);
      if (highPassHz !== null) filters.push(createButterworth2ndOrder("highpass", highPassHz, sampleRate));
      if (lowPassHz !== null) filters.push(createButterworth2ndOrder("lowpass", lowPassHz, sampleRate));
      filterCircular(looped, filters, Math.round(sampleRate * 0.5));
      appliedHighPassHz = highPassHz;
      appliedLowPassHz = lowPassHz;
    } else {
      const { samples: raw, highPassHz, lowPassHz } = fillRawChannel(
        options.color,
        spectralProfile,
        frameCount + fadeFrames,
        warmupFrames,
        sampleRate,
        chSeed,
        tone && { ...tone, tiltDbPerOct: tiltDb }
      );
      appliedHighPassHz = highPassHz;
      appliedLowPassHz = lowPassHz;
      looped = foldSeamlessLoop(raw, frameCount, fadeFrames);
    }
    removeDcOffset(looped);
    channels.push(looped);
  }

  // Perceptual loudness normalization via ITU-R BS.1770 K-weighting + sleep trim + optional baked gain
  const gainLinear = normalizeLoudness(
    channels,
    sampleRate,
    effectiveTargetLufs + (options.loopGainDb ?? 0)
  );

  const stats = buildStats(channels, {
    color: options.color,
    spectralProfile,
    sampleRate,
    channels: channelCount,
    durationSec,
    frameCount,
    generationMs: Number((now() - startTime).toFixed(2)),
    appliedGainDb: Number((20 * Math.log10(Math.max(gainLinear, 1e-12))).toFixed(2)),
    highPassHz: appliedHighPassHz,
    lowPassHz: appliedLowPassHz,
    ...(tone ? { tone } : {}),
  });

  return { channels, stats };
}

/**
 * Two-layer mix: both layers rendered at a common rate/length (textures force 32 kHz / 120 s),
 * each normalized to its own target, summed with power-complementary gains (uncorrelated seeds)
 * and renormalized. Equal-length seamless loops sum to a seamless loop.
 */
function generateLayeredChannels(options: GenerateNoiseOptions, layer: LayerMix): GeneratedChannelsResult {
  const startTime = now();
  const share = Math.max(0, Math.min(1, layer.share));
  const withTexture = isTexture(options.color) || isTexture(layer.source);
  const sampleRate =
    options.sampleRate ?? (withTexture ? TEXTURE_SAMPLE_RATE : presetSampleRate(options.color));
  const tilted = !isTexture(options.color) && (options.tone?.tiltDbPerOct ?? null) !== null;
  const durationSec =
    options.durationSec ??
    (withTexture
      ? TEXTURE_LOOP_SEC
      : Math.max(
          tilted ? CUSTOM_LOOP_SEC : NOISE_PRESETS[options.color].defaultDurationSec,
          NOISE_PRESETS[layer.source].defaultDurationSec
        ));
  const common = { ...options, sampleRate, durationSec, layer: null };
  const a = generateNoiseChannels(common);
  const b = generateNoiseChannels({
    ...common,
    color: layer.source,
    // Secondary layer: same shelves, no tilt, decorrelated seed.
    tone: options.tone && { ...options.tone, tiltDbPerOct: null },
    seed: NOISE_PRESETS[layer.source].seed ^ 0x4c415952, // "LAYR"
    targetLufs: options.targetLufs,
  });

  // Equal-power taper: each layer keeps its own calibrated loudness (trims included), the sum of
  // uncorrelated layers stays at the same loudness, and small shares fade in gently.
  const ga = Math.cos(share * Math.PI * 0.5);
  const gb = Math.sin(share * Math.PI * 0.5);
  const channels = a.channels;
  let peak = 0;
  channels.forEach((ch, c) => {
    const other = b.channels[c]!;
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i]! * ga + other[i]! * gb;
      ch[i] = v;
      const m = v < 0 ? -v : v;
      if (m > peak) peak = m;
    }
  });
  let ceilingGain = 1;
  if (peak > PEAK_CEILING_LINEAR) {
    ceilingGain = PEAK_CEILING_LINEAR / peak;
    for (const ch of channels) for (let i = 0; i < ch.length; i++) ch[i] = ch[i]! * ceilingGain;
  }

  const stats = buildStats(channels, {
    ...a.stats,
    generationMs: Number((now() - startTime).toFixed(2)),
    appliedGainDb: Number((a.stats.appliedGainDb + 20 * Math.log10(Math.max(ga * ceilingGain, 1e-12))).toFixed(2)),
    layer: { source: layer.source, share },
  });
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
