import type { AudioEnginePort } from "../audio/AudioEnginePort.ts";
import type { CrossfadeBridgeOptions } from "../core/dsp/generateAsset.ts";
import type { AppStore } from "../core/state/store.ts";
import type { TelemetryCollector } from "../core/telemetry/collector.ts";
import type { Clock } from "../core/timer/sleepTimer.ts";
import type {
  ChannelMode,
  GenerateAssetOptions,
  GeneratedNoiseAsset,
  LayerMix,
  SessionRecord,
  SoundSource,
  SpectralProfile,
  ToneShape,
} from "../core/types.ts";

/** Manual-mode tone shaping + optional second layer baked into one loop. */
export interface SoundShape {
  readonly tone: ToneShape;
  readonly layer: LayerMix | null;
}

/** What woke the controller up to re-evaluate wall-clock timers. */
export type TickSource = "heartbeat" | "interval" | "visibility";

/** Off-thread noise generation (implemented by workers/NoiseWorkerClient). */
export interface NoiseGeneratorClientPort {
  isWorkerActive(): boolean;
  getCacheKeys(): readonly string[];
  getOrGenerate(options: GenerateAssetOptions): Promise<GeneratedNoiseAsset>;
  generateCrossfadeBridge(options: CrossfadeBridgeOptions): Promise<ArrayBuffer>;
  dispose(): void;
}

/** Lock-screen media controls (implemented by platform/MediaSessionAdapter). */
export interface MediaSessionPort {
  updateMetadata(source: SoundSource): void;
  setPlaybackState(state: "none" | "paused" | "playing"): void;
}

/**
 * Narrow, browser-free context the BrumaController hands to each mode runner.
 * Runners never touch `window`, platform adapters or the UI directly, so they stay
 * testable in Node and portable to native shells (enforced by tests/architecture.test.ts).
 */
export interface ModeContext {
  readonly store: AppStore;
  readonly telemetry: TelemetryCollector;
  readonly clock: Clock;
  readonly workerClient: NoiseGeneratorClientPort;
  readonly mediaSession: MediaSessionPort | null;
  /** Current engine; may be swapped at runtime by `setEnginePreference`. */
  engine(): AudioEnginePort;
  /** Generates (or reuses) a single looping asset and loads it into the engine. Null = already loaded / superseded. */
  ensureSingleAssetLoaded(
    color: SoundSource,
    channels: ChannelMode,
    spectralProfile: SpectralProfile,
    fadeDurationSec?: number,
    shape?: SoundShape
  ): Promise<GeneratedNoiseAsset | null>;
  /** Forces the next `ensureSingleAssetLoaded` to reload into the engine. */
  invalidateLoadedAsset(): void;
  /** Starts a new async load generation; earlier in-flight loads become stale. */
  nextLoadSequence(): number;
  isLatestLoad(seq: number): boolean;
  beginActiveSession(): void;
  finishActiveSession(completed: boolean, endReason: SessionRecord["endReason"]): void;
  startUiTick(): void;
  stopUiTick(): void;
  persist(): void;
  /** Optional end-of-break chime/notification (no-op when disabled or outside a browser). */
  notifyBreakFinished(): void;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
