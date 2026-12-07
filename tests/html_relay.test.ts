import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HtmlAudioEngine, HTML_RELAY_FADE_SEC } from "../src/audio/HtmlAudioEngine.ts";
import { applyRelayFades, generateNoiseAsset } from "../src/core/dsp/generateAsset.ts";
import { TelemetryCollector } from "../src/core/telemetry/collector.ts";
import type { GeneratedNoiseAsset } from "../src/core/types.ts";

describe("relay fades (gapless <audio> looping)", () => {
  it("keeps constant power across the overlap, even with start jitter", () => {
    const asset = generateNoiseAsset({ color: "brown", channels: 1, loopDurationSec: 30 });
    const sr = asset.sampleRate;
    const F = 4 * sr;
    const faded = applyRelayFades(asset.loopPcm, 1, F);
    const n = faded.length;
    const power = (a: ArrayLike<number>) => {
      let s = 0;
      for (let i = 0; i < a.length; i++) s += a[i]! * a[i]!;
      return s / a.length;
    };
    const body = power(faded.subarray(F, n - F));
    for (const jitterSec of [0, 0.25, -0.25, 0.5]) {
      const j = Math.round(jitterSec * sr);
      // B starts j frames late (negative = early) relative to the ideal overlap point.
      const mix = new Float64Array(F);
      for (let t = 0; t < F; t++) {
        const a = faded[n - F + t]!;
        const bi = t - j;
        const b = bi >= 0 && bi < n ? faded[bi]! : 0;
        mix[t] = a + b;
      }
      // Theory: a 0.5 s late start dips at most 1 - sin(11.25 deg) = -0.94 dB; 0.5 s windows of
      // brown noise add ~+-0.4 dB of measurement spread.
      for (let w = 0; w + sr / 2 <= F; w += sr / 2) {
        const db = 10 * Math.log10(power(mix.subarray(w, w + sr / 2)) / body);
        expect(Math.abs(db)).toBeLessThan(jitterSec === 0 ? 0.6 : 1.5);
      }
    }
  });

  it("bakes fades only into loopWav; loopPcm stays the plain loop for bridges/WebAudio", () => {
    const plain = generateNoiseAsset({ color: "pink", channels: 1, loopDurationSec: 20 });
    const relay = generateNoiseAsset({ color: "pink", channels: 1, loopDurationSec: 20, relayFadeSec: 4 });
    expect(relay.relayFadeSec).toBe(4);
    expect(plain.relayFadeSec).toBeUndefined();
    expect(relay.loopPcm).toEqual(plain.loopPcm);
    const head = new Int16Array(relay.loopWav, 44, 10);
    expect(head[0]).toBe(0); // sin(0) fade-in
    expect(relay.loopWav.byteLength).toBe(plain.loopWav.byteLength);
  });
});

// --- Minimal <audio> fake to drive the engine's relay state machine in Node -------------------

