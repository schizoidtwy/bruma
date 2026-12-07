import type {
  ActiveEngineKind,
  EngineDiagnostics,
  GeneratedNoiseAsset,
  SleepProgramSchedule,
} from "../core/types.ts";

export interface EngineCallbacks {
  readonly onHeartbeat: () => void;
  readonly onEnded: () => void;
  readonly onError: (message: string) => void;
  readonly onExternalPause?: () => void;
  readonly onExternalPlay?: () => void;
}

/**
 * Hexagonal portability port for audio playback.
 * Supports both manual continuous looping and the multi-stage evidence-based Auto Sleep Program.
 */
export interface AudioEnginePort {
  readonly kind: ActiveEngineKind;
  /**
   * > 0 when the engine loops by overlapping players instead of a native loop (HTMLAudio):
   * loops must be requested with `relayFadeSec` so their WAV carries the relay fades.
   */
  readonly relayFadeSec?: number;
  /**
   * Unlocks every playback element for later background play() (iOS). Call synchronously inside
   * the user's tap, before any await (asset generation).
   */
  prime?(): void;
  loadAsset(asset: GeneratedNoiseAsset): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  stop(): void;
  setVolume(volume: number): void;
  startFadeOut(remainingMs: number): Promise<void>;
  startSleepProgram(
    primaryAsset: GeneratedNoiseAsset,
    secondaryAsset: GeneratedNoiseAsset,
    schedule: SleepProgramSchedule,
    elapsedMs: number,
    crossfadeBridgeWav?: ArrayBuffer | null
  ): Promise<void>;
  syncSleepProgram(schedule: SleepProgramSchedule, elapsedMs: number): void;
  getDiagnostics(): EngineDiagnostics;
  dispose(): void;
}
