/**
 * Shared pure DSP building blocks: RBJ Butterworth biquads, equal-power loop folding,
 * DC removal and circular (wrap-around) filtering for already-seamless loops.
 */

export interface BiquadState {
  readonly b0: number;
  readonly b1: number;
  readonly b2: number;
  readonly a1: number;
  readonly a2: number;
  z1: number;
  z2: number;
}

export function createButterworth2ndOrder(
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
  const k = type === "lowpass" ? 1 - cosW : 1 + cosW;
  const sign = type === "lowpass" ? 1 : -1;

  return {
    b0: (k * 0.5) / a0,
    b1: (sign * k) / a0,
    b2: (k * 0.5) / a0,
    a1: (-2 * cosW) / a0,
    a2: (1 - alpha) / a0,
    z1: 0,
    z2: 0,
  };
}

/** RBJ shelving biquad (shelf slope S = 1). */
export function createShelf(
  type: "lowshelf" | "highshelf",
  freqHz: number,
  gainDb: number,
  sampleRate: number
): BiquadState {
  const A = Math.pow(10, gainDb / 40);
  const w = (2 * Math.PI * Math.min(freqHz, sampleRate * 0.45)) / sampleRate;
  const cosW = Math.cos(w);
  const k = Math.sqrt(A) * Math.sin(w) * Math.SQRT2; // 2*sqrt(A)*alpha, alpha = sin(w)/sqrt(2)
  const s = type === "lowshelf" ? 1 : -1;
  const a0 = A + 1 + s * (A - 1) * cosW + k;
  return {
    b0: (A * (A + 1 - s * (A - 1) * cosW + k)) / a0,
    b1: (s * 2 * A * (A - 1 - s * (A + 1) * cosW)) / a0,
    b2: (A * (A + 1 - s * (A - 1) * cosW - k)) / a0,
    a1: (-s * 2 * (A - 1 + s * (A + 1) * cosW)) / a0,
    a2: (A + 1 + s * (A - 1) * cosW - k) / a0,
    z1: 0,
    z2: 0,
  };
}

/**
 * Continuous spectral tilt (|H| ~ f^-beta, beta = dB/oct / 6.02) as a cascade of first-order
 * pole/zero sections spaced geometrically, digitized by matched-z so zeros above Nyquist stay
 * smooth. Poles 5 Hz .. 20.48 kHz, 2 octaves apart: ripple ~ +-0.014 dB at beta 0.5, exactly 0
 * at beta 0 (flat) and 1 (1-pole brown). One state per section (transposed direct form II).
 */
export interface TiltCascade {
  readonly b0: Float64Array;
  readonly b1: Float64Array;
  readonly ap: Float64Array;
  readonly s: Float64Array;
}

const TILT_F_LO_HZ = 5;
const TILT_RATIO = 4;
const TILT_SECTIONS = 7;

export function createTiltCascade(dbPerOct: number, sampleRate: number): TiltCascade {
  const beta = Math.max(0, Math.min(1, dbPerOct / (20 * Math.log10(2))));
  const c: TiltCascade = {
    b0: new Float64Array(TILT_SECTIONS),
    b1: new Float64Array(TILT_SECTIONS),
    ap: new Float64Array(TILT_SECTIONS),
    s: new Float64Array(TILT_SECTIONS),
  };
  for (let k = 0; k < TILT_SECTIONS; k++) {
    const p = TILT_F_LO_HZ * Math.pow(TILT_RATIO, k);
    const ap = Math.exp((-2 * Math.PI * p) / sampleRate);
    const az = Math.exp((-2 * Math.PI * p * Math.pow(TILT_RATIO, beta)) / sampleRate);
    const g = (1 + ap) / (1 + az); // unity gain at Nyquist
    c.b0[k] = g;
    c.b1[k] = -g * az;
    c.ap[k] = ap;
  }
  return c;
}

export function processTilt(c: TiltCascade, x: number): number {
  for (let k = 0; k < TILT_SECTIONS; k++) {
    const y = c.b0[k]! * x + c.s[k]!;
    c.s[k] = c.b1[k]! * x + c.ap[k]! * y;
    x = y;
  }
  return x;
}

export function processBiquad(st: BiquadState, x: number): number {
  const y = st.b0 * x + st.z1;
  st.z1 = st.b1 * x - st.a1 * y + st.z2;
  st.z2 = st.b2 * x - st.a2 * y;
  return y;
}

/**
 * Equal-power (cos/sin) overlap crossfade folding [N .. N+F) into [0 .. F).
 * Preserves constant RMS power for uncorrelated noise across the loop boundary.
 */
export function foldSeamlessLoop(
  raw: Float32Array,
  targetFrames: number,
  fadeFrames: number
): Float32Array {
  const out = new Float32Array(targetFrames);
  const f = Math.min(fadeFrames, Math.floor(targetFrames / 4));
  const halfPi = Math.PI * 0.5;

  for (let i = 0; i < f; i++) {
    const t = i / f;
    out[i] = raw[i]! * Math.sin(halfPi * t) + raw[targetFrames + i]! * Math.cos(halfPi * t);
  }

  out.set(raw.subarray(f, targetFrames), f);
  return out;
}

export function removeDcOffset(buf: Float32Array): void {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i]!;
  const mean = buf.length > 0 ? sum / buf.length : 0;
  for (let i = 0; i < buf.length; i++) buf[i] = buf[i]! - mean;
}

/**
 * Filters a seamless loop IN PLACE as if it repeated forever: the filter state is first
 * warmed on the loop's own tail, so output[0] continues output[N-1] without a seam.
 * Valid whenever the filters' impulse response decays well within `warmFrames`.
 */
export function filterCircular(
  buf: Float32Array,
  filters: readonly BiquadState[],
  warmFrames: number
): void {
  if (filters.length === 0 || buf.length === 0) return;
  const n = buf.length;
  const warm = Math.min(n, Math.max(1, warmFrames));
  for (let i = n - warm; i < n; i++) {
    let x = buf[i]!;
    for (const f of filters) x = processBiquad(f, x);
  }
  for (let i = 0; i < n; i++) {
    let x = buf[i]!;
    for (const f of filters) x = processBiquad(f, x);
    buf[i] = x;
  }
}

export function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i]! * buf[i]!;
  return Math.sqrt(sum / Math.max(1, buf.length));
}
