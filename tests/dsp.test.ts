import { describe, expect, it } from "vitest";
import { generateCrossfadeBridgeWav, generateNoiseAsset } from "../src/core/dsp/generateAsset.ts";
import { measureKWeightedLufs } from "../src/core/dsp/kWeighting.ts";
import {
  NOISE_PRESETS,
  PEAK_CEILING_DBFS,
  floatToInt16Interleaved,
  generateFadeOutChannels,
  generateNoiseChannels,
} from "../src/core/dsp/noiseGenerator.ts";
import { createPrng, deriveChannelSeed } from "../src/core/dsp/prng.ts";
import { encodePcm16ToWav, parseWavHeader } from "../src/core/dsp/wavEncoder.ts";
import type { NoiseColor } from "../src/core/types.ts";

/**
 * In-place iterative Cooley-Tukey Radix-2 FFT for verifying noise spectral slopes
 * (0 dB/oct white, -3 dB/oct pink, -6 dB/oct brown) with zero external packages.
 */
function fftMagnitudeSq(signal: Float32Array): Float64Array {
  const n = signal.length;
  if ((n & (n - 1)) !== 0) {
    throw new Error("FFT length must be a power of 2");
  }
  const re = new Float64Array(n);
  const im = new Float64Array(n);

  // Hann window to minimize spectral leakage
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    re[i] = signal[i]! * w;
  }

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i]!;
      re[i] = re[j]!;
      re[j] = tr;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j]!;
        const uIm = im[i + j]!;
        const vRe = re[i + j + half]! * wRe - im[i + j + half]! * wIm;
        const vIm = re[i + j + half]! * wIm + im[i + j + half]! * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextRe;
      }
    }
  }

  const power = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    power[i] = re[i]! * re[i]! + im[i]! * im[i]!;
  }
  return power;
}

/**
 * Estimates average spectral slope (dB/octave) across [200 Hz .. 6400 Hz] using Welch averaging.
 */
function measureSpectralSlopeDbPerOct(samples: Float32Array, sampleRate: number): number {
  const fftSize = 4096;
  const hop = 2048;
  const accum = new Float64Array(fftSize / 2);
  let frames = 0;

  for (let offset = 0; offset + fftSize <= samples.length; offset += hop) {
    const magSq = fftMagnitudeSq(samples.subarray(offset, offset + fftSize));
    for (let k = 0; k < accum.length; k++) {
      accum[k] = accum[k]! + magSq[k]!;
    }
    frames += 1;
  }

  // Average power in octave bands: 200-400, 400-800, 800-1600, 1600-3200, 3200-6400 Hz
  const edges = [200, 400, 800, 1600, 3200, 6400];
  const binHz = sampleRate / fftSize;
  const bandDb: number[] = [];

  for (let b = 0; b < edges.length - 1; b++) {
    const kStart = Math.max(1, Math.floor(edges[b]! / binHz));
    const kEnd = Math.min(accum.length - 1, Math.floor(edges[b + 1]! / binHz));
    let sum = 0;
    let count = 0;
    for (let k = kStart; k <= kEnd; k++) {
      sum += accum[k]! / frames;
      count += 1;
    }
    const meanPowerPerBin = sum / Math.max(1, count);
    bandDb.push(10 * Math.log10(Math.max(meanPowerPerBin, 1e-20)));
  }

  // Linear regression of bandDb vs octave index [0..N-1]
  const m = bandDb.length;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < m; i++) {
    sumX += i;
    sumY += bandDb[i]!;
    sumXY += i * bandDb[i]!;
    sumXX += i * i;
  }
  return (m * sumXY - sumX * sumY) / (m * sumXX - sumX * sumX);
}

