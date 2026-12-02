/**
 * ITU-R BS.1770-4 K-Weighting loudness measurement & waveform diagnostics.
 * Dynamically computes bilinear-transform biquad coefficients for any sample rate
 * (44.1 kHz, 48 kHz, etc.) so perceptual loudness matching stays accurate across devices.
 */

interface BiquadCoeffs {
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly a1: number;
  readonly a2: number;
}

/**
 * Stage 1: Acoustic head-effect high-shelf pre-filter (+3.9998 dB @ ~1681.97 Hz, Q ≈ 0.707175).
 */
function designPreFilterShelf(sampleRate: number): BiquadCoeffs {
  const f0 = 1681.974450955533;
  const dbGain = 3.999843853973347;
  const q = 0.7071752369554196;

  const k = Math.tan((Math.PI * f0) / sampleRate);
  const vh = Math.pow(10, dbGain / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  const a0 = 1 + k / q + k * k;

  return {
    b0: (vh + (vb * k) / q + k * k) / a0,
    b1: (2 * (k * k - vh)) / a0,
    b2: (vh - (vb * k) / q + k * k) / a0,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / q + k * k) / a0,
  };
}

/**
 * Stage 2: Revised Low-frequency B-curve (RLB) 2nd-order high-pass filter (~38.135 Hz, Q ≈ 0.5003).
 */
function designRlbHighPass(sampleRate: number): BiquadCoeffs {
  const f0 = 38.13547087602444;
  const q = 0.5003270373238773;

  const k = Math.tan((Math.PI * f0) / sampleRate);
  const a0 = 1 + k / q + k * k;

  return {
    b0: 1 / a0,
    b1: -2 / a0,
    b2: 1 / a0,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / q + k * k) / a0,
  };
}

function measureChannelKWeightedMeanSquare(samples: Float32Array, sampleRate: number): number {
  const s1 = designPreFilterShelf(sampleRate);
  const s2 = designRlbHighPass(sampleRate);

  let z1_1 = 0;
  let z2_1 = 0;
  let z1_2 = 0;
  let z2_2 = 0;
  let sumSq = 0;

  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]!;
    // Direct Form II Transposed — Stage 1 (high shelf)
    const y1 = s1.b0 * x + z1_1;
    z1_1 = s1.b1 * x - s1.a1 * y1 + z2_1;
    z2_1 = s1.b2 * x - s1.a2 * y1;

    // Direct Form II Transposed — Stage 2 (RLB high-pass)
    const y2 = s2.b0 * y1 + z1_2;
    z1_2 = s2.b1 * y1 - s2.a1 * y2 + z2_2;
    z2_2 = s2.b2 * y1 - s2.a2 * y2;

    sumSq += y2 * y2;
  }

  return samples.length > 0 ? sumSq / samples.length : 0;
}

/**
 * Computes ITU-R BS.1770 integrated K-weighted loudness in LUFS for 1 or 2 channels.
 * Channel weights are 1.0 for L/R (or mono).
 */
export function measureKWeightedLufs(
  channels: readonly Float32Array[],
  sampleRate: number
): number {
  if (channels.length === 0) return -Infinity;
  let meanSqSum = 0;
  for (let c = 0; c < channels.length; c++) {
    meanSqSum += measureChannelKWeightedMeanSquare(channels[c]!, sampleRate);
  }
  if (meanSqSum <= 1e-18) return -120;
  return -0.691 + 10 * Math.log10(meanSqSum);
}

export interface WaveformMetrics {
  readonly peak: number;
  readonly peakDbfs: number;
  readonly rms: number;
  readonly rmsDb: number;
  readonly dcOffset: number;
}

export function computePeakAndRms(channels: readonly Float32Array[]): WaveformMetrics {
  let peak = 0;
  let sumSq = 0;
  let sum = 0;
  let count = 0;

  for (let c = 0; c < channels.length; c++) {
    const buf = channels[c]!;
    for (let i = 0; i < buf.length; i++) {
      const v = buf[i]!;
      const absV = v < 0 ? -v : v;
      if (absV > peak) peak = absV;
      sumSq += v * v;
      sum += v;
    }
    count += buf.length;
  }

  const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
  const dcOffset = count > 0 ? sum / count : 0;
  const peakDbfs = peak > 1e-12 ? 20 * Math.log10(peak) : -120;
  const rmsDb = rms > 1e-12 ? 20 * Math.log10(rms) : -120;

  return { peak, peakDbfs, rms, rmsDb, dcOffset };
}

export interface SeamMetrics {
  readonly seamDeltaMax: number;
  readonly internalDeltaP99: number;
}

/**
 * Measures loop wrap continuity: |buf[0] - buf[N-1]| compared to the 99th-percentile
 * sample-to-sample delta inside the buffer.
 */
export function computeSeamMetrics(channels: readonly Float32Array[]): SeamMetrics {
  let seamDeltaMax = 0;
  const sampleDeltas: number[] = [];

  for (let c = 0; c < channels.length; c++) {
    const buf = channels[c]!;
    if (buf.length < 2) continue;
    const seamDelta = Math.abs(buf[0]! - buf[buf.length - 1]!);
    if (seamDelta > seamDeltaMax) seamDeltaMax = seamDelta;

    const stride = Math.max(1, Math.floor(buf.length / 4096));
    for (let i = 1; i < buf.length; i += stride) {
      sampleDeltas.push(Math.abs(buf[i]! - buf[i - 1]!));
    }
  }

  sampleDeltas.sort((a, b) => a - b);
  const p99Index =
    sampleDeltas.length > 0 ? Math.min(sampleDeltas.length - 1, Math.floor(sampleDeltas.length * 0.99)) : 0;
  const internalDeltaP99 = sampleDeltas[p99Index] ?? 0;

  return { seamDeltaMax, internalDeltaP99 };
}
