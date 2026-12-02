import type { TimerPhase, TimerSnapshot } from "../types.ts";

export interface Clock {
  now(): number;
}

export const SYSTEM_CLOCK: Clock = {
  now: () => Date.now(),
};

export interface TimerEvaluationResult {
  readonly snapshot: TimerSnapshot;
  readonly enteredFading: boolean;
  readonly completed: boolean;
}

/**
 * Wall-clock sleep timer state machine.
 * Immune to setTimeout throttling/freezing when mobile screens lock because
 * remaining time is always derived from (endAtMs - clock.now()).
 */
export class SleepTimer {
  private readonly clock: Clock;
  private phase: TimerPhase = "idle";
  private durationMs = 0;
  private remainingMs = 0;
  private fadeOutMs = 20_000;
  private endAtMs: number | null = null;
  private lastTickAtMs: number | null = null;
  private tickCount = 0;
  private lastDriftMs = 0;
  private maxDriftMs = 0;
  private expectedTickIntervalMs = 1000;

  constructor(clock: Clock = SYSTEM_CLOCK) {
    this.clock = clock;
  }

  start(durationMs: number, fadeOutMs = 20_000): TimerSnapshot {
    const safeDuration = Math.max(0, Math.round(durationMs));
    const safeFade = Math.max(0, Math.min(safeDuration, Math.round(fadeOutMs)));
    const now = this.clock.now();

    this.durationMs = safeDuration;
    this.fadeOutMs = safeFade;
    this.tickCount = 0;
    this.lastDriftMs = 0;
    this.maxDriftMs = 0;

    if (safeDuration === 0) {
      this.phase = "completed";
      this.remainingMs = 0;
      this.endAtMs = now;
      this.lastTickAtMs = now;
      return this.getSnapshot();
    }

    this.phase = safeDuration <= safeFade && safeFade > 0 ? "fading" : "running";
    this.remainingMs = safeDuration;
    this.endAtMs = now + safeDuration;
    this.lastTickAtMs = now;
    return this.getSnapshot();
  }

  pause(): TimerSnapshot {
    if (this.phase !== "running" && this.phase !== "fading") {
      return this.getSnapshot();
    }
    const now = this.clock.now();
    if (this.endAtMs !== null) {
      this.remainingMs = Math.max(0, this.endAtMs - now);
    }
    this.endAtMs = null;
    this.lastTickAtMs = now;
    this.phase = "paused";
    return this.getSnapshot();
  }

  resume(): TimerSnapshot {
    if (this.phase !== "paused") {
      return this.getSnapshot();
    }
    const now = this.clock.now();
    if (this.remainingMs <= 0) {
      this.phase = "completed";
      this.endAtMs = now;
      this.lastTickAtMs = now;
      return this.getSnapshot();
    }
    this.endAtMs = now + this.remainingMs;
    this.lastTickAtMs = now;
    this.phase = this.remainingMs <= this.fadeOutMs && this.fadeOutMs > 0 ? "fading" : "running";
    return this.getSnapshot();
  }

  clear(): TimerSnapshot {
    this.phase = "idle";
    this.durationMs = 0;
    this.remainingMs = 0;
    this.endAtMs = null;
    this.lastTickAtMs = null;
    this.tickCount = 0;
    this.lastDriftMs = 0;
    this.maxDriftMs = 0;
    return this.getSnapshot();
  }

  evaluate(nowOverride?: number, expectedIntervalMs?: number): TimerEvaluationResult {
    if (this.phase !== "running" && this.phase !== "fading") {
      return { snapshot: this.getSnapshot(), enteredFading: false, completed: false };
    }

    const now = nowOverride ?? this.clock.now();
    const expected = expectedIntervalMs ?? this.expectedTickIntervalMs;

    if (this.lastTickAtMs !== null) {
      const actualDelta = Math.max(0, now - this.lastTickAtMs);
      // Drift measures gap beyond expected cadence (reveals mobile background throttling)
      const drift = Math.max(0, actualDelta - expected);
      this.lastDriftMs = Math.round(drift);
      if (this.lastDriftMs > this.maxDriftMs) {
        this.maxDriftMs = this.lastDriftMs;
      }
    }

    this.lastTickAtMs = now;
    this.tickCount += 1;

    const prevPhase = this.phase;
    const remaining = this.endAtMs !== null ? Math.max(0, this.endAtMs - now) : 0;
    this.remainingMs = remaining;

    let enteredFading = false;
    let completed = false;

    if (remaining <= 0) {
      this.phase = "completed";
      completed = true;
    } else if (prevPhase === "running" && this.fadeOutMs > 0 && remaining <= this.fadeOutMs) {
      this.phase = "fading";
      enteredFading = true;
    }

    return {
      snapshot: this.getSnapshot(),
      enteredFading,
      completed,
    };
  }

  getSnapshot(): TimerSnapshot {
    return {
      phase: this.phase,
      durationMs: this.durationMs,
      remainingMs: this.remainingMs,
      fadeOutMs: this.fadeOutMs,
      endAtMs: this.endAtMs,
      lastTickAtMs: this.lastTickAtMs,
      tickCount: this.tickCount,
      lastDriftMs: this.lastDriftMs,
      maxDriftMs: this.maxDriftMs,
    };
  }
}
