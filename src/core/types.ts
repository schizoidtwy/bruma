export type NoiseColor = "white" | "pink" | "brown";

/** Procedural natural textures built from filtered noise (Manual mode only). */
export type TextureId = "waves" | "rain";

/** Anything Manual mode can loop: a basic noise color or a texture. */
export type SoundSource = NoiseColor | TextureId;

/**
 * Manual-mode tone shaping, baked into the loop by the worker (zero playback CPU).
 * `tiltDbPerOct` = continuous spectral slope 0 (white) .. 6 (brown) dB/octave; null keeps the
 * selected color's own preset generator. Bass/treble are RBJ shelves in dB (±6).
 */
export interface ToneShape {
  readonly tiltDbPerOct: number | null;
  readonly bassDb: number;
  readonly trebleDb: number;
}

/** Optional second layer mixed into the Manual loop (`share` 0..1 = power share of the layer). */
export interface LayerMix {
  readonly source: SoundSource;
  readonly share: number;
}

/** UI language. */
export type Locale = "pt" | "en";

export type SpectralProfile = "sleep" | "pure" | "focus-speech";

export type PlaybackMode = "manual" | "auto-sleep" | "focus";

export type FocusSoundOption = "speech-mask" | "pink" | "brown" | "white";

export type FocusPresetId = "25-5" | "50-10" | "continuous";

export type FocusPhase = "idle" | "focus" | "fading" | "break" | "awaiting-resume";

export type SleepProgramPhase = "idle" | "masking" | "crossfade" | "settle" | "fadeout" | "completed";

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
  | "sleep"
  | "focus"
  | "platform"
  | "ui"
  | "error";

export interface NoisePresetSpec {
  readonly color: SoundSource;
  readonly label: string;
  readonly sleepLabel: string;
  readonly subtitle: string;
  readonly defaultDurationSec: number;
  readonly seed: number;
  readonly targetLufs: number;
  /** Perceptual loudness trim (dB) applied in sleep profile on top of BS.1770 K-weighting. */
  readonly sleepLoudnessTrimDb: number;
  /** 2nd-order Butterworth high-pass cutoff (Hz) in sleep profile. */
  readonly sleepHighPassHz: number;
  /** 2nd-order Butterworth low-pass cutoff (Hz) in sleep profile (null = no LPF). */
  readonly sleepLowPassHz: number | null;
  /** Preset-specific default sample rate (textures use 32 kHz to keep 120 s loops light). */
  readonly sampleRate?: number;
}

export interface DspBufferStats {
  readonly color: SoundSource;
  readonly spectralProfile: SpectralProfile;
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
  readonly highPassHz: number | null;
  readonly lowPassHz: number | null;
  /** Present only when a custom tilt / shelves / second layer was rendered. */
  readonly tone?: ToneShape;
  readonly layer?: LayerMix;
  readonly seamDeltaMax: number;
  readonly internalDeltaP99: number;
}

export interface GeneratedNoiseAsset {
  readonly color: SoundSource;
  readonly spectralProfile: SpectralProfile;
  readonly sampleRate: number;
  readonly channels: ChannelMode;
  readonly loopDurationSec: number;
  readonly fadeDurationSec: number;
  readonly loopWav: ArrayBuffer;
  readonly fadeWav: ArrayBuffer;
  readonly loopPcm: Int16Array;
  readonly stats: DspBufferStats;
  /**
   * > 0 when `loopWav` was rendered for player relay (iOS/HTMLAudio): equal-power fade-in over
   * its first and fade-out over its last `relayFadeSec`. `loopPcm` is always the plain loop.
   */
  readonly relayFadeSec?: number;
}

export interface GenerateAssetOptions {
  readonly color: SoundSource;
  readonly spectralProfile?: SpectralProfile;
  readonly sampleRate?: number;
  readonly channels?: ChannelMode;
  readonly loopDurationSec?: number;
  readonly loopGainDb?: number;
  readonly fadeDurationSec?: number;
  readonly fadeSampleRate?: number;
  readonly fadeMono?: boolean;
  readonly fadeGainDb?: number;
  readonly seed?: number;
  readonly targetLufs?: number;
  readonly tone?: ToneShape;
  readonly layer?: LayerMix | null;
  /** Render `loopWav` with relay fades of this length (s) for overlapped player hand-offs. */
  readonly relayFadeSec?: number;
}

