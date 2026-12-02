export type NoiseColor = "white" | "pink" | "brown";

export type EnginePreference = "auto" | "html-audio" | "web-audio";

export type ActiveEngineKind = "html-audio" | "web-audio";

export type PlaybackStatus = "idle" | "generating" | "playing" | "paused" | "fading" | "error";

export type TimerPhase = "idle" | "running" | "paused" | "fading" | "completed";

export type ChannelMode = 1 | 2;

export type TelemetryCategory =
  | "lifecycle"
  | "dsp"
  | "audio"
  | "timer"
  | "platform"
  | "ui"
  | "error";

export interface NoisePresetSpec {
  readonly color: NoiseColor;
  readonly label: string;
  readonly subtitle: string;
  readonly defaultDurationSec: number;
  readonly seed: number;
  readonly targetLufs: number;
}

export interface DspBufferStats {
  readonly color: NoiseColor;
  readonly sampleRate: number;
  readonly channels: ChannelMode;
  readonly durationSec: number;
  readonly frameCount: number;
  readonly generationMs: number;
  readonly byteLength: number;
  readonly dcOffset: number;
  readonly rmsDb: number;
  readonly peakDbfs: number;
  readonly kWeightedLufs: number;
  readonly appliedGainDb: number;
  readonly seamDeltaMax: number;
  readonly internalDeltaP99: number;
}

export interface GeneratedNoiseAsset {
  readonly color: NoiseColor;
  readonly sampleRate: number;
  readonly channels: ChannelMode;
  readonly loopDurationSec: number;
  readonly fadeDurationSec: number;
  readonly loopWav: ArrayBuffer;
  readonly fadeWav: ArrayBuffer;
  readonly loopPcm: Int16Array;
  readonly stats: DspBufferStats;
}

export interface GenerateAssetOptions {
  readonly color: NoiseColor;
  readonly sampleRate?: number;
  readonly channels?: ChannelMode;
  readonly loopDurationSec?: number;
  readonly fadeDurationSec?: number;
  readonly seed?: number;
  readonly targetLufs?: number;
}

export interface TimerSnapshot {
  readonly phase: TimerPhase;
  readonly durationMs: number;
  readonly remainingMs: number;
  readonly fadeOutMs: number;
  readonly endAtMs: number | null;
  readonly lastTickAtMs: number | null;
  readonly tickCount: number;
  readonly lastDriftMs: number;
  readonly maxDriftMs: number;
}

export interface EngineDiagnostics {
  readonly kind: ActiveEngineKind;
  readonly isPlaying: boolean;
  readonly isFading: boolean;
  readonly volume: number;
  readonly volumeControllable: boolean;
  readonly currentTimeSec: number;
  readonly durationSec: number;
  readonly readyState: number;
  readonly loop: boolean;
  readonly audioContextState?: string;
  readonly sampleRate?: number;
  readonly baseLatencyMs?: number;
  readonly outputLatencyMs?: number;
  readonly blobUrlActive?: boolean;
  readonly heartbeatCount: number;
  readonly errorCount: number;
  readonly lastError: string | null;
}

export interface PlatformDiagnostics {
  readonly isSecureContext: boolean;
  readonly visibilityState: string;
  readonly online: boolean;
  readonly isStandalonePwa: boolean;
  readonly isIOS: boolean;
  readonly isAndroid: boolean;
  readonly audioSessionSupported: boolean;
  readonly audioSessionType: string | null;
  readonly mediaSessionSupported: boolean;
  readonly serviceWorkerStatus: "pending" | "registered" | "unsupported" | "insecure-context" | "error";
  readonly hardwareConcurrency: number;
  readonly deviceMemoryGb: number | null;
}

export interface PerformanceDiagnostics {
  readonly jsHeapUsedMb: number | null;
  readonly jsHeapTotalMb: number | null;
  readonly jsHeapLimitMb: number | null;
  readonly longTaskCount: number;
  readonly maxLongTaskMs: number;
  readonly fpsEstimate: number | null;
}

export interface TelemetryCounters {
  readonly playCount: number;
  readonly colorSwitches: number;
  readonly fadeTriggers: number;
  readonly visibilityHiddenCount: number;
  readonly audioErrors: number;
  readonly workerGenerations: number;
  readonly cacheHits: number;
}

export interface TelemetryEvent {
  readonly id: number;
  readonly ts: string;
  readonly monoMs: number;
  readonly category: TelemetryCategory;
  readonly name: string;
  readonly data?: Record<string, unknown>;
}

export interface AppState {
  readonly color: NoiseColor;
  readonly status: PlaybackStatus;
  readonly volume: number;
  readonly channels: ChannelMode;
  readonly enginePreference: EnginePreference;
  readonly activeEngine: ActiveEngineKind;
  readonly timer: TimerSnapshot;
  readonly debugEnabled: boolean;
  readonly errorMessage: string | null;
  readonly generatedCacheKeys: readonly string[];
}

export interface DebugSnapshot {
  readonly meta: {
    readonly appVersion: string;
    readonly capturedAtIso: string;
    readonly uptimeMs: number;
    readonly userAgent: string;
  };
  readonly state: AppState;
  readonly dsp: {
    readonly lastGeneration: DspBufferStats | null;
    readonly workerSupported: boolean;
    readonly workerGenerations: number;
    readonly cacheHits: number;
  };
  readonly audio: EngineDiagnostics;
  readonly timer: TimerSnapshot;
  readonly platform: PlatformDiagnostics;
  readonly performance: PerformanceDiagnostics;
  readonly counters: TelemetryCounters;
  readonly recentEvents: readonly TelemetryEvent[];
}
