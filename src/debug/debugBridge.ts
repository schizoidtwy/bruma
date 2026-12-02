import type {
  ChannelMode,
  DebugSnapshot,
  EnginePreference,
  NoiseColor,
  PlaybackMode,
  SpectralProfile,
  TelemetryEvent,
} from "../core/types.ts";

export interface BrumaDebugBridge {
  getSnapshot(): DebugSnapshot;
  exportJson(): string;
  getEvents(limit?: number): readonly TelemetryEvent[];
  clearEvents(): void;
  setEngine(pref: EnginePreference): Promise<void>;
  setChannels(channels: ChannelMode): Promise<void>;
  setSpectralProfile(profile: SpectralProfile): Promise<void>;
  setMode(mode: PlaybackMode): Promise<void>;
  triggerTimer(durationSec: number, fadeOutSec?: number): void;
  startAutoSleep(totalSec: number, startColor?: NoiseColor): Promise<void>;
  startFocusTest(focusSec: number, breakSec: number): Promise<void>;
  togglePanel(force?: boolean): void;
}

declare global {
  interface Window {
    __BRUMA_DEBUG__?: BrumaDebugBridge;
  }
}

export function attachDebugBridge(bridge: BrumaDebugBridge): void {
  window.__BRUMA_DEBUG__ = bridge;
}