class FakeAudio {
  src = "";
  loop = false;
  preload = "";
  volume = 1;
  muted = false;
  paused = true;
  ended = false;
  currentTime = 0;
  duration = 30;
  readyState = 4;
  error = null;
  playCalls = 0;
  private listeners = new Map<string, Array<() => void>>();
  setAttribute() {}
  getAttribute(name: string) {
    return name === "src" ? this.src || null : null;
  }
  removeAttribute() {
    this.src = "";
  }
  load() {}
  addEventListener(type: string, fn: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  emit(type: string) {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
  async play() {
    this.playCalls += 1;
    this.paused = false;
    this.ended = false;
    this.emit("playing");
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.emit("pause");
  }
  /** Advance playback by `sec`, firing timeupdate (and ended at the end). */
  tick(sec: number) {
    if (this.paused) return;
    this.currentTime = Math.min(this.duration, this.currentTime + sec);
    this.emit("timeupdate");
    if (this.currentTime >= this.duration) {
      this.paused = true;
      this.ended = true;
      this.emit("pause");
      this.emit("ended");
    }
  }
}

describe("HtmlAudioEngine relay", () => {
  let created: FakeAudio[];
  beforeEach(() => {
    created = [];
    vi.stubGlobal("document", {
      createElement: () => {
        const el = new FakeAudio();
        created.push(el);
        return el;
      },
    });
    let n = 0;
    vi.stubGlobal("URL", { createObjectURL: () => `blob:fake/${++n}`, revokeObjectURL: () => {} });
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const asset = (relay: number): GeneratedNoiseAsset =>
    ({
      color: "pink",
      spectralProfile: "sleep",
      sampleRate: 48_000,
      channels: 2,
      loopDurationSec: 30,
      fadeDurationSec: 20,
      loopWav: new ArrayBuffer(8),
      fadeWav: new ArrayBuffer(8),
      loopPcm: new Int16Array(8),
      stats: {} as GeneratedNoiseAsset["stats"],
      ...(relay ? { relayFadeSec: relay } : {}),
    }) as GeneratedNoiseAsset;

  function setup() {
    const callbacks = { onHeartbeat: vi.fn(), onEnded: vi.fn(), onError: vi.fn(), onExternalPause: vi.fn() };
    const engine = new HtmlAudioEngine(callbacks, new TelemetryCollector(500, 0));
    return { engine, callbacks, playing: () => created.filter((e) => !e.paused) };
  }

  it("starts the partner relayFadeSec before the end and never uses native loop", async () => {
    const { engine, callbacks } = setup();
    await engine.loadAsset(asset(HTML_RELAY_FADE_SEC));
    await engine.play();
    await vi.runAllTimersAsync(); // pool unlock
    const lead = created[0]!;
    expect(lead.loop).toBe(false);

    // Advance to 0.5 s before the overlap point: the relay timer is armed, not fired yet.
    while (lead.currentTime < 30 - HTML_RELAY_FADE_SEC - 0.5) lead.tick(0.25);
    expect(created.filter((e) => !e.paused)).toEqual([lead]);
    await vi.advanceTimersByTimeAsync(600);

    const playingNow = created.filter((e) => !e.paused);
    expect(playingNow).toHaveLength(2); // overlap: old tail + new head
    const partner = playingNow.find((e) => e !== lead)!;
    expect(partner.src).toBe(lead.src);
    expect(partner.currentTime).toBe(0);

    // Old lead finishes its tail silently: no onEnded, partner keeps going.
    while (!lead.ended) lead.tick(0.25);
    expect(callbacks.onEnded).not.toHaveBeenCalled();
    expect(partner.paused).toBe(false);
    expect(engine.getDiagnostics().relayCount).toBe(1);

    // Relays keep alternating.
    while (engine.getDiagnostics().relayCount === 1) {
      partner.tick(0.25);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(engine.getDiagnostics().relayCount).toBe(2);
  });

  it("recovers when the lead ends before the relay window (throttled events)", async () => {
    const { engine, callbacks } = setup();
    await engine.loadAsset(asset(HTML_RELAY_FADE_SEC));
    await engine.play();
    await vi.runAllTimersAsync();
    const lead = created[0]!;
    lead.tick(31); // one giant jump straight past the end
    await vi.advanceTimersByTimeAsync(0);
    expect(callbacks.onEnded).not.toHaveBeenCalled();
    expect(created.filter((e) => !e.paused && e !== lead)).toHaveLength(1);
  });

  it("assets without relay fades keep the native loop", async () => {
    const { engine } = setup();
    await engine.loadAsset(asset(0));
    expect(created[0]!.loop).toBe(true);
  });

  it("prime() unlocks every element synchronously inside the tap, once", async () => {
    const { engine } = setup();
    engine.prime(); // controller calls this before awaiting asset generation
    expect(created.every((e) => e.playCalls === 1)).toBe(true); // all three, synchronously
    await engine.loadAsset(asset(HTML_RELAY_FADE_SEC));
    await engine.play();
    await vi.runAllTimersAsync();
    engine.prime();
    expect(created[0]!.playCalls).toBe(2); // lead: prime + real play
    expect(created.slice(1).every((e) => e.playCalls === 1 && e.paused)).toBe(true);
  });

  it("pre-stages the partner on the same loop so the relay is a bare play()", async () => {
    const { engine } = setup();
    engine.prime();
    await engine.loadAsset(asset(HTML_RELAY_FADE_SEC));
    await engine.play();
    await vi.runAllTimersAsync();
    const lead = created[0]!;
    const partners = created.filter((e) => e !== lead && e.src === lead.src);
    expect(partners.length).toBeGreaterThanOrEqual(1);
    expect(partners.every((e) => e.paused && e.currentTime === 0)).toBe(true);
  });

  it("pause stops every element including an overlapping tail", async () => {
    const { engine, playing } = setup();
    await engine.loadAsset(asset(HTML_RELAY_FADE_SEC));
    await engine.play();
    await vi.runAllTimersAsync();
    const lead = created[0]!;
    while (playing().length < 2) {
      lead.tick(0.25);
      await vi.advanceTimersByTimeAsync(0);
    }
    engine.pause();
    expect(playing()).toHaveLength(0);
  });
});
