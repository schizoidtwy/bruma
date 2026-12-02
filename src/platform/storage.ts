import type { ChannelMode, EnginePreference, NoiseColor } from "../core/types.ts";

const STORAGE_KEY = "bruma.preferences.v1";

export interface PersistedPreferences {
  readonly color?: NoiseColor;
  readonly volume?: number;
  readonly channels?: ChannelMode;
  readonly enginePreference?: EnginePreference;
  readonly debugEnabled?: boolean;
}

export function loadPreferences(): PersistedPreferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const prefs: {
      color?: NoiseColor;
      volume?: number;
      channels?: ChannelMode;
      enginePreference?: EnginePreference;
      debugEnabled?: boolean;
    } = {};

    if (parsed.color === "white" || parsed.color === "pink" || parsed.color === "brown") {
      prefs.color = parsed.color;
    }
    if (typeof parsed.volume === "number" && Number.isFinite(parsed.volume)) {
      prefs.volume = Math.max(0, Math.min(1, parsed.volume));
    }
    if (parsed.channels === 1 || parsed.channels === 2) {
      prefs.channels = parsed.channels;
    }
    if (
      parsed.enginePreference === "auto" ||
      parsed.enginePreference === "html-audio" ||
      parsed.enginePreference === "web-audio"
    ) {
      prefs.enginePreference = parsed.enginePreference;
    }
    if (typeof parsed.debugEnabled === "boolean") {
      prefs.debugEnabled = parsed.debugEnabled;
    }
    return prefs;
  } catch {
    return {};
  }
}

export function savePreferences(prefs: PersistedPreferences): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore private-mode / quota storage failures
  }
}
