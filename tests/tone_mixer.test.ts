import { describe, expect, it } from "vitest";
import { createButterworth2ndOrder, processBiquad, rms } from "../src/core/dsp/filters.ts";
import { generateNoiseAsset } from "../src/core/dsp/generateAsset.ts";
import { generateNoiseChannels } from "../src/core/dsp/noiseGenerator.ts";
import { sanitizeLayer, sanitizeTone, shapeKey } from "../src/core/dsp/presets.ts";
import { parseLaunchParams } from "../src/core/state/launchParams.ts";
import type { NoiseColor, ToneShape } from "../src/core/types.ts";

const SR = 48_000;

/** Power (dB) of an approximate octave band around `center` (4th-order skirts). */
function bandDb(buf: Float32Array, center: number): number {
  const fs = [
    createButterworth2ndOrder("highpass", center / Math.SQRT2, SR),
    createButterworth2ndOrder("highpass", center / Math.SQRT2, SR),
    createButterworth2ndOrder("lowpass", center * Math.SQRT2, SR),
    createButterworth2ndOrder("lowpass", center * Math.SQRT2, SR),
  ];
  const out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i]!;
    for (const f of fs) x = processBiquad(f, x);
    out[i] = x;
  }
  return 20 * Math.log10(rms(out.subarray(SR)));
}

/**
 * Spectral slope (dB/octave, downward) between 250 Hz and 2 kHz. Octave-band power of white
 * noise rises 3 dB/octave (bands double in width), hence the +3.
 */
function slope(buf: Float32Array): number {
  return (bandDb(buf, 250) - bandDb(buf, 2000)) / 3 + 3;
}

function render(color: NoiseColor, tone?: ToneShape): Float32Array {
  return generateNoiseChannels({
    color,
    spectralProfile: "pure",
    sampleRate: SR,
    channels: 1,
    durationSec: 6,
    tone,
  }).channels[0]!;
}

const tilt = (t: number, bassDb = 0, trebleDb = 0): ToneShape => ({ tiltDbPerOct: t, bassDb, trebleDb });

describe("continuous spectral tilt", () => {
  it("matches the requested slope across the range", () => {
    for (const t of [0.5, 1.5, 2.5, 3, 4.5, 6]) {
      expect(Math.abs(slope(render("pink", tilt(t))) - t)).toBeLessThan(0.3);
    }
  });

  it("anchors agree with the preset colors", () => {
    expect(Math.abs(slope(render("pink", tilt(3))) - slope(render("pink")))).toBeLessThan(0.6);
    expect(Math.abs(slope(render("white", tilt(0))) - slope(render("white")))).toBeLessThan(0.3);
  });

  it("bass/treble shelves move the band balance by about their gain", () => {
    const base = render("pink", tilt(3));
    const shaped = render("pink", tilt(3, 6, -6));
    const lowGain = bandDb(shaped, 63) - bandDb(base, 63);
    const highGain = bandDb(shaped, 8000) - bandDb(base, 8000);
    // Shelves are relative to each other after loudness normalization.
    expect(lowGain - highGain).toBeGreaterThan(9);
    expect(lowGain - highGain).toBeLessThan(13);
  });

  it("stays seamless, normalized and below the peak ceiling", () => {
    const { stats } = generateNoiseChannels({ color: "brown", tone: tilt(4.5, 3, -3), channels: 2 });
    expect(stats.durationSec).toBe(60);
    expect(stats.peakDbfs).toBeLessThanOrEqual(-0.99);
    expect(Math.abs(stats.kWeightedLufs - (-22 + 0.75))).toBeLessThan(0.3);
    expect(stats.seamDeltaMax).toBeLessThan(stats.internalDeltaP99 * 1.5);
    expect(stats.tone?.tiltDbPerOct).toBe(4.5);
  });
});

describe("two-layer mixer", () => {
  it("mixes with a texture at the texture's rate and length, seamlessly", () => {
    const asset = generateNoiseAsset({
      color: "brown",
      channels: 1,
      layer: { source: "rain", share: 0.3 },
    });
    expect(asset.sampleRate).toBe(32_000);
    expect(asset.loopDurationSec).toBe(120);
    expect(asset.stats.layer).toEqual({ source: "rain", share: 0.3 });
    expect(asset.stats.peakDbfs).toBeLessThanOrEqual(-0.99);
    expect(asset.stats.seamDeltaMax).toBeLessThan(asset.stats.internalDeltaP99 * 1.5);
  });

  it("the share moves the spectral balance toward the layer", () => {
    const mix = (share: number) =>
      generateNoiseChannels({
        color: "brown",
        spectralProfile: "pure",
        sampleRate: SR,
        channels: 1,
        durationSec: 6,
        layer: { source: "white", share },
      }).channels[0]!;
    const s10 = slope(mix(0.1));
    const s70 = slope(mix(0.7));
    expect(s10).toBeGreaterThan(s70 + 1);
  });

  it("ignores a layer equal to the primary sound", () => {
    const { stats } = generateNoiseChannels({ color: "pink", channels: 1, durationSec: 2, layer: { source: "pink", share: 0.5 } });
    expect(stats.layer).toBeUndefined();
  });
});

describe("tone / layer sanitizing and cache keys", () => {
  it("clamps and snaps untrusted values", () => {
    expect(sanitizeTone({ tiltDbPerOct: 9, bassDb: -20, trebleDb: 1.26 })).toEqual({
      tiltDbPerOct: 6,
      bassDb: -6,
      trebleDb: 1.5,
    });
    expect(sanitizeTone({ tiltDbPerOct: "x" })).toEqual({ tiltDbPerOct: null, bassDb: 0, trebleDb: 0 });
    expect(sanitizeTone(null)).toBeNull();
    expect(sanitizeLayer({ source: "rain", share: 2 })).toEqual({ source: "rain", share: 0.95 });
    expect(sanitizeLayer({ source: "lava", share: 0.5 })).toBeNull();
  });

  it("neutral shape adds nothing to cache keys", () => {
    expect(shapeKey({ tiltDbPerOct: null, bassDb: 0, trebleDb: 0 }, null)).toBe("");
    expect(shapeKey(tilt(2.5), { source: "rain", share: 0.3 })).toBe(":t2.5b0h0:Lrain@0.3");
  });
});

describe("launch params (PWA shortcuts / deep links)", () => {
  it("parses valid intents", () => {
    expect(parseLaunchParams("?mode=sleep&min=45")).toEqual({ mode: "auto-sleep", sleepMinutes: 45 });
    expect(parseLaunchParams("?mode=focus&preset=50-10")).toEqual({ mode: "focus", focusPreset: "50-10" });
    expect(parseLaunchParams("?mode=manual&sound=rain")).toEqual({ mode: "manual", sound: "rain" });
  });

  it("drops invalid values but keeps the mode, and ignores unknown modes", () => {
    expect(parseLaunchParams("?mode=sleep&min=17")).toEqual({ mode: "auto-sleep" });
    expect(parseLaunchParams("?mode=focus&preset=99")).toEqual({ mode: "focus" });
    expect(parseLaunchParams("?mode=party")).toBeNull();
    expect(parseLaunchParams("?debug=1")).toBeNull();
  });
});
