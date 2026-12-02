import { describe, expect, it } from "vitest";
import {
  FOCUS_EXTEND_MS,
  FOCUS_FADE_OUT_MS,
  FOCUS_PRESETS,
  FocusSession,
} from "../src/core/focus/focusSession.ts";

describe("Evidence-Based FocusSession (Modo Foco)", () => {
  const createFakeClock = (initial = 0) => {
    let now = initial;
    return {
      now: () => now,
      advance: (ms: number) => {
        now += ms;
      },
    };
  };

  it("progresses focus -> fading (6s) -> silent break -> awaiting-resume (wait-for-tap)", () => {
    const clock = createFakeClock(0);
    const session = new FocusSession("25-5", "speech-mask", clock);

    expect(session.getSnapshot().phase).toBe("idle");
    const started = session.start();
    expect(started.phase).toBe("focus");
    expect(started.remainingMs).toBe(FOCUS_PRESETS["25-5"].focusMs);

    // Advance to 5s before end -> enters 6s fading window
    clock.advance(25 * 60_000 - 5_000);
    const fadingRes = session.evaluate();
    expect(fadingRes.enteredFading).toBe(true);
    expect(fadingRes.snapshot.phase).toBe("fading");

    // Advance past end of focus block -> enters silent 5m break and increments completedBlocks
    clock.advance(5_000);
    const breakRes = session.evaluate();
    expect(breakRes.enteredBreak).toBe(true);
    expect(breakRes.snapshot.phase).toBe("break");
    expect(breakRes.snapshot.completedBlocks).toBe(1);
    expect(breakRes.snapshot.remainingMs).toBe(5 * 60_000);

    // Advance past break -> enters awaiting-resume (wait-for-tap, never auto-starts audio)
    clock.advance(5 * 60_000);
    const doneRes = session.evaluate();
    expect(doneRes.breakFinished).toBe(true);
    expect(doneRes.snapshot.phase).toBe("awaiting-resume");
    expect(doneRes.snapshot.remainingMs).toBe(0);
  });

  it("supports +5 min extend() during fading or break without cutting flow", () => {
    const clock = createFakeClock(0);
    const session = new FocusSession("25-5", "speech-mask", clock);
    session.start();

    // Enter fading
    clock.advance(25 * 60_000 - 2_000);
    expect(session.evaluate().snapshot.phase).toBe("fading");

    // User clicks +5 min -> returns smoothly to focus with 5m02s remaining
    const extended = session.extend(FOCUS_EXTEND_MS);
    expect(extended.phase).toBe("focus");
    expect(extended.remainingMs).toBe(5 * 60_000 + 2_000);
    expect(extended.extensionsUsed).toBe(1);

    // Also works when already in break
    clock.advance(5 * 60_000 + 3_000);
    expect(session.evaluate().snapshot.phase).toBe("break");
    const extFromBreak = session.extend(FOCUS_EXTEND_MS);
    expect(extFromBreak.phase).toBe("focus");
    expect(extFromBreak.remainingMs).toBe(FOCUS_EXTEND_MS);
    expect(extFromBreak.extensionsUsed).toBe(2);
  });

  it("supports pause(), resume(), skipBreak(), and Continuous (no-timer) mode", () => {
    const clock = createFakeClock(1_000);
    const session = new FocusSession("50-10", "pink", clock);
    session.start();

    clock.advance(10 * 60_000);
    const paused = session.pause();
    expect(paused.paused).toBe(true);
    expect(paused.remainingMs).toBe(40 * 60_000);

    clock.advance(60 * 60_000); // 1 hour passes while paused
    const resumed = session.resume();
    expect(resumed.paused).toBe(false);
    expect(resumed.remainingMs).toBe(40 * 60_000);

    // Skip break restarts focus cleanly
    clock.advance(40 * 60_000);
    expect(session.evaluate().snapshot.phase).toBe("break");
    const skipped = session.skipBreak();
    expect(skipped.phase).toBe("focus");
    expect(skipped.remainingMs).toBe(50 * 60_000);

    // Continuous mode never expires
    session.configure("continuous", "speech-mask");
    session.start();
    clock.advance(12 * 3600_000);
    const evalCont = session.evaluate();
    expect(evalCont.snapshot.phase).toBe("focus");
    expect(evalCont.enteredBreak).toBe(false);
    expect(FOCUS_FADE_OUT_MS).toBe(6_000);
  });
});
