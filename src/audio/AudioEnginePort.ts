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
