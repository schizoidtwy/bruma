import { NEUTRAL_TONE } from "../dsp/presets.ts";
import { createIdleFocusSessionSnapshot } from "../focus/focusSession.ts";
import { createIdleSleepProgramSnapshot, DEFAULT_SLEEP_PROGRAM_MIN } from "../sleep/sleepProgram.ts";
import { createEmptySessionTotals } from "../telemetry/sessionStats.ts";
import { SleepTimer } from "../timer/sleepTimer.ts";
import type {
  LayerMix,
  ToneShape,
  ActiveEngineKind,
  AppState,
  ChannelMode,
  EnginePreference,
  FocusPresetId,
  FocusSoundOption,
  Locale,
  NoiseColor,
  PlaybackMode,
  SessionTotals,
  SoundSource,
  SpectralProfile,
} from "../types.ts";

export type StoreListener = (state: AppState) => void;

export interface InitialStateOverrides {
  readonly mode?: PlaybackMode;
  readonly color?: SoundSource;
  readonly tone?: ToneShape;
  readonly layer?: LayerMix | null;
  readonly locale?: Locale;
  readonly sessionTotals?: SessionTotals;
  readonly spectralProfile?: SpectralProfile;
  readonly volume?: number;
  readonly channels?: ChannelMode;
  readonly enginePreference?: EnginePreference;
  readonly activeEngine?: ActiveEngineKind;
  readonly sleepPresetMinutes?: number;
  readonly sleepStartColor?: NoiseColor;
  readonly focusPresetId?: FocusPresetId;
  readonly focusSound?: FocusSoundOption;
  readonly oledMode?: boolean;
  readonly focusBreakAlert?: boolean;
  readonly debugEnabled?: boolean;
}

export function createInitialState(overrides: InitialStateOverrides = {}): AppState {
  const idleTimer = new SleepTimer().getSnapshot();
  const sleepProgram = createIdleSleepProgramSnapshot(
    overrides.sleepPresetMinutes ?? DEFAULT_SLEEP_PROGRAM_MIN,
    overrides.sleepStartColor ?? "pink"
  );
  const focusSession = createIdleFocusSessionSnapshot(
    overrides.focusPresetId ?? "25-5",
    overrides.focusSound ?? "speech-mask"
  );

  return {
    mode: overrides.mode ?? "auto-sleep",
    color: overrides.color ?? "pink",
    tone: overrides.tone ?? NEUTRAL_TONE,
    layer: overrides.layer ?? null,
    locale: overrides.locale ?? "pt",
    spectralProfile: overrides.spectralProfile ?? "sleep",
    status: "idle",
    volume: overrides.volume ?? 0.45,
    channels: overrides.channels ?? 2,
    enginePreference: overrides.enginePreference ?? "auto",
    activeEngine: overrides.activeEngine ?? "html-audio",
    timer: idleTimer,
    sleepProgram,
    focusSession,
    oledMode: overrides.oledMode ?? false,
    focusBreakAlert: overrides.focusBreakAlert ?? false,
    updateAvailable: false,
    debugEnabled: overrides.debugEnabled ?? false,
    errorMessage: null,
    generatedCacheKeys: [],
    sessionTotals: overrides.sessionTotals ?? createEmptySessionTotals(),
  };
}

/**
 * Tiny reactive state store (~55 LOC) with zero dependencies.
 */
export class AppStore {
  private state: AppState;
  private readonly listeners = new Set<StoreListener>();

  constructor(initial: AppState) {
    this.state = initial;
  }

  getState(): AppState {
    return this.state;
  }

  patch(partial: Partial<AppState>): AppState {
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) {
      listener(this.state);
    }
    return this.state;
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
