import type {
  SleepProgramPhase,
  SleepProgramSchedule,
  SleepProgramSnapshot,
} from "../types.ts";

/**
 * Evidence-based Automatic Sleep Program ("Modo Sono").
 *
 * Scientific grounding:
 * - Phase 1 (Masking, >= 15-20 min absolute): Covers typical healthy adult sleep onset latency
 *   (10-20 min) using Pink noise (strongest acoustic masking in 63 Hz-2 kHz where indoor traffic,
 *   HVAC, voices, and snoring sit; White optional for sharp same-room highs).
 * - Phase 2 (Crossfade 120s -> Settle at -4 dB Brown-tilted): Long >=120s equal-power crossfade
 *   avoids introducing an audible acoustic event, gradually reducing high-frequency arousal energy.
 * - Phase 3 (Fade to Silence, 8-10 min dB-linear 0 -> -50 dB + 10s linear tail to 0):
 *   Avoids abrupt offset micro-arousals and completes in silence BEFORE the first REM period
 *   (~70-100 min post-onset), addressing Basner et al. (2026, SLEEP) REM findings honestly.
 */

export const SLEEP_PROGRAM_PRESETS_MIN = [30, 45, 60, 90] as const;
export const DEFAULT_SLEEP_PROGRAM_MIN = 45;
export const SETTLE_GAIN_DB = -4.0;
export const FADE_FLOOR_DB = -50.0;

export const PHASE_LABELS: Record<SleepProgramPhase, string> = {
  idle: "Pronto",
  masking: "1/3 · Mascarar ruídos",
  crossfade: "2/3 · Transição suave",
  settle: "2/3 · Reduzir estímulo",
  fadeout: "3/3 · Silêncio p/ REM",
  completed: "Concluído em silêncio",
};

export function dbToLinear(db: number): number {
  if (db <= -120) return 0;
  return Math.pow(10, db / 20);
}

/**
 * Builds an evidence-based schedule scaling Phase 1 in ABSOLUTE minutes (min 15 min for real
 * presets, proportionally compressed only for ultra-short synthetic debug runs < 5 min).
 */
export function buildSleepProgramSchedule(
  totalMs: number,
  startColor: "pink" | "white" = "pink"
): SleepProgramSchedule {
  const safeTotalMs = Math.max(4_000, Math.round(totalMs));

  // Fast synthetic mode (< 5 min) used by automated tests and debug verification
  if (safeTotalMs < 5 * 60_000) {
    const maskingEndMs = Math.round(safeTotalMs * 0.35);
    const crossfadeEndMs = Math.round(safeTotalMs * 0.5);
    const settleEndMs = Math.round(safeTotalMs * 0.7);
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
  // Absolute Phase 1 duration: 15 min for 30m preset, 20 min for >= 45m presets
  const maskingMin = totalMin <= 35 ? 15 : 20;
  // Smooth >= 2 min spectral crossfade so transition is not a noticeable acoustic event
  const crossfadeMin = 2;
  // Long dB-linear fade-out: 7 min for 30m preset, 10 min for >= 45m presets
  const fadeOutMin = totalMin <= 35 ? 7 : 10;

  const maskingEndMs = Math.round(maskingMin * 60_000);
  const crossfadeEndMs = Math.round((maskingMin + crossfadeMin) * 60_000);
  const fadeOutMs = Math.round(fadeOutMin * 60_000);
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
    // Equal-power crossfade while gently lowering target level by settleGainDb (-4 dB)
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
      phaseLabel: PHASE_LABELS.settle,
      elapsedMs,
      remainingMs,
      primaryGainDb: -120,
      secondaryGainDb: schedule.settleGainDb,
      primaryGainLinear: 0,
      secondaryGainLinear: settleLin,
    };
  }

  // Phase 3: Long dB-linear fade to silence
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
  startColor: "pink" | "white" = "pink"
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
