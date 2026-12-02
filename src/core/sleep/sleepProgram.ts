import type {
  NoiseColor,
  SleepProgramPhase,
  SleepProgramSchedule,
  SleepProgramSnapshot,
} from "../types.ts";

/**
 * Evidence-based Automatic Sleep Program ("Modo Sono").
 *
 * - Supports 30m, 45m (default), 60m, 90m, and 8h (480m) presets.
 * - Allows starting on Pink (best indoor 63 Hz–2 kHz masking), White (sharp highs),
 *   or directly on Brown (if the user falls asleep best to deep bass with no color change).
 * - Uses a 3-minute (180 s) equal-power crossfade on 45m+ presets (2 min on 30m) so the
 *   transition from Pink/White to Brown (−4 dB) is completely imperceptible.
 * - Ends with a long dB-linear fade-out (0 dB -> -50 dB + 10 s linear ramp to exact 0).
 */

export const SLEEP_PROGRAM_PRESETS_MIN = [30, 45, 60, 90, 480] as const;
export const DEFAULT_SLEEP_PROGRAM_MIN = 45;
export const SETTLE_GAIN_DB = -4.0;
export const FADE_FLOOR_DB = -50.0;

export const PHASE_LABELS: Record<SleepProgramPhase, string> = {
  idle: "Pronto",
  masking: "1/3 · Mascarar ruídos",
  crossfade: "2/3 · Transição sutil (3m)",
  settle: "2/3 · Reduzir estímulo",
  fadeout: "3/3 · Silêncio gradual",
  completed: "Concluído em silêncio",
};

export function dbToLinear(db: number): number {
  if (db <= -120) return 0;
  return Math.pow(10, db / 20);
}

/**
 * Builds an evidence-based schedule scaling Phase 1 in ABSOLUTE minutes.
 * When `startColor === "brown"`, skips the color-change crossfade and stays smoothly on Brown
 * until the final gradual fade-out.
 */
export function buildSleepProgramSchedule(
  totalMs: number,
  startColor: NoiseColor = "pink"
): SleepProgramSchedule {
  const safeTotalMs = Math.max(4_000, Math.round(totalMs));
  const isSameColor = startColor === "brown";

  // Fast synthetic mode (< 5 min) used by automated tests and debug verification
  if (safeTotalMs < 5 * 60_000) {
    if (isSameColor) {
      const settleEndMs = Math.round(safeTotalMs * 0.65);
      return {
        totalMs: safeTotalMs,
        startColor,
        targetColor: "brown",
        maskingEndMs: 0,
        crossfadeEndMs: 0,
        settleEndMs,
        settleGainDb: 0,
        fadeOutMs: Math.max(1_000, safeTotalMs - settleEndMs),
      };
    }

    const maskingEndMs = Math.round(safeTotalMs * 0.3);
    const crossfadeEndMs = Math.round(safeTotalMs * 0.55);
    const settleEndMs = Math.round(safeTotalMs * 0.72);
    const fadeOutMs = Math.max(1_000, safeTotalMs - settleEndMs);
    return {
      totalMs: safeTotalMs,
      startColor,
      targetColor: "brown",
      maskingEndMs,
      crossfadeEndMs,
      settleEndMs,
      settleGainDb: SETTLE_GAIN_DB,
      fadeOutMs,
    };
  }

  const totalMin = safeTotalMs / 60_000;
  const fadeOutMin = totalMin <= 35 ? 7 : 10;
  const fadeOutMs = Math.round(fadeOutMin * 60_000);

  if (isSameColor) {
    // Stay seamlessly on Brown at base level (0 dB) until the final 7–10 min fade-out
    const settleEndMs = Math.max(60_000, safeTotalMs - fadeOutMs);
    return {
      totalMs: safeTotalMs,
      startColor,
      targetColor: "brown",
      maskingEndMs: 0,
      crossfadeEndMs: 0,
      settleEndMs,
      settleGainDb: 0,
      fadeOutMs: Math.max(1_000, safeTotalMs - settleEndMs),
    };
  }

  const maskingMin = totalMin <= 35 ? 15 : 20;
  // Extra-subtle 3-minute (180s) crossfade on >=45m presets (2 min on 30m)
  const crossfadeMin = totalMin <= 35 ? 2 : 3;

  const maskingEndMs = Math.round(maskingMin * 60_000);
  const crossfadeEndMs = Math.round((maskingMin + crossfadeMin) * 60_000);
  const settleEndMs = Math.max(crossfadeEndMs, safeTotalMs - fadeOutMs);

  return {
    totalMs: safeTotalMs,
    startColor,
    targetColor: "brown",
    maskingEndMs,
    crossfadeEndMs,
    settleEndMs,
    settleGainDb: SETTLE_GAIN_DB,
    fadeOutMs: Math.max(1_000, safeTotalMs - settleEndMs),
  };
}

/**
 * Computes dB-linear fade-to-silence gain multiplier in [0, 1] for progress t in [0, 1]:
 * - First 95% (or until last 10s of long fades): linear in dB from 0 dB down to -50 dB
 * - Final segment: linear ramp to exact 0.0 to avoid sudden step from -50 dB to digital zero.
 */
