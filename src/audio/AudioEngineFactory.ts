import type { TelemetryCollector } from "../core/telemetry/collector.ts";
import type { ActiveEngineKind, EnginePreference } from "../core/types.ts";
import type { AudioEnginePort, EngineCallbacks } from "./AudioEnginePort.ts";
import { HtmlAudioEngine } from "./HtmlAudioEngine.ts";
import { WebAudioEngine } from "./WebAudioEngine.ts";

export interface DeviceProfile {
  readonly isIOS: boolean;
  readonly isAndroid: boolean;
  readonly isMobile: boolean;
}

export function detectDeviceProfile(ua: string = navigator.userAgent): DeviceProfile {
  const isIOS =
    /iPad|iPhone|iPod/i.test(ua) ||
    (typeof navigator !== "undefined" &&
      navigator.platform === "MacIntel" &&
      navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  return {
    isIOS,
    isAndroid,
    isMobile: isIOS || isAndroid,
  };
}

/**
 * Resolves the optimal playback engine:
 * - Mobile (iOS/Android): HtmlAudioEngine (lock-screen safe + media notification)
 * - Desktop: WebAudioEngine (sample-accurate gapless + smooth GainNode ramps)
 */
export function resolveEngineKind(
  preference: EnginePreference,
  profile: DeviceProfile = detectDeviceProfile()
): ActiveEngineKind {
  if (preference === "html-audio" || preference === "web-audio") {
    return preference;
  }
  return profile.isMobile ? "html-audio" : "web-audio";
}

export function createAudioEngine(
  kind: ActiveEngineKind,
  callbacks: EngineCallbacks,
  telemetry: TelemetryCollector
): AudioEnginePort {
  if (kind === "web-audio") {
    return new WebAudioEngine(callbacks, telemetry);
  }
  return new HtmlAudioEngine(callbacks, telemetry);
}