describe("PRNG & Channel Seeding", () => {
  it("produces deterministic samples in [-1, 1)", () => {
    const a = createPrng(123456);
    const b = createPrng(123456);
    for (let i = 0; i < 500; i++) {
      const va = a();
      const vb = b();
      expect(va).toBe(vb);
      expect(va).toBeGreaterThanOrEqual(-1);
      expect(va).toBeLessThan(1);
    }
  });

  it("derives distinct decorrelated seeds per channel", () => {
    const s0 = deriveChannelSeed(NOISE_PRESETS.pink.seed, 0);
    const s1 = deriveChannelSeed(NOISE_PRESETS.pink.seed, 1);
    expect(s0).not.toBe(s1);
  });
});

describe("DSP Noise Synthesis, Loudness Matching & Spectral Slopes", () => {
  const sampleRate = 48_000;
  const durationSec = 4; // Fast in unit tests while still covering warm-up + crossfade + Welch FFT

  const generatedPure: Record<NoiseColor, ReturnType<typeof generateNoiseChannels>> = {
    white: generateNoiseChannels({ color: "white", spectralProfile: "pure", sampleRate, channels: 2, durationSec }),
    pink: generateNoiseChannels({ color: "pink", spectralProfile: "pure", sampleRate, channels: 2, durationSec }),
    brown: generateNoiseChannels({ color: "brown", spectralProfile: "pure", sampleRate, channels: 2, durationSec }),
  };

  const generatedSleep: Record<NoiseColor, ReturnType<typeof generateNoiseChannels>> = {
    white: generateNoiseChannels({ color: "white", spectralProfile: "sleep", sampleRate, channels: 2, durationSec }),
    pink: generateNoiseChannels({ color: "pink", spectralProfile: "sleep", sampleRate, channels: 2, durationSec }),
    brown: generateNoiseChannels({ color: "brown", spectralProfile: "sleep", sampleRate, channels: 2, durationSec }),
  };

  it("matches expected spectral slopes in pure profile: White ~0, Pink ~-3, Brown ~-6 dB/octave", () => {
    const whiteSlope = measureSpectralSlopeDbPerOct(generatedPure.white.channels[0]!, sampleRate);
    const pinkSlope = measureSpectralSlopeDbPerOct(generatedPure.pink.channels[0]!, sampleRate);
    const brownSlope = measureSpectralSlopeDbPerOct(generatedPure.brown.channels[0]!, sampleRate);

    expect(whiteSlope).toBeGreaterThan(-0.8);
    expect(whiteSlope).toBeLessThan(0.8);

    expect(pinkSlope).toBeGreaterThan(-3.9);
    expect(pinkSlope).toBeLessThan(-2.1);

    expect(brownSlope).toBeGreaterThan(-6.9);
    expect(brownSlope).toBeLessThan(-5.1);
  });

  it("preserves core spectral identity while applying sleep comfort HPF/LPF in sleep profile", () => {
    expect(generatedSleep.white.stats.highPassHz).toBe(30);
    expect(generatedSleep.white.stats.lowPassHz).toBe(8_000);
    expect(generatedSleep.pink.stats.highPassHz).toBe(30);
    expect(generatedSleep.pink.stats.lowPassHz).toBe(13_000);
    expect(generatedSleep.brown.stats.highPassHz).toBe(40);
    expect(generatedSleep.brown.stats.lowPassHz).toBe(8_000);

    // Even sleep-tuned White (8 kHz LPF) stays flat in core 200-3200 Hz band
    const whiteSleepSlope = measureSpectralSlopeDbPerOct(generatedSleep.white.channels[0]!, sampleRate);
    const pinkSleepSlope = measureSpectralSlopeDbPerOct(generatedSleep.pink.channels[0]!, sampleRate);
    const brownSleepSlope = measureSpectralSlopeDbPerOct(generatedSleep.brown.channels[0]!, sampleRate);

    expect(whiteSleepSlope).toBeGreaterThan(-1.5);
    expect(whiteSleepSlope).toBeLessThan(0.8);
    expect(pinkSleepSlope).toBeGreaterThan(-4.1);
    expect(pinkSleepSlope).toBeLessThan(-2.0);
    expect(brownSleepSlope).toBeGreaterThan(-7.2);
    expect(brownSleepSlope).toBeLessThan(-5.0);
  });

  it("removes DC offset, enforces peak <= -1 dBFS, and matches K-weighted loudness across colors", () => {
    const lufsValues: number[] = [];

    for (const color of ["white", "pink", "brown"] as const) {
      const { channels, stats } = generatedPure[color];
      expect(Math.abs(stats.dcOffset)).toBeLessThan(1e-4);
      expect(stats.peakDbfs).toBeLessThanOrEqual(PEAK_CEILING_DBFS + 0.05);

      const measured = measureKWeightedLufs(channels, sampleRate);
      expect(measured).toBeCloseTo(stats.kWeightedLufs, 1);
      lufsValues.push(measured);

      // Sleep profile also respects DC & peak ceiling
      expect(Math.abs(generatedSleep[color].stats.dcOffset)).toBeLessThan(1e-4);
      expect(generatedSleep[color].stats.peakDbfs).toBeLessThanOrEqual(PEAK_CEILING_DBFS + 0.05);
    }

    // In pure profile all three colors hit -22 LUFS within ±0.5 dB
    const spread = Math.max(...lufsValues) - Math.min(...lufsValues);
    expect(spread).toBeLessThanOrEqual(0.5);
  });

  it("shapes focus-speech profile with 110 Hz HPF and 5 kHz LPF without clipping or DC", () => {
    const focusSpeech = generateNoiseChannels({
      color: "pink",
      spectralProfile: "focus-speech",
      sampleRate,
      channels: 2,
      durationSec,
    });

    expect(focusSpeech.stats.highPassHz).toBe(110);
    expect(focusSpeech.stats.lowPassHz).toBe(5_000);
    expect(Math.abs(focusSpeech.stats.dcOffset)).toBeLessThan(1e-4);
    expect(focusSpeech.stats.peakDbfs).toBeLessThanOrEqual(PEAK_CEILING_DBFS + 0.05);
    expect(focusSpeech.stats.kWeightedLufs).toBeCloseTo(-22, 1);

    // Verify 110 Hz HPF + 5 kHz LPF genuinely roll off both extremes compared to pure pink
    const purePower = fftMagnitudeSq(generatedPure.pink.channels[0]!.subarray(0, 4096));
    const focusPower = fftMagnitudeSq(focusSpeech.channels[0]!.subarray(0, 4096));
    const binHz = sampleRate / 4096;

    const bandMean = (arr: Float64Array, loHz: number, hiHz: number) => {
      const a = Math.max(1, Math.floor(loHz / binHz));
      const b = Math.min(arr.length - 1, Math.floor(hiHz / binHz));
      let s = 0;
      for (let i = a; i <= b; i++) s += arr[i]!;
      return s / Math.max(1, b - a + 1);
    };

    // High-frequency hiss (>9 kHz) relative to speech band (500-2000 Hz) must be strongly attenuated
    const pureHighRatio = bandMean(purePower, 9_000, 18_000) / bandMean(purePower, 500, 2_000);
    const focusHighRatio = bandMean(focusPower, 9_000, 18_000) / bandMean(focusPower, 500, 2_000);
    expect(focusHighRatio).toBeLessThan(pureHighRatio * 0.15);
  });

  it("produces seamless loop wrap without anomalous click spikes", () => {
    for (const color of ["white", "pink", "brown"] as const) {
      for (const dataset of [generatedPure[color], generatedSleep[color]]) {
        const { stats } = dataset;
        expect(stats.seamDeltaMax).toBeLessThanOrEqual(stats.internalDeltaP99 * 2.5);
      }
    }
  });

  it("generates decorrelated stereo channels", () => {
    const [left, right] = generatedSleep.pink.channels;
    let dot = 0;
    let normL = 0;
    let normR = 0;
    for (let i = 0; i < left!.length; i++) {
      const l = left![i]!;
      const r = right![i]!;
      dot += l * r;
      normL += l * l;
      normR += r * r;
    }
    const corr = Math.abs(dot / Math.sqrt(normL * normR));
    expect(corr).toBeLessThan(0.05);
  });

  it("creates a smooth dB-linear fade-out tail (including compact 16 kHz mono mode) ending at silence", () => {
    const fade = generateFadeOutChannels(generatedSleep.brown.channels, 2, sampleRate, {
      targetSampleRate: 16_000,
      forceMono: true,
      initialGainDb: -4,
    });
    expect(fade.length).toBe(1);
    expect(fade[0]!.length).toBe(2 * 16_000);

    const headRms = Math.sqrt(
      fade[0]!.subarray(0, 2048).reduce((acc, v) => acc + v * v, 0) / 2048
    );
    const tailRms = Math.sqrt(
      fade[0]!.subarray(fade[0]!.length - 2048).reduce((acc, v) => acc + v * v, 0) / 2048
    );
    expect(headRms).toBeGreaterThan(tailRms * 10);
    expect(Math.abs(fade[0]![fade[0]!.length - 1]!)).toBeLessThan(1e-6);
  });
});

