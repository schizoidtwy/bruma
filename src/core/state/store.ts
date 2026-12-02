import type { AppState, ActiveEngineKind, ChannelMode, EnginePreference, NoiseColor } from "../types.ts";
import { SleepTimer } from "../timer/sleepTimer.ts";

export type StoreListener = (state: AppState) => void;

export interface InitialStateOverrides {
  readonly color?: NoiseColor;
  readonly volume?: number;
  readonly channels?: ChannelMode;
  readonly enginePreference?: EnginePreference;
  readonly activeEngine?: ActiveEngineKind;
  readonly debugEnabled?: boolean;
}

export function createInitialState(overrides: InitialStateOverrides = {}): AppState {
  const idleTimer = new SleepTimer().getSnapshot();
  return {
    color: overrides.color ?? "pink",
    status: "idle",
    volume: overrides.volume ?? 0.55,
    channels: overrides.channels ?? 2,
    enginePreference: overrides.enginePreference ?? "auto",
    activeEngine: overrides.activeEngine ?? "html-audio",
    timer: idleTimer,
    debugEnabled: overrides.debugEnabled ?? false,
    errorMessage: null,
    generatedCacheKeys: [],
  };
}

/**
 * Tiny reactive state store (~50 LOC) with zero dependencies.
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
