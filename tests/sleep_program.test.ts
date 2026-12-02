import { describe, expect, it } from "vitest";
import {
  buildSleepProgramSchedule,
  createIdleSleepProgramSnapshot,
  dbToLinear,
  evaluateFadeOutEnvelope,
  evaluateSleepProgram,
  SETTLE_GAIN_DB,
} from "../src/core/sleep/sleepProgram.ts";

describe("Evidence-Based Auto Sleep Program (Modo Sono)", () => {
  it("scales Phase 1 in absolute minutes across 30/45/60/90 min presets", () => {
    const s30 = buildSleepProgramSchedule(30 * 60_000, "pink");
    const s45 = buildSleepProgramSchedule(45 * 60_000, "pink");
    const s60 = buildSleepProgramSchedule(60 * 60_000, "white");
    const s90 = buildSleepProgramSchedule(90 * 60_000, "pink");

    // Phase 1 minimum 15m (30m preset) and 20m (45m+ presets)
    expect(s30.maskingEndMs).toBe(15 * 60_000);
    expect(s45.maskingEndMs).toBe(20 * 60_000);
    expect(s60.maskingEndMs).toBe(20 * 60_000);
    expect(s90.maskingEndMs).toBe(20 * 60_000);

    // Crossfade is always 120s (2 minutes) for real sleep presets
    expect(s45.crossfadeEndMs - s45.maskingEndMs).toBe(2 * 60_000);
    expect(s60.crossfadeEndMs - s60.maskingEndMs).toBe(2 * 60_000);

    // Phase 3 fade-out is 7m on 30m preset, 10m on 45m+ presets
    expect(s30.fadeOutMs).toBe(7 * 60_000);
    expect(s45.fadeOutMs).toBe(10 * 60_000);
    expect(s60.fadeOutMs).toBe(10 * 60_000);
    expect(s45.settleEndMs).toBe(35 * 60_000);
  });

  it("transitions smoothly through masking -> crossfade -> settle (-4 dB) -> fadeout -> completed", () => {
    const schedule = buildSleepProgramSchedule(45 * 60_000, "pink");

    const p1 = evaluateSleepProgram(schedule, 5 * 60_000);
    expect(p1.phase).toBe("masking");
    expect(p1.primaryGainLinear).toBe(1);
    expect(p1.secondaryGainLinear).toBe(0);

    // Midpoint of 120s crossfade (21m) should blend both channels with equal-power curve
    const midXfade = evaluateSleepProgram(schedule, 21 * 60_000);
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
    const durMs = 600_000; // 10 min
    const start = evaluateFadeOutEnvelope(0, durMs);
    const quarter = evaluateFadeOutEnvelope(0.25, durMs);
    const half = evaluateFadeOutEnvelope(0.5, durMs);
    const nearEnd = evaluateFadeOutEnvelope(0.95, durMs);
    const end = evaluateFadeOutEnvelope(1.0, durMs);

    expect(start).toBeCloseTo(1.0, 6);
    expect(quarter).toBeLessThan(start);
    expect(half).toBeLessThan(quarter);
    // At midpoint of dB-linear curve (0 -> -50 dB), level should be roughly around -25 dB (~0.056)
    expect(half).toBeLessThan(0.08);
    expect(half).toBeGreaterThan(0.03);
    expect(nearEnd).toBeLessThan(half);
    expect(end).toBe(0);
  });

  it("supports compressed synthetic schedules (< 5 min) for fast E2E verification", () => {
    const fast = buildSleepProgramSchedule(12_000, "pink");
    expect(evaluateSleepProgram(fast, 1_000).phase).toBe("masking");
    expect(evaluateSleepProgram(fast, 5_000).phase).toBe("crossfade");
    expect(evaluateSleepProgram(fast, 7_000).phase).toBe("settle");
    expect(evaluateSleepProgram(fast, 10_000).phase).toBe("fadeout");
    expect(evaluateSleepProgram(fast, 12_000).phase).toBe("completed");
  });

  it("creates clean idle snapshot with expected defaults", () => {
    const snap = createIdleSleepProgramSnapshot(45, "pink");
    expect(snap.active).toBe(false);
    expect(snap.phase).toBe("idle");
    expect(snap.totalMs).toBe(45 * 60_000);
    expect(snap.remainingMs).toBe(45 * 60_000);
  });
});
