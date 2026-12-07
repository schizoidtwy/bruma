import type { LayerMix, NoiseColor, NoisePresetSpec, SoundSource, TextureId, ToneShape } from "../types.ts";

/**
 * Lightweight preset table + constants (no DSP code). Imported by the main thread (UI labels,
 * cache keys, media session) without pulling the synthesis engine, which lives only in the
 * Web Worker and in the lazy main-thread fallback chunk.
 */

export const TEXTURE_LOOP_SEC = 120;
export const TEXTURE_SAMPLE_RATE = 32_000;
export const DEFAULT_FADE_OUT_SEC = 20;

export const DEFAULT_SAMPLE_RATE = 48_000;
export const DEFAULT_TARGET_LUFS = -22.0;
export const PEAK_CEILING_DBFS = -1.0;
export const PEAK_CEILING_LINEAR = Math.pow(10, PEAK_CEILING_DBFS / 20); // ~0.89125
export const FOCUS_SPEECH_HPF_HZ = 110;
export const FOCUS_SPEECH_LPF_HZ = 5_000;

/**
 * Evidence-based noise presets grounded in sleep psychoacoustics:
 * - Sleep profile applies 2nd-order Butterworth HPF (30 Hz White/Pink, 40 Hz Brown) to remove
 *   inaudible sub-bass pressure/speaker waste, and gentle LPF (8 kHz White, 13 kHz Pink, 8 kHz Brown)
 *   to tame harsh >8 kHz hiss while keeping exact target slopes inside 200-3200 Hz.
 * - Perceptual trims compensate for BS.1770 K-weighting's low-frequency roll-off across colors.
 */
export const NOISE_PRESETS: Record<SoundSource, NoisePresetSpec> = {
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
  waves: {
    color: "waves",
    label: "Ondas",
    sleepLabel: "Ondas",
    subtitle: "Marrom com ondulação lenta e aleatória · loop de 2 min",
    defaultDurationSec: TEXTURE_LOOP_SEC,
    seed: 0x57415645, // "WAVE"
    targetLufs: DEFAULT_TARGET_LUFS,
    sleepLoudnessTrimDb: 1.0,
    sleepHighPassHz: 35,
    sleepLowPassHz: 6_000,
    sampleRate: TEXTURE_SAMPLE_RATE,
  },
  rain: {
    color: "rain",
    label: "Chuva",
    sleepLabel: "Chuva",
    subtitle: "Rosa suave + gotas aleatórias · loop de 2 min",
    defaultDurationSec: TEXTURE_LOOP_SEC,
    seed: 0x5241494e, // "RAIN"
    targetLufs: DEFAULT_TARGET_LUFS,
    sleepLoudnessTrimDb: -1.0,
    sleepHighPassHz: 120,
    sleepLowPassHz: 9_000,
    sampleRate: TEXTURE_SAMPLE_RATE,
  },
};

export function isTexture(source: SoundSource): source is TextureId {
  return source === "waves" || source === "rain";
}

/** Effective default sample rate of a sound source (textures: 32 kHz). */
export function presetSampleRate(source: SoundSource): number {
  return NOISE_PRESETS[source].sampleRate ?? DEFAULT_SAMPLE_RATE;
}


/** Spectral slope (dB/octave, downward) of each basic color: the tilt slider's anchors. */
export const COLOR_TILT_DB_PER_OCT: Readonly<Record<NoiseColor, number>> = { white: 0, pink: 3, brown: 6 };
export const TILT_MAX_DB_PER_OCT = 6;
export const SHELF_LIMIT_DB = 6;
export const BASS_SHELF_HZ = 150;
export const TREBLE_SHELF_HZ = 4_000;
/** Loop length used by custom tilts and two-layer mixes without textures. */
export const CUSTOM_LOOP_SEC = 60;

export const NEUTRAL_TONE: ToneShape = { tiltDbPerOct: null, bassDb: 0, trebleDb: 0 };

export function isNeutralTone(tone: ToneShape | undefined): boolean {
  return !tone || (tone.tiltDbPerOct === null && tone.bassDb === 0 && tone.trebleDb === 0);
}

/** Stable cache-key fragment for tone + layer ("" when both are neutral). */
export function shapeKey(tone: ToneShape | undefined, layer: LayerMix | null | undefined): string {
  const t = isNeutralTone(tone) ? "" : `:t${tone!.tiltDbPerOct ?? "-"}b${tone!.bassDb}h${tone!.trebleDb}`;
  const l = layer && layer.share > 0 ? `:L${layer.source}@${layer.share}` : "";
  return t + l;
}

const SOURCES: readonly string[] = ["white", "pink", "brown", "waves", "rain"];
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clampHalf = (v: number, lo: number, hi: number): number =>
  Math.round(Math.max(lo, Math.min(hi, v)) * 2) / 2;

/** Validates untrusted (persisted) tone data; snaps to 0.5 dB steps. */
export function sanitizeTone(raw: unknown): ToneShape | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const tilt = r.tiltDbPerOct;
  return {
    tiltDbPerOct: finite(tilt) ? clampHalf(tilt, 0, TILT_MAX_DB_PER_OCT) : null,
    bassDb: finite(r.bassDb) ? clampHalf(r.bassDb, -SHELF_LIMIT_DB, SHELF_LIMIT_DB) : 0,
    trebleDb: finite(r.trebleDb) ? clampHalf(r.trebleDb, -SHELF_LIMIT_DB, SHELF_LIMIT_DB) : 0,
  };
}

/** Validates untrusted (persisted) layer data; share snapped to 5 % steps in 0.05..0.95. */
export function sanitizeLayer(raw: unknown): LayerMix | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!SOURCES.includes(r.source as string) || !finite(r.share)) return null;
  return {
    source: r.source as SoundSource,
    share: Math.round(Math.max(0.05, Math.min(0.95, r.share)) * 20) / 20,
  };
}
