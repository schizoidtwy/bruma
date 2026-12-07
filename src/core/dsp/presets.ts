import type { NoisePresetSpec, SoundSource, TextureId } from "../types.ts";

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

