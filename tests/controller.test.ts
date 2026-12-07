import { describe, expect, it, vi } from "vitest";
import { BrumaController, type NoiseGeneratorClientPort } from "../src/app.ts";
import type { AudioEnginePort, EngineCallbacks } from "../src/audio/AudioEnginePort.ts";
import { SessionHistory } from "../src/core/telemetry/sessionHistory.ts";
import type {
  ActiveEngineKind,
  EngineDiagnostics,
  GenerateAssetOptions,
  GeneratedNoiseAsset,
} from "../src/core/types.ts";

function createFakeClock(initial = 1_700_000_000_000) {
  let now = initial;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function createFakeAsset(options: GenerateAssetOptions): GeneratedNoiseAsset {
  const ch = options.channels ?? 2;
  return {
    color: options.color,
    spectralProfile: options.spectralProfile ?? "sleep",
    sampleRate: 48_000,
    channels: ch,
    loopDurationSec: 2,
    fadeDurationSec: options.fadeDurationSec ?? 20,
    loopWav: new ArrayBuffer(128),
    fadeWav: new ArrayBuffer(128),
    loopPcm: new Int16Array(64),
    stats: {
      color: options.color,
      spectralProfile: options.spectralProfile ?? "sleep",
      sampleRate: 48_000,
      channels: ch,
      durationSec: 2,
      frameCount: 32,
      generationMs: 1.5,
      byteLength: 128,
      dcOffset: 0,
      rmsDb: -22,
      peakDbfs: -10,
      kWeightedLufs: -22,
      appliedGainDb: 0,
      highPassHz: 30,
      lowPassHz: 13_000,
      seamDeltaMax: 0.01,
      internalDeltaP99: 0.05,
    },
  };
}

function createFakeWorkerClient(): NoiseGeneratorClientPort {
  const keys: string[] = [];
  return {
    isWorkerActive: () => true,
    getCacheKeys: () => [...keys],
    getOrGenerate: vi.fn(async (options: GenerateAssetOptions) => {
      const k = `${options.color}:${options.spectralProfile ?? "sleep"}`;
      if (!keys.includes(k)) keys.push(k);
      return createFakeAsset(options);
    }),
    generateCrossfadeBridge: vi.fn(async () => new ArrayBuffer(256)),
    dispose: vi.fn(),
  };
}

function createMockEngine(kind: ActiveEngineKind, callbacks: EngineCallbacks) {
  let playing = false;
  let fading = false;
  let autoSleepActive = false;
  let volume = 0.45;

  const engine: AudioEnginePort & {
    simulateExternalPause: () => void;
    simulateEnded: () => void;
    playSpy: ReturnType<typeof vi.fn>;
    stopSpy: ReturnType<typeof vi.fn>;
    fadeSpy: ReturnType<typeof vi.fn>;
    startSleepProgramSpy: ReturnType<typeof vi.fn>;
  } = {
    kind,
    playSpy: vi.fn(),
    stopSpy: vi.fn(),
    fadeSpy: vi.fn(),
    startSleepProgramSpy: vi.fn(),
    async loadAsset() {},
    async play() {
      playing = true;
      fading = false;
      engine.playSpy();
    },
    pause() {
      playing = false;
    },
    stop() {
      playing = false;
      fading = false;
      autoSleepActive = false;
      engine.stopSpy();
    },
    setVolume(v: number) {
      volume = v;
    },
    async startFadeOut(remainingMs: number) {
      fading = true;
      engine.fadeSpy(remainingMs);
    },
    async startSleepProgram(_p, _s, _sched, _el, bridgeWav) {
      playing = true;
      autoSleepActive = true;
      engine.startSleepProgramSpy(bridgeWav);
    },
    syncSleepProgram() {},
    getDiagnostics(): EngineDiagnostics {
      return {
        kind,
        isPlaying: playing,
        isFading: fading,
        autoSleepActive,
        autoSleepTier: autoSleepActive
          ? kind === "web-audio"
            ? "web-audio-scheduled"
            : "html-audio-staged"
          : "none",
        volume,
        volumeControllable: true,
        currentTimeSec: 0,
        durationSec: 2,
        readyState: 4,
        loop: true,
        heartbeatCount: 0,
        errorCount: 0,
        lastError: null,
      };
    },
    dispose() {},
    simulateExternalPause() {
      playing = false;
      callbacks.onExternalPause?.();
    },
    simulateEnded() {
      playing = false;
      callbacks.onEnded();
    },
  };

  return engine;
}

describe("BrumaController integration", () => {
  it("syncs OS external audio pause (Bluetooth disconnect / phone call) to Auto Sleep & Focus timers", async () => {
    const clock = createFakeClock();
    let mockEngine!: ReturnType<typeof createMockEngine>;

    const controller = new BrumaController({
      clock,
      skipBrowserPlatform: true,
      workerClient: createFakeWorkerClient(),
      engineFactory: (kind, callbacks) => {
        mockEngine = createMockEngine(kind, callbacks);
        return mockEngine;
      },
    });

    // 1. Start Auto Sleep (45m) and simulate Bluetooth disconnect after 5 min
    await controller.play();
    expect(controller.getState().status).toBe("playing");

    clock.advance(5 * 60_000);
    mockEngine.simulateExternalPause();

    expect(controller.getState().status).toBe("paused");
    expect(controller.getState().sleepProgram.paused).toBe(true);
    expect(controller.getState().sleepProgram.remainingMs).toBe(40 * 60_000);

    // 2. Switch to Focus mode (25/5), start, advance 3 min, simulate external call pause
    await controller.setMode("focus");
    await controller.play();
    expect(controller.getState().status).toBe("playing");

    clock.advance(3 * 60_000);
    mockEngine.simulateExternalPause();
    expect(controller.getState().status).toBe("paused");
    expect(controller.getState().focusSession.paused).toBe(true);
    expect(controller.getState().focusSession.remainingMs).toBe(22 * 60_000);
  });

  it("handles Focus Mode fade -> break -> awaiting-resume and +5 min flow extension", async () => {
    const clock = createFakeClock();
    let mockEngine!: ReturnType<typeof createMockEngine>;

    const controller = new BrumaController({
      clock,
      skipBrowserPlatform: true,
      workerClient: createFakeWorkerClient(),
      initialPrefs: { mode: "focus", focusPresetId: "25-5", focusSound: "speech-mask" },
      engineFactory: (kind, callbacks) => {
        mockEngine = createMockEngine(kind, callbacks);
        return mockEngine;
      },
    });

    await controller.play();
    expect(controller.getState().focusSession.phase).toBe("focus");

    // Advance into 6s fade-out window
    clock.advance(25 * 60_000 - 4_000);
    controller.evaluateActiveTimers("interval");
    expect(controller.getState().status).toBe("fading");
    expect(mockEngine.fadeSpy).toHaveBeenCalledTimes(1);

    // User clicks +5 min mid-fade -> returns smoothly to focus playing
    await controller.extendFocus(5 * 60_000);
    expect(controller.getState().status).toBe("playing");
    expect(controller.getState().focusSession.phase).toBe("focus");
    expect(controller.getState().focusSession.extensionsUsed).toBe(1);

    // Complete extended block -> enters silent break & records completed session
    clock.advance(5 * 60_000 + 5_000);
    controller.evaluateActiveTimers("interval");
    expect(controller.getState().focusSession.phase).toBe("break");
    expect(controller.getState().focusSession.completedBlocks).toBe(1);
    expect(controller.getState().status).toBe("idle");
    expect(controller.getDebugSnapshot().sessionHistory.length).toBe(1);
    expect(controller.getDebugSnapshot().sessionHistory[0]?.completed).toBe(true);

    // Complete break -> waits for tap (awaiting-resume)
    clock.advance(5 * 60_000);
    controller.evaluateActiveTimers("interval");
    expect(controller.getState().focusSession.phase).toBe("awaiting-resume");
  });

  it("generates crossfade bridge WAV on HtmlAudioEngine for Auto Sleep and toggles OLED / break alert", async () => {
    const clock = createFakeClock();
    const worker = createFakeWorkerClient();
    let mockEngine!: ReturnType<typeof createMockEngine>;

    const controller = new BrumaController({
      clock,
      skipBrowserPlatform: true,
      deviceProfile: { isIOS: true, isAndroid: false, isMobile: true },
      workerClient: worker,
      engineFactory: (kind, callbacks) => {
        mockEngine = createMockEngine(kind, callbacks);
        return mockEngine;
      },
    });

    expect(controller.getState().activeEngine).toBe("html-audio");
    await controller.play();
    expect(worker.generateCrossfadeBridge).toHaveBeenCalledTimes(1);
    expect(mockEngine.startSleepProgramSpy).toHaveBeenCalledTimes(1);

    controller.toggleOled(true);
    expect(controller.getState().oledMode).toBe(true);

    await controller.toggleFocusBreakAlert(true);
    expect(controller.getState().focusBreakAlert).toBe(true);
  });
});

describe("BrumaController mode runners (behavior locked before/after controller split)", () => {
  function setup(prefs: ConstructorParameters<typeof BrumaController>[0] = {}) {
    const clock = createFakeClock();
    let engine!: ReturnType<typeof createMockEngine>;
    const controller = new BrumaController({
      clock,
      skipBrowserPlatform: true,
      workerClient: createFakeWorkerClient(),
      engineFactory: (kind, callbacks) => {
        engine = createMockEngine(kind, callbacks);
        return engine;
      },
      ...prefs,
    });
    const eventNames = () => controller.telemetry.getEvents(500).map((e) => e.name);
    return { clock, controller, engine: () => engine, eventNames };
  }

  it("manual: timer runs -> fades -> completes and records a completed session", async () => {
    const { clock, controller, engine } = setup({ initialPrefs: { mode: "manual", color: "brown" } });
    await controller.play();
    controller.setSleepTimer(60_000, 10_000);
    expect(controller.getState().timer.phase).toBe("running");

    clock.advance(51_000);
    controller.evaluateActiveTimers("interval");
    expect(controller.getState().status).toBe("fading");
    expect(engine().fadeSpy).toHaveBeenCalledTimes(1);

    clock.advance(10_000);
    controller.evaluateActiveTimers("heartbeat");
    expect(controller.getState().status).toBe("idle");
    expect(controller.getState().timer.phase).toBe("completed");
    expect(engine().stopSpy).toHaveBeenCalled();
    expect(controller.getDebugSnapshot().sessionHistory.at(-1)?.completed).toBe(true);
  });

  it("manual: timer set while idle stays paused and resumes on play", async () => {
    const { clock, controller } = setup({ initialPrefs: { mode: "manual" } });
    controller.setSleepTimer(120_000);
    expect(controller.getState().timer.phase).toBe("paused");
    clock.advance(30_000);
    await controller.play();
    expect(controller.getState().timer.phase).toBe("running");
    expect(controller.getState().timer.remainingMs).toBe(120_000);
  });

  it("manual: user pause freezes timer and logs timer.pause; clear cancels", async () => {
    const { clock, controller, eventNames } = setup({ initialPrefs: { mode: "manual" } });
    await controller.play();
    controller.setSleepTimer(300_000);
    clock.advance(100_000);
    controller.pause();
    expect(controller.getState().status).toBe("paused");
    expect(controller.getState().timer.remainingMs).toBe(200_000);
    expect(eventNames()).toContain("timer.pause");

    controller.clearSleepTimer();
    expect(controller.getState().timer.phase).toBe("idle");
  });

  it("auto-sleep: user pause then resume keeps elapsed time (program.resume)", async () => {
    const { clock, controller, engine, eventNames } = setup();
    await controller.play();
    clock.advance(10 * 60_000);
    controller.pause();
    expect(eventNames()).toContain("program.pause");
    expect(controller.getState().sleepProgram.remainingMs).toBe(35 * 60_000);

    clock.advance(60 * 60_000); // paused time must not count
    await controller.play();
    expect(eventNames()).toContain("program.resume");
    expect(controller.getState().sleepProgram.remainingMs).toBe(35 * 60_000);
    expect(engine().startSleepProgramSpy).toHaveBeenCalledTimes(2);
  });

  it("auto-sleep: walks every phase and ends idle with a completed session", async () => {
    const { clock, controller, engine } = setup();
    await controller.play();
    const seen = new Set<string>();
    for (let m = 0; m <= 46; m++) {
      controller.evaluateActiveTimers("heartbeat");
      seen.add(controller.getState().sleepProgram.phase);
      clock.advance(60_000);
    }
    expect([...seen]).toEqual(["masking", "crossfade", "settle", "fadeout", "completed"]);
    expect(controller.getState().status).toBe("idle");
    expect(controller.getState().color).toBe("brown");
    expect(engine().stopSpy).toHaveBeenCalled();
    expect(controller.getDebugSnapshot().sessionHistory.at(-1)?.completed).toBe(true);
  });

  it("auto-sleep: engine natural end completes the program", async () => {
    const { controller, engine } = setup();
    await controller.play();
    engine().simulateEnded();
    expect(controller.getState().status).toBe("idle");
    expect(controller.getState().sleepProgram.phase).toBe("completed");
    expect(controller.getState().sleepProgram.active).toBe(false);
  });

  it("external pause syncs state without logging user-intent pause events", async () => {
    const { clock, controller, engine, eventNames } = setup();
    await controller.play();
    clock.advance(60_000);
    engine().simulateExternalPause();
    expect(eventNames()).toContain("audio.external_pause_sync");
    expect(eventNames()).not.toContain("program.pause");
    expect(eventNames()).not.toContain("intent.pause");
  });

  it("records completed sleep nights into lifetime totals and can clear them", async () => {
    const { clock, controller } = setup();
    await controller.play();
    clock.advance(46 * 60_000);
    controller.evaluateActiveTimers("heartbeat");
    expect(controller.getState().sessionTotals.byMode["auto-sleep"]).toEqual({
      sessions: 1,
      completed: 1,
      totalSec: 46 * 60,
    });

    controller.clearSessionHistory();
    expect(controller.getState().sessionTotals.byMode["auto-sleep"].sessions).toBe(0);
    expect(controller.getDebugSnapshot().sessionHistory).toEqual([]);
  });

  it("plays procedural textures in Manual mode and switches locale", async () => {
    const worker = createFakeWorkerClient();
    const clock = createFakeClock();
    const controller = new BrumaController({
      clock,
      skipBrowserPlatform: true,
      workerClient: worker,
      initialPrefs: { mode: "manual" },
      engineFactory: (kind, callbacks) => createMockEngine(kind, callbacks),
    });
    await controller.selectColor("rain");
    await controller.play();
    expect(controller.getState().status).toBe("playing");
    expect(worker.getOrGenerate).toHaveBeenLastCalledWith(expect.objectContaining({ color: "rain" }));

    await controller.selectColor("waves");
    expect(worker.getOrGenerate).toHaveBeenLastCalledWith(expect.objectContaining({ color: "waves" }));
    expect(controller.getState().color).toBe("waves");

    expect(controller.getState().locale).toBe("pt");
    controller.setLocale("en");
    expect(controller.getState().locale).toBe("en");
  });

  it("manual: continuous tilt, shelves and a second layer hot-swap the playing loop", async () => {
    const worker = createFakeWorkerClient();
    const { controller } = setup({ workerClient: worker, initialPrefs: { mode: "manual", color: "pink" } });
    await controller.play();
    // Plain presets don't send tone/layer (cache keys stay as before).
    expect(worker.getOrGenerate).toHaveBeenLastCalledWith(expect.not.objectContaining({ tone: expect.anything() }));

    await controller.setTilt(4.5);
    expect(controller.getState().color).toBe("brown");
    expect(controller.getState().tone.tiltDbPerOct).toBe(4.5);
    expect(worker.getOrGenerate).toHaveBeenLastCalledWith(
      expect.objectContaining({ color: "brown", tone: expect.objectContaining({ tiltDbPerOct: 4.5 }) })
    );

    // Anchors snap back to the preset color generator.
    await controller.setTilt(3);
    expect(controller.getState().color).toBe("pink");
    expect(controller.getState().tone.tiltDbPerOct).toBeNull();

    await controller.setShelf("bass", 4);
    await controller.setLayer("rain", 0.3);
    expect(worker.getOrGenerate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        color: "pink",
        tone: expect.objectContaining({ bassDb: 4 }),
        layer: { source: "rain", share: 0.3 },
      })
    );
    expect(controller.getState().status).toBe("playing");

    // Picking the layer's sound as primary drops the duplicate layer.
    await controller.selectColor("rain");
    expect(controller.getState().layer).toBeNull();

    await controller.resetTone();
    expect(controller.getState().tone).toEqual({ tiltDbPerOct: null, bassDb: 0, trebleDb: 0 });
  });

  it("launch params (PWA shortcuts) preselect mode and options over stored prefs", () => {
    const sleep = setup({ launchSearch: "?mode=sleep&min=90", initialPrefs: { mode: "manual" } }).controller;
    expect(sleep.getState().mode).toBe("auto-sleep");
    expect(sleep.getState().sleepProgram.presetMinutes).toBe(90);

    const focus = setup({ launchSearch: "?mode=focus&preset=50-10" }).controller;
    expect(focus.getState().mode).toBe("focus");
    expect(focus.getState().focusSession.presetId).toBe("50-10");

    const manual = setup({
      launchSearch: "?mode=manual&sound=rain",
      initialPrefs: { tone: { tiltDbPerOct: 2, bassDb: 0, trebleDb: 0 } },
    }).controller;
    expect(manual.getState().color).toBe("rain");
    expect(manual.getState().tone.tiltDbPerOct).toBeNull();
    expect(manual.getState().status).toBe("idle"); // never autoplays
  });

  it("stop resets every runner to idle", async () => {
    const { clock, controller } = setup();
    await controller.play();
    clock.advance(5 * 60_000);
    controller.stop();
    const s = controller.getState();
    expect(s.status).toBe("idle");
    expect(s.sleepProgram.phase).toBe("idle");
    expect(s.focusSession.phase).toBe("idle");
    expect(s.timer.phase).toBe("idle");
  });
});

describe("SessionHistory ring buffer", () => {
  it("retains only the latest 5 sessions", () => {
    const history = new SessionHistory([], 5);
    for (let i = 1; i <= 7; i++) {
      history.add({
        mode: "auto-sleep",
        startedAtMs: i * 100_000,
        endedAtMs: i * 100_000 + 60_000,
        engine: "html-audio",
        maxDriftMs: i * 10,
        audioErrors: 0,
        completed: true,
        endReason: "completed",
      });
    }
    const list = history.list();
    expect(list.length).toBe(5);
    expect(list[0]?.maxDriftMs).toBe(30);
    expect(list[4]?.maxDriftMs).toBe(70);
  });
});
