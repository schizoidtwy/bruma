import type { TelemetryCollector } from "../core/telemetry/collector.ts";

interface NavigatorWithAudioSession extends Navigator {
  audioSession?: {
    type: string;
  };
}

export interface AudioSessionInfo {
  readonly supported: boolean;
  readonly type: string | null;
}

/**
 * Configures iOS 17+ Web AudioSession API to "playback" so audio continues
 * predictably even when the physical silent/ring switch is toggled.
 */
export function configureAudioSession(telemetry: TelemetryCollector): AudioSessionInfo {
  const nav = navigator as NavigatorWithAudioSession;
  if (!nav.audioSession) {
    return { supported: false, type: null };
  }
  try {
    nav.audioSession.type = "playback";
    telemetry.record("platform", "audio_session.configured", { type: nav.audioSession.type });
    return { supported: true, type: nav.audioSession.type };
  } catch (err) {
    telemetry.record("platform", "audio_session.error", {
      message: err instanceof Error ? err.message : String(err),
    });
    return { supported: true, type: nav.audioSession.type ?? null };
  }
}