export function evaluateFadeOutEnvelope(progress: number, fadeDurationMs: number): number {
  const t = Math.max(0, Math.min(1, progress));
  if (t >= 1) return 0;

  const finalRampFrac = fadeDurationMs > 0 ? Math.min(0.15, 10_000 / fadeDurationMs) : 0.05;
  const dbSplit = Math.max(0.5, 1 - finalRampFrac);

  if (t <= dbSplit) {
    const dbProgress = t / dbSplit;
    const db = FADE_FLOOR_DB * dbProgress;
    return dbToLinear(db);
  }

  const tailProgress = (t - dbSplit) / (1 - dbSplit);
  return dbToLinear(FADE_FLOOR_DB) * (1 - tailProgress);
}

export interface EvaluatedSleepStep {
  readonly phase: SleepProgramPhase;
  readonly phaseLabel: string;
  readonly elapsedMs: number;
  readonly remainingMs: number;
  readonly primaryGainDb: number;
  readonly secondaryGainDb: number;
  readonly primaryGainLinear: number;
  readonly secondaryGainLinear: number;
}

/**
 * Pure wall-clock evaluation of the Auto Sleep Program at `elapsedMs`.
 */
export function evaluateSleepProgram(
  schedule: SleepProgramSchedule,
  rawElapsedMs: number
): EvaluatedSleepStep {
  const elapsedMs = Math.max(0, Math.min(schedule.totalMs, rawElapsedMs));
  const remainingMs = Math.max(0, schedule.totalMs - elapsedMs);
  const settleLin = dbToLinear(schedule.settleGainDb);

  if (elapsedMs >= schedule.totalMs) {
    return {
      phase: "completed",
      phaseLabel: PHASE_LABELS.completed,
      elapsedMs: schedule.totalMs,
      remainingMs: 0,
      primaryGainDb: -120,
      secondaryGainDb: -120,
      primaryGainLinear: 0,
      secondaryGainLinear: 0,
    };
  }

  if (elapsedMs < schedule.maskingEndMs) {
    return {
      phase: "masking",
      phaseLabel: PHASE_LABELS.masking,
      elapsedMs,
      remainingMs,
      primaryGainDb: 0,
      secondaryGainDb: -120,
      primaryGainLinear: 1,
      secondaryGainLinear: 0,
    };
  }

  if (elapsedMs < schedule.crossfadeEndMs) {
    const span = Math.max(1, schedule.crossfadeEndMs - schedule.maskingEndMs);
    const t = (elapsedMs - schedule.maskingEndMs) / span;
    const halfPi = Math.PI * 0.5;
    const primaryGainLinear = Math.cos(halfPi * t);
    const secondaryGainLinear = Math.sin(halfPi * t) * settleLin;
    return {
      phase: "crossfade",
      phaseLabel: PHASE_LABELS.crossfade,
      elapsedMs,
      remainingMs,
      primaryGainDb: primaryGainLinear > 1e-6 ? Number((20 * Math.log10(primaryGainLinear)).toFixed(2)) : -120,
      secondaryGainDb: secondaryGainLinear > 1e-6 ? Number((20 * Math.log10(secondaryGainLinear)).toFixed(2)) : -120,
      primaryGainLinear,
      secondaryGainLinear,
    };
  }

  if (elapsedMs < schedule.settleEndMs) {
    return {
      phase: "settle",
      phaseLabel:
        schedule.startColor === "brown" ? "Marrom contínuo" : PHASE_LABELS.settle,
      elapsedMs,
      remainingMs,
      primaryGainDb: -120,
      secondaryGainDb: schedule.settleGainDb,
      primaryGainLinear: 0,
      secondaryGainLinear: settleLin,
    };
  }

  const fadeElapsed = elapsedMs - schedule.settleEndMs;
  const fadeProgress = fadeElapsed / Math.max(1, schedule.fadeOutMs);
  const env = evaluateFadeOutEnvelope(fadeProgress, schedule.fadeOutMs);
  const secondaryGainLinear = settleLin * env;

  return {
    phase: "fadeout",
    phaseLabel: PHASE_LABELS.fadeout,
    elapsedMs,
    remainingMs,
    primaryGainDb: -120,
    secondaryGainDb: secondaryGainLinear > 1e-6 ? Number((20 * Math.log10(secondaryGainLinear)).toFixed(2)) : -120,
    primaryGainLinear: 0,
    secondaryGainLinear,
  };
}

export function createIdleSleepProgramSnapshot(
  presetMinutes = DEFAULT_SLEEP_PROGRAM_MIN,
  startColor: NoiseColor = "pink"
): SleepProgramSnapshot {
  const totalMs = presetMinutes * 60_000;
  return {
    active: false,
    paused: false,
    presetMinutes,
    startColor,
    phase: "idle",
    phaseLabel: PHASE_LABELS.idle,
    elapsedMs: 0,
    remainingMs: totalMs,
    totalMs,
    primaryGainDb: 0,
    secondaryGainDb: -120,
    primaryGainLinear: 1,
    secondaryGainLinear: 0,
    schedule: null,
  };
}