export interface SleepProgramSchedule {
  readonly totalMs: number;
  readonly startColor: NoiseColor;
  readonly targetColor: "brown";
  readonly maskingEndMs: number;
  readonly crossfadeEndMs: number;
  readonly settleEndMs: number;
  readonly settleGainDb: number;
  readonly fadeOutMs: number;
}

export interface SleepProgramSnapshot {
  readonly active: boolean;
  readonly paused: boolean;
  readonly presetMinutes: number;
  readonly startColor: NoiseColor;
  readonly phase: SleepProgramPhase;
  readonly phaseLabel: string;
  readonly elapsedMs: number;
  readonly remainingMs: number;
  readonly totalMs: number;
  readonly primaryGainDb: number;
  readonly secondaryGainDb: number;
  readonly primaryGainLinear: number;
  readonly secondaryGainLinear: number;
  readonly schedule: SleepProgramSchedule | null;
}

export interface FocusSessionSnapshot {
  readonly presetId: FocusPresetId;
  readonly sound: FocusSoundOption;
  readonly phase: FocusPhase;
  readonly phaseLabel: string;
  readonly paused: boolean;
  readonly focusDurationMs: number;
  readonly breakDurationMs: number;
  readonly remainingMs: number;
  readonly completedBlocks: number;
  readonly extensionsUsed: number;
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
  readonly autoSleepActive: boolean;
  readonly autoSleepTier: "none" | "web-audio-scheduled" | "html-audio-staged";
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
  /** HTMLAudio player relays performed (gapless looping on iOS). */
  readonly relayCount?: number;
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
  readonly sleepPhaseTransitions: number;
  readonly focusBlocksCompleted: number;
  readonly visibilityHiddenCount: number;
  readonly audioErrors: number;
  readonly workerGenerations: number;
  readonly cacheHits: number;
}

export interface SessionRecord {
  readonly id: string;
  readonly mode: PlaybackMode;
  readonly startedAtIso: string;
  readonly endedAtIso: string;
  readonly durationSec: number;
  readonly engine: ActiveEngineKind;
  readonly maxDriftMs: number;
  readonly audioErrors: number;
  readonly completed: boolean;
  readonly endReason: "completed" | "stopped" | "mode-switch" | "error";
}

/** Lifetime per-mode aggregate kept locally (never leaves the device). */
export interface ModeTotals {
  readonly sessions: number;
  readonly completed: number;
  readonly totalSec: number;
}

export interface SessionTotals {
  readonly sinceIso: string | null;
  readonly lastEndedIso: string | null;
  readonly byMode: Readonly<Record<PlaybackMode, ModeTotals>>;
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
  readonly mode: PlaybackMode;
  readonly color: SoundSource;
  /** Manual-mode tone shaping and second layer. */
  readonly tone: ToneShape;
  readonly layer: LayerMix | null;
  readonly locale: Locale;
  readonly spectralProfile: SpectralProfile;
  readonly status: PlaybackStatus;
  readonly volume: number;
  readonly channels: ChannelMode;
  readonly enginePreference: EnginePreference;
  readonly activeEngine: ActiveEngineKind;
  readonly timer: TimerSnapshot;
  readonly sleepProgram: SleepProgramSnapshot;
  readonly focusSession: FocusSessionSnapshot;
  readonly oledMode: boolean;
  readonly focusBreakAlert: boolean;
  readonly updateAvailable: boolean;
  readonly debugEnabled: boolean;
  readonly errorMessage: string | null;
  readonly generatedCacheKeys: readonly string[];
  readonly sessionTotals: SessionTotals;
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
  readonly sleepProgram: SleepProgramSnapshot;
  readonly focusSession: FocusSessionSnapshot;
  readonly sessionHistory: readonly SessionRecord[];
  readonly platform: PlatformDiagnostics;
  readonly performance: PerformanceDiagnostics;
  readonly counters: TelemetryCounters;
  readonly recentEvents: readonly TelemetryEvent[];
}
