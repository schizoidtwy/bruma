import { SYSTEM_CLOCK, type Clock } from "../timer/sleepTimer.ts";
import type {
  FocusPhase,
  FocusPresetId,
  FocusSessionSnapshot,
  FocusSoundOption,
} from "../types.ts";

/**
 * Evidence-based Focus Session State Machine ("Modo Foco").
 *
 * - Keeps noise spectrally steady during each work block (no mid-block color shifts that
 *   would trigger an orienting response).
 * - Presets: 25/5, 50/10 (structured breaks reduce fatigue and improve mood, Biwer et al. 2023),
 *   and Continuous (no timer, pure masking).
 * - Gentle 6s fade-out signals end of focus block; silent break runs on wall-clock time;
 *   defaults to wait-for-tap after break (protects flow & satisfies iOS user-gesture audio rules),
 *   plus a "+5 min" extension button.
 */

export interface FocusPresetSpec {
  readonly id: FocusPresetId;
  readonly label: string;
  readonly focusMs: number;
  readonly breakMs: number;
}

export const FOCUS_PRESETS: Record<FocusPresetId, FocusPresetSpec> = {
  "25-5": { id: "25-5", label: "25 / 5", focusMs: 25 * 60_000, breakMs: 5 * 60_000 },
  "50-10": { id: "50-10", label: "50 / 10", focusMs: 50 * 60_000, breakMs: 10 * 60_000 },
  continuous: { id: "continuous", label: "Contínuo", focusMs: 0, breakMs: 0 },
};

export const FOCUS_FADE_OUT_MS = 6_000;
export const FOCUS_EXTEND_MS = 5 * 60_000;

export const FOCUS_PHASE_LABELS: Record<FocusPhase, string> = {
  idle: "Pronto para focar",
  focus: "Foco contínuo",
  fading: "Encerrando bloco…",
  break: "Pausa silenciosa",
  "awaiting-resume": "Pausa encerrada · toque p/ continuar",
};

export interface FocusEvaluationResult {
  readonly snapshot: FocusSessionSnapshot;
  readonly enteredFading: boolean;
  readonly enteredBreak: boolean;
  readonly breakFinished: boolean;
}

export class FocusSession {
  private readonly clock: Clock;
  private presetId: FocusPresetId;
  private sound: FocusSoundOption;
  private phase: FocusPhase = "idle";
  private paused = false;
  private focusDurationMs: number;
  private breakDurationMs: number;
  private fadeOutMs = FOCUS_FADE_OUT_MS;
  private endAtMs: number | null = null;
  private remainingMs: number;
  private completedBlocks = 0;
  private extensionsUsed = 0;

  constructor(
    presetId: FocusPresetId = "25-5",
    sound: FocusSoundOption = "speech-mask",
    clock: Clock = SYSTEM_CLOCK
  ) {
    this.clock = clock;
    this.presetId = presetId;
    this.sound = sound;
    const preset = FOCUS_PRESETS[presetId];
    this.focusDurationMs = preset.focusMs;
    this.breakDurationMs = preset.breakMs;
    this.remainingMs = preset.focusMs;
  }

  configure(presetId: FocusPresetId, sound?: FocusSoundOption): FocusSessionSnapshot {
    this.presetId = presetId;
    if (sound) this.sound = sound;
    const preset = FOCUS_PRESETS[presetId];
    this.focusDurationMs = preset.focusMs;
    this.breakDurationMs = preset.breakMs;
    this.fadeOutMs = FOCUS_FADE_OUT_MS;
    this.phase = "idle";
    this.paused = false;
    this.endAtMs = null;
    this.remainingMs = preset.focusMs;
    return this.getSnapshot();
  }

  setSound(sound: FocusSoundOption): FocusSessionSnapshot {
    this.sound = sound;
    return this.getSnapshot();
  }

  start(customFocusMs?: number, customBreakMs?: number): FocusSessionSnapshot {
    const preset = FOCUS_PRESETS[this.presetId];
    const focusMs = customFocusMs !== undefined ? Math.max(0, Math.round(customFocusMs)) : preset.focusMs;
    const breakMs = customBreakMs !== undefined ? Math.max(0, Math.round(customBreakMs)) : preset.breakMs;

    this.focusDurationMs = focusMs;
    this.breakDurationMs = breakMs;
    this.fadeOutMs = focusMs > 0 ? Math.min(FOCUS_FADE_OUT_MS, Math.max(1_000, Math.floor(focusMs * 0.3))) : 0;
    this.paused = false;

    if (focusMs === 0) {
      // Continuous masking mode (no timer)
      this.phase = "focus";
      this.endAtMs = null;
      this.remainingMs = 0;
      return this.getSnapshot();
    }

    const now = this.clock.now();
    this.phase = "focus";
    this.remainingMs = focusMs;
    this.endAtMs = now + focusMs;
    return this.getSnapshot();
  }

  pause(): FocusSessionSnapshot {
    if (this.phase === "idle" || this.phase === "awaiting-resume" || this.paused) {
      return this.getSnapshot();
    }
    const now = this.clock.now();
    if (this.endAtMs !== null) {
      this.remainingMs = Math.max(0, this.endAtMs - now);
    }
    this.endAtMs = null;
    this.paused = true;
    return this.getSnapshot();
  }

