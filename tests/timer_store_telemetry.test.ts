import { describe, it, expect, vi } from "vitest";
import { resolveEngineKind } from "../src/audio/AudioEngineFactory.ts";
import { AppStore, createInitialState } from "../src/core/state/store.ts";
import { TelemetryCollector } from "../src/core/telemetry/collector.ts";
import { SleepTimer } from "../src/core/timer/sleepTimer.ts";

describe("SleepTimer", () => {
  const createFakeClock = (initial: number) => {
    let now = initial;
    return {
      now: () => now,
      advance: (ms: number) => {
        now += ms;
      },
    };
  };

  it("starts in idle, transitions idle -> running -> fading -> completed as clock advances", () => {
    const clock = createFakeClock(1000);
    const timer = new SleepTimer(clock);

    expect(timer.getSnapshot().phase).toBe("idle");

    timer.start(10_000, 2_000);
    expect(timer.getSnapshot().phase).toBe("running");

    clock.advance(8_000);
    const evalResult = timer.evaluate();
    expect(evalResult.snapshot.phase).toBe("fading");
    expect(evalResult.enteredFading).toBe(true);

    clock.advance(2_000);
    const completedResult = timer.evaluate();
    expect(completedResult.snapshot.phase).toBe("completed");
    expect(completedResult.completed).toBe(true);
  });

  it("pause() freezes remainingMs and resume() recomputes endAtMs without losing time", () => {
    const clock = createFakeClock(0);
    const timer = new SleepTimer(clock);

    timer.start(10_000, 2_000);
    clock.advance(4_000);

    const paused = timer.pause();
    expect(paused.phase).toBe("paused");
    expect(paused.remainingMs).toBe(6_000);

    clock.advance(5_000);
    const resumed = timer.resume();
    expect(resumed.phase).toBe("running");
    expect(resumed.remainingMs).toBe(6_000);
    // Clock is now at 9_000 (4_000 + 5_000), so endAtMs = 9_000 + 6_000 = 15_000
    expect(resumed.endAtMs).toBe(15_000);
  });

  it("tracks wall-clock accuracy and drift when clock jumps forward while screen locked", () => {
    const clock = createFakeClock(0);
    const timer = new SleepTimer(clock);

    timer.start(10_000, 2_000);
    clock.advance(1_000);
    timer.evaluate();

    clock.advance(15_000);
    const result = timer.evaluate();
    expect(result.snapshot.phase).toBe("completed");
    expect(result.snapshot.lastDriftMs).toBeGreaterThan(0);
    expect(result.snapshot.maxDriftMs).toBeGreaterThanOrEqual(result.snapshot.lastDriftMs);
  });

  it("start(0) immediately enters completed", () => {
    const clock = createFakeClock(100);
    const timer = new SleepTimer(clock);

    const snapshot = timer.start(0);
    expect(snapshot.phase).toBe("completed");
  });

  it("start(5000, 10000) clamps fadeOutMs to 5000 and starts in fading", () => {
    const clock = createFakeClock(0);
    const timer = new SleepTimer(clock);

    const snapshot = timer.start(5_000, 10_000);
    expect(snapshot.phase).toBe("fading");
    expect(snapshot.fadeOutMs).toBe(5_000);
  });

  it("clear() resets back to idle", () => {
    const clock = createFakeClock(0);
    const timer = new SleepTimer(clock);

    timer.start(10_000, 2_000);
    clock.advance(5_000);
    timer.evaluate();

    const cleared = timer.clear();
    expect(cleared.phase).toBe("idle");
  });
});

describe("AppStore", () => {
  it("createInitialState returns defaults (color=pink, status=idle, channels=2)", () => {
    const state = createInitialState();
    expect(state.color).toBe("pink");
    expect(state.status).toBe("idle");
    expect(state.channels).toBe(2);
  });

  it("createInitialState accepts overrides", () => {
    const state = createInitialState({
      color: "white",
      channels: 1,
      volume: 0.5,
    });
    expect(state.color).toBe("white");
    expect(state.channels).toBe(1);
    expect(state.volume).toBe(0.5);
  });

  it("patch() notifies subscribers and returns updated state", () => {
    const initial = createInitialState();
    const store = new AppStore(initial);

    const listener = vi.fn();
    store.subscribe(listener);

    const updated = store.patch({ color: "brown" });
    expect(updated.color).toBe("brown");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(updated);
  });

  it("unsubscribe() stops notifications", () => {
    const initial = createInitialState();
    const store = new AppStore(initial);

    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();

    store.patch({ color: "white" });
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("TelemetryCollector", () => {
  it("ring buffer evicts oldest events when exceeding capacity", () => {
    const collector = new TelemetryCollector(10, 0);

    for (let i = 1; i <= 15; i++) {
      collector.record("lifecycle", `event-${i}`, { seq: i });
    }

    const events = collector.getEvents();
    expect(events.length).toBe(10);
    expect(events[0]?.id).toBe(6);
    expect(events[0]?.data?.["seq"]).toBe(6);
  });

  it("getEvents(limit) returns last N events", () => {
    const collector = new TelemetryCollector(10, 0);

    for (let i = 1; i <= 5; i++) {
      collector.record("dsp", `event-${i}`, { seq: i });
    }

    const lastTwo = collector.getEvents(2);
    expect(lastTwo.length).toBe(2);
    expect(lastTwo[0]?.id).toBe(4);
    expect(lastTwo[1]?.id).toBe(5);
  });

  it("clearEvents() empties buffer", () => {
    const collector = new TelemetryCollector(10, 0);

    collector.record("audio", "test-event", { seq: 1 });
    collector.record("audio", "test-event-2", { seq: 2 });

    collector.clearEvents();
    expect(collector.getEvents().length).toBe(0);
  });

  it("increment() updates counters independently", () => {
    const collector = new TelemetryCollector(10, 0);

    collector.increment("playCount");
    collector.increment("playCount", 2);
    collector.increment("colorSwitches");
    collector.increment("audioErrors", 3);

    const counters = collector.getCounters();
    expect(counters.playCount).toBe(3);
    expect(counters.colorSwitches).toBe(1);
    expect(counters.audioErrors).toBe(3);
    expect(counters.fadeTriggers).toBe(0);
  });

  it("subscribe() fires on record()", () => {
    const collector = new TelemetryCollector(10, 0);

    const listener = vi.fn();
    collector.subscribe(listener);

    collector.record("ui", "button-click", { button: "start" });

    expect(listener).toHaveBeenCalledTimes(1);
    const event = listener.mock.calls[0]?.[0];
    expect(event?.category).toBe("ui");
    expect(event?.name).toBe("button-click");
  });
});

describe("AudioEngineFactory resolution", () => {
  it("picks html-audio on iOS/Android in auto mode and web-audio on desktop", () => {
    expect(resolveEngineKind("auto", { isIOS: true, isAndroid: false, isMobile: true })).toBe(
      "html-audio"
    );
    expect(resolveEngineKind("auto", { isIOS: false, isAndroid: true, isMobile: true })).toBe(
      "html-audio"
    );
    expect(resolveEngineKind("auto", { isIOS: false, isAndroid: false, isMobile: false })).toBe(
      "web-audio"
    );
    expect(resolveEngineKind("html-audio", { isIOS: false, isAndroid: false, isMobile: false })).toBe(
      "html-audio"
    );
  });
});
