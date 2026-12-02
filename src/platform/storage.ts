import type {
  ChannelMode,
  EnginePreference,
  FocusPresetId,
  FocusSoundOption,
  NoiseColor,
  PlaybackMode,
  SessionRecord,
  SpectralProfile,
} from "../core/types.ts";

const STORAGE_KEY = "bruma.preferences.v2";
const HISTORY_KEY = "bruma.sessions.v1";

export interface PersistedPreferences {
  readonly mode?: PlaybackMode;
  readonly color?: NoiseColor;
  readonly spectralProfile?: SpectralProfile;
  readonly volume?: number;
  readonly channels?: ChannelMode;
  readonly enginePreference?: EnginePreference;
  readonly sleepPresetMinutes?: number;
  readonly sleepStartColor?: NoiseColor;
  readonly focusPresetId?: FocusPresetId;
  readonly focusSound?: FocusSoundOption;
  readonly oledMode?: boolean;
  readonly focusBreakAlert?: boolean;
  readonly debugEnabled?: boolean;
}

export function loadPreferences(): PersistedPreferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const prefs: {
      mode?: PlaybackMode;
      color?: NoiseColor;
      spectralProfile?: SpectralProfile;
      volume?: number;
      channels?: ChannelMode;
      enginePreference?: EnginePreference;
      sleepPresetMinutes?: number;
      sleepStartColor?: NoiseColor;
      focusPresetId?: FocusPresetId;
      focusSound?: FocusSoundOption;
      oledMode?: boolean;
      focusBreakAlert?: boolean;
      debugEnabled?: boolean;
    } = {};

    if (parsed.mode === "manual" || parsed.mode === "auto-sleep" || parsed.mode === "focus") {
      prefs.mode = parsed.mode;
    }
    if (parsed.color === "white" || parsed.color === "pink" || parsed.color === "brown") {
      prefs.color = parsed.color;
    }
    if (parsed.spectralProfile === "sleep" || parsed.spectralProfile === "pure") {
      prefs.spectralProfile = parsed.spectralProfile;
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
    if (
      typeof parsed.sleepPresetMinutes === "number" &&
      [30, 45, 60, 90, 480].includes(parsed.sleepPresetMinutes)
    ) {
      prefs.sleepPresetMinutes = parsed.sleepPresetMinutes;
    }
    if (
      parsed.sleepStartColor === "pink" ||
      parsed.sleepStartColor === "white" ||
      parsed.sleepStartColor === "brown"
    ) {
      prefs.sleepStartColor = parsed.sleepStartColor;
    }
    if (
      parsed.focusPresetId === "25-5" ||
      parsed.focusPresetId === "50-10" ||
      parsed.focusPresetId === "continuous"
    ) {
      prefs.focusPresetId = parsed.focusPresetId;
    }
    if (
      parsed.focusSound === "speech-mask" ||
      parsed.focusSound === "pink" ||
      parsed.focusSound === "brown" ||
      parsed.focusSound === "white"
    ) {
      prefs.focusSound = parsed.focusSound;
    }
    if (typeof parsed.oledMode === "boolean") {
      prefs.oledMode = parsed.oledMode;
    }
    if (typeof parsed.focusBreakAlert === "boolean") {
      prefs.focusBreakAlert = parsed.focusBreakAlert;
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
    // Ignore storage failures
  }
}

export function loadSessionHistory(): readonly SessionRecord[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SessionRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveSessionHistory(records: readonly SessionRecord[]): void {
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(records));
  } catch {
    // Ignore storage failures
  }
}