  resume(): FocusSessionSnapshot {
    if (!this.paused) {
      return this.getSnapshot();
    }
    this.paused = false;
    if (this.focusDurationMs === 0 && this.phase === "focus") {
      this.endAtMs = null;
      return this.getSnapshot();
    }
    const now = this.clock.now();
    this.endAtMs = now + this.remainingMs;
    if (this.phase === "fading" && this.remainingMs > this.fadeOutMs) {
      this.phase = "focus";
    }
    return this.getSnapshot();
  }

  /**
   * Adds +5 min (or custom ms) to the current focus block — works mid-focus, mid-fade,
   * or right after entering break so users are never cut off mid-flow.
   */
  extend(extraMs = FOCUS_EXTEND_MS): FocusSessionSnapshot {
    if (this.focusDurationMs === 0) {
      return this.getSnapshot();
    }
    const safeExtra = Math.max(1_000, Math.round(extraMs));
    const now = this.clock.now();
    this.extensionsUsed += 1;

    if (this.phase === "focus" || this.phase === "fading") {
      const currentRem = this.paused
        ? this.remainingMs
        : this.endAtMs !== null
          ? Math.max(0, this.endAtMs - now)
          : 0;
      this.remainingMs = currentRem + safeExtra;
      this.phase = "focus";
      this.endAtMs = this.paused ? null : now + this.remainingMs;
      return this.getSnapshot();
    }

    // Extending from break or awaiting-resume restarts focus for +5 min immediately
    this.paused = false;
    this.phase = "focus";
    this.remainingMs = safeExtra;
    this.endAtMs = now + safeExtra;
    return this.getSnapshot();
  }

  skipBreak(): FocusSessionSnapshot {
    if (this.phase !== "break" && this.phase !== "awaiting-resume") {
      return this.getSnapshot();
    }
    return this.start(this.focusDurationMs, this.breakDurationMs);
  }

  reset(): FocusSessionSnapshot {
    const preset = FOCUS_PRESETS[this.presetId];
    this.phase = "idle";
    this.paused = false;
    this.endAtMs = null;
    this.focusDurationMs = preset.focusMs;
    this.breakDurationMs = preset.breakMs;
    this.remainingMs = preset.focusMs;
    return this.getSnapshot();
  }

  evaluate(nowOverride?: number): FocusEvaluationResult {
    if (this.paused || this.phase === "idle" || this.phase === "awaiting-resume") {
      return {
        snapshot: this.getSnapshot(),
        enteredFading: false,
        enteredBreak: false,
        breakFinished: false,
      };
    }

    // Continuous mode never expires
    if (this.focusDurationMs === 0 && this.phase === "focus") {
      return {
        snapshot: this.getSnapshot(),
        enteredFading: false,
        enteredBreak: false,
        breakFinished: false,
      };
    }

    const now = nowOverride ?? this.clock.now();
    const rem = this.endAtMs !== null ? Math.max(0, this.endAtMs - now) : 0;
    this.remainingMs = rem;

    if (this.phase === "focus" || this.phase === "fading") {
      if (rem <= 0) {
        this.completedBlocks += 1;
        if (this.breakDurationMs > 0) {
          this.phase = "break";
          this.remainingMs = this.breakDurationMs;
          this.endAtMs = now + this.breakDurationMs;
        } else {
          this.phase = "awaiting-resume";
          this.remainingMs = 0;
          this.endAtMs = null;
        }
        return {
          snapshot: this.getSnapshot(),
          enteredFading: false,
          enteredBreak: true,
          breakFinished: false,
        };
      }

      if (this.phase === "focus" && this.fadeOutMs > 0 && rem <= this.fadeOutMs) {
        this.phase = "fading";
        return {
          snapshot: this.getSnapshot(),
          enteredFading: true,
          enteredBreak: false,
          breakFinished: false,
        };
      }

      return {
        snapshot: this.getSnapshot(),
        enteredFading: false,
        enteredBreak: false,
        breakFinished: false,
      };
    }

    // Break phase (silent)
    if (this.phase === "break" && rem <= 0) {
      this.phase = "awaiting-resume";
      this.remainingMs = 0;
      this.endAtMs = null;
      return {
        snapshot: this.getSnapshot(),
        enteredFading: false,
        enteredBreak: false,
        breakFinished: true,
      };
    }

    return {
      snapshot: this.getSnapshot(),
      enteredFading: false,
      enteredBreak: false,
      breakFinished: false,
    };
  }

  getSnapshot(): FocusSessionSnapshot {
    return {
      presetId: this.presetId,
      sound: this.sound,
      phase: this.phase,
      phaseLabel:
        this.phase === "focus" && this.focusDurationMs === 0
          ? "Foco contínuo"
          : this.phase === "focus"
            ? "Em foco"
            : FOCUS_PHASE_LABELS[this.phase],
      paused: this.paused,
      focusDurationMs: this.focusDurationMs,
      breakDurationMs: this.breakDurationMs,
      remainingMs: this.remainingMs,
      completedBlocks: this.completedBlocks,
      extensionsUsed: this.extensionsUsed,
    };
  }
}

export function createIdleFocusSessionSnapshot(
  presetId: FocusPresetId = "25-5",
  sound: FocusSoundOption = "speech-mask"
): FocusSessionSnapshot {
  return new FocusSession(presetId, sound).getSnapshot();
}
