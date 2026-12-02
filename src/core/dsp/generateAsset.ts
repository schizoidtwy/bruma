import type { ChannelMode, GenerateAssetOptions, GeneratedNoiseAsset, SpectralProfile } from "../types.ts";
import {
  DEFAULT_SAMPLE_RATE,
  NOISE_PRESETS,
  floatToInt16Interleaved,
  generateFadeOutChannels,
  generateNoiseChannels,
} from "./noiseGenerator.ts";
import { encodePcm16ToWav } from "./wavEncoder.ts";

export const DEFAULT_FADE_OUT_SEC = 20;

/**
 * Generates a complete portable noise asset (loop WAV, fade-out WAV, raw Int16 PCM, and DSP telemetry).
 * Runs identically in Node tests, Web Workers, or main thread.
 */
export function generateNoiseAsset(options: GenerateAssetOptions): GeneratedNoiseAsset {
  const preset = NOISE_PRESETS[options.color];
  const spectralProfile: SpectralProfile = options.spectralProfile ?? "sleep";
  const sampleRate = options.sampleRate ?? DEFAULT_SAMPLE_RATE;
  const channels: ChannelMode = options.channels ?? 2;
  const loopDurationSec = options.loopDurationSec ?? preset.defaultDurationSec;
  const fadeDurationSec = options.fadeDurationSec ?? DEFAULT_FADE_OUT_SEC;
  const fadeSampleRate = options.fadeSampleRate ?? sampleRate;
  const fadeChannelsCount = options.fadeMono ? 1 : channels;

  const { channels: loopChannels, stats } = generateNoiseChannels({
    color: options.color,
    spectralProfile,
    sampleRate,
    channels,
    durationSec: loopDurationSec,
    seed: options.seed,
    targetLufs: options.targetLufs,
  });

  const fadeChannels = generateFadeOutChannels(loopChannels, fadeDurationSec, sampleRate, {
    targetSampleRate: fadeSampleRate,
    forceMono: Boolean(options.fadeMono),
    initialGainDb: options.fadeGainDb,
  });

  const loopPcm = floatToInt16Interleaved(loopChannels);
  const fadePcm = floatToInt16Interleaved(fadeChannels);

  const loopWav = encodePcm16ToWav(loopPcm, sampleRate, channels);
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
  };
}
