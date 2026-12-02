import type { ActiveEngineKind, EngineDiagnostics, GeneratedNoiseAsset } from "../core/types.ts";

export interface EngineCallbacks {
  readonly onHeartbeat: () => void;
  readonly onEnded: () => void;
  readonly onError: (message: string) => void;
}

/**
 * Hexagonal portability port for audio playback.
 * Implemented by HtmlAudioEngine (iOS/mobile lock-screen safe), WebAudioEngine (desktop gapless),
 * and future native adapters (e.g., Capacitor AVAudioPlayer / ExoPlayer).
 */
export interface AudioEnginePort {
  readonly kind: ActiveEngineKind;
  loadAsset(asset: GeneratedNoiseAsset): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  stop(): void;
  setVolume(volume: number): void;
  startFadeOut(remainingMs: number): Promise<void>;
  getDiagnostics(): EngineDiagnostics;
  dispose(): void;
}