describe("WAV PCM16 Encoding & Portable Asset Generation", () => {
  it("encodes valid 44-byte RIFF/WAVE PCM16 header with exact byte size", () => {
    const ch0 = new Float32Array([0, 0.5, -0.5, 1, -1]);
    const ch1 = new Float32Array([0.25, -0.25, 0, 0.5, -0.5]);
    const pcm = floatToInt16Interleaved([ch0, ch1]);
    const wav = encodePcm16ToWav(pcm, 48_000, 2);

    expect(wav.byteLength).toBe(44 + pcm.byteLength);
    const header = parseWavHeader(wav);
    expect(header.riffId).toBe("RIFF");
    expect(header.waveId).toBe("WAVE");
    expect(header.audioFormat).toBe(1);
    expect(header.channels).toBe(2);
    expect(header.sampleRate).toBe(48_000);
    expect(header.bitsPerSample).toBe(16);
    expect(header.dataSize).toBe(pcm.byteLength);
  });

  it("generates complete portable asset with loopWav, fadeWav, and raw Int16 PCM", () => {
    const asset = generateNoiseAsset({
      color: "pink",
      sampleRate: 24_000,
      channels: 1,
      loopDurationSec: 2,
      fadeDurationSec: 1,
    });

    expect(asset.color).toBe("pink");
    expect(asset.channels).toBe(1);
    expect(asset.loopPcm.length).toBe(2 * 24_000);
    expect(parseWavHeader(asset.loopWav).dataSize).toBe(2 * 24_000 * 2);
    expect(parseWavHeader(asset.fadeWav).dataSize).toBe(1 * 24_000 * 2);
  });

  it("bakes loopGainDb (-4 dB) cleanly and renders a valid equal-power crossfade bridge WAV", () => {
    const pink = generateNoiseAsset({
      color: "pink",
      sampleRate: 48_000,
      channels: 2,
      loopDurationSec: 2,
      fadeDurationSec: 1,
    });
    const brownBase = generateNoiseAsset({
      color: "brown",
      sampleRate: 48_000,
      channels: 2,
      loopDurationSec: 2,
      fadeDurationSec: 1,
    });
    const brownAttenuated = generateNoiseAsset({
      color: "brown",
      sampleRate: 48_000,
      channels: 2,
      loopDurationSec: 2,
      loopGainDb: -4,
      fadeDurationSec: 1,
    });

    expect(brownAttenuated.stats.kWeightedLufs).toBeCloseTo(brownBase.stats.kWeightedLufs - 4, 1);

    const bridgeWav = generateCrossfadeBridgeWav({
      primaryPcm: pink.loopPcm,
      secondaryPcm: brownAttenuated.loopPcm,
      sourceSampleRate: 48_000,
      channels: 2,
      durationSec: 3,
      targetSampleRate: 16_000,
    });
    const header = parseWavHeader(bridgeWav);
    expect(header.riffId).toBe("RIFF");
    expect(header.sampleRate).toBe(16_000);
    expect(header.channels).toBe(2);
    expect(header.dataSize).toBe(3 * 16_000 * 2 * 2);
  });
});
