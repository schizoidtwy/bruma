import type { ChannelMode, DebugSnapshot, EnginePreference, TelemetryEvent } from "../core/types.ts";

export interface BrumaDebugBridge {
  getSnapshot(): DebugSnapshot;
  exportJson(): string;
  getEvents(limit?: number): readonly TelemetryEvent[];
  clearEvents(): void;
  setEngine(pref: EnginePreference): Promise<void>;
  setChannels(channels: ChannelMode): Promise<void>;
  triggerTimer(durationSec: number, fadeOutSec?: number): void;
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
