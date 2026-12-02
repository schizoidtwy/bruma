import { describe, expect, it } from "vitest";
import {
  buildSleepProgramSchedule,
  createIdleSleepProgramSnapshot,
  dbToLinear,
  evaluateFadeOutEnvelope,
  evaluateSleepProgram,
  SETTLE_GAIN_DB,
  SLEEP_PROGRAM_PRESETS_MIN,
} from "../src/core/sleep/sleepProgram.ts";

describe("Evidence-Based Auto Sleep Program (Modo Sono)", () => {
  it("supports 30m, 45m, 60m, 90m, and 8h (480m) presets with 3-min crossfade on 45m+", () => {
    expect(SLEEP_PROGRAM_PRESETS_MIN).toContain(480);

    const s30 = buildSleepProgramSchedule(30 * 60_000, "pink");
    const s45 = buildSleepProgramSchedule(45 * 60_000, "pink");
    const s60 = buildSleepProgramSchedule(60 * 60_000, "white");
    const s8h = buildSleepProgramSchedule(480 * 60_000, "pink");

    expect(s30.maskingEndMs).toBe(15 * 60_000);
    expect(s45.maskingEndMs).toBe(20 * 60_000);
    expect(s60.maskingEndMs).toBe(20 * 60_000);
    expect(s8h.maskingEndMs).toBe(20 * 60_000);

    // 2-min crossfade on 30m, subtle 3-min (180s) crossfade on 45m+ including 8h
    expect(s30.crossfadeEndMs - s30.maskingEndMs).toBe(2 * 60_000);
    expect(s45.crossfadeEndMs - s45.maskingEndMs).toBe(3 * 60_000);
    expect(s8h.crossfadeEndMs - s8h.maskingEndMs).toBe(3 * 60_000);

    // Phase 3 fade-out: 7m on 30m, 10m on 45m+
    expect(s30.fadeOutMs).toBe(7 * 60_000);
    expect(s45.fadeOutMs).toBe(10 * 60_000);
    expect(s8h.fadeOutMs).toBe(10 * 60_000);
    expect(s8h.settleEndMs).toBe(470 * 60_000);
  });

  it("supports starting directly on Brown with zero color-swap crossfade", () => {
    const sBrown8h = buildSleepProgramSchedule(480 * 60_000, "brown");
    expect(sBrown8h.maskingEndMs).toBe(0);
    expect(sBrown8h.crossfadeEndMs).toBe(0);
    expect(sBrown8h.settleGainDb).toBe(0);
    expect(sBrown8h.settleEndMs).toBe(470 * 60_000);

    const early = evaluateSleepProgram(sBrown8h, 60_000);
    expect(early.phase).toBe("settle");
    expect(early.primaryGainLinear).toBe(0);
    expect(early.secondaryGainLinear).toBeCloseTo(1, 5);

    const ending = evaluateSleepProgram(sBrown8h, 475 * 60_000);
    expect(ending.phase).toBe("fadeout");
    expect(ending.secondaryGainLinear).toBeLessThan(0.2);
  });

  it("transitions smoothly through masking -> crossfade (3m) -> settle (-4 dB) -> fadeout -> completed", () => {
    const schedule = buildSleepProgramSchedule(45 * 60_000, "pink");

    const p1 = evaluateSleepProgram(schedule, 5 * 60_000);
    expect(p1.phase).toBe("masking");
    expect(p1.primaryGainLinear).toBe(1);
    expect(p1.secondaryGainLinear).toBe(0);

    // Midpoint of 3-min crossfade (21m 30s)
    const midXfade = evaluateSleepProgram(schedule, 21.5 * 60_000);
    expect(midXfade.phase).toBe("crossfade");
    expect(midXfade.primaryGainLinear).toBeCloseTo(Math.SQRT1_2, 3);
    expect(midXfade.secondaryGainLinear).toBeCloseTo(Math.SQRT1_2 * dbToLinear(SETTLE_GAIN_DB), 3);

    const settle = evaluateSleepProgram(schedule, 28 * 60_000);
    expect(settle.phase).toBe("settle");
    expect(settle.primaryGainLinear).toBe(0);
    expect(settle.secondaryGainDb).toBe(SETTLE_GAIN_DB);

    const fadeMid = evaluateSleepProgram(schedule, 40 * 60_000);
    expect(fadeMid.phase).toBe("fadeout");
    expect(fadeMid.secondaryGainLinear).toBeLessThan(settle.secondaryGainLinear);
    expect(fadeMid.secondaryGainLinear).toBeGreaterThan(0);

    const done = evaluateSleepProgram(schedule, 45 * 60_000);
    expect(done.phase).toBe("completed");
    expect(done.remainingMs).toBe(0);
    expect(done.primaryGainLinear).toBe(0);
    expect(done.secondaryGainLinear).toBe(0);
  });

  it("evaluates dB-linear fade-out envelope monotonically from 1.0 down to exact 0.0", () => {
    const durMs = 600_000;
    const start = evaluateFadeOutEnvelope(0, durMs);
    const quarter = evaluateFadeOutEnvelope(0.25, durMs);
    const half = evaluateFadeOutEnvelope(0.5, durMs);
    const nearEnd = evaluateFadeOutEnvelope(0.95, durMs);
    const end = evaluateFadeOutEnvelope(1.0, durMs);

    expect(start).toBeCloseTo(1.0, 6);
    expect(quarter).toBeLessThan(start);
    expect(half).toBeLessThan(quarter);
    expect(half).toBeLessThan(0.08);
    expect(half).toBeGreaterThan(0.03);
    expect(nearEnd).toBeLessThan(half);
    expect(end).toBe(0);
  });

  it("supports compressed synthetic schedules (< 5 min) for fast E2E verification", () => {
    const fast = buildSleepProgramSchedule(12_000, "pink");
    expect(evaluateSleepProgram(fast, 1_000).phase).toBe("masking");
    expect(evaluateSleepProgram(fast, 5_000).phase).toBe("crossfade");
    expect(evaluateSleepProgram(fast, 7_500).phase).toBe("settle");
    expect(evaluateSleepProgram(fast, 10_000).phase).toBe("fadeout");
    expect(evaluateSleepProgram(fast, 12_000).phase).toBe("completed");
  });

  it("creates clean idle snapshot with expected defaults", () => {
    const snap = createIdleSleepProgramSnapshot(480, "brown");
    expect(snap.active).toBe(false);
    expect(snap.phase).toBe("idle");
    expect(snap.startColor).toBe("brown");
    expect(snap.totalMs).toBe(480 * 60_000);
    expect(snap.remainingMs).toBe(480 * 60_000);
  });
});
