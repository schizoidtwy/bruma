import { SLEEP_PROGRAM_PRESETS_MIN } from "../sleep/sleepProgram.ts";
import type { FocusPresetId, PlaybackMode, SoundSource } from "../types.ts";

/**
 * Deep-link / PWA-shortcut intent parsed from a query string, e.g.
 * `?mode=sleep&min=45`, `?mode=focus&preset=25-5`, `?mode=manual&sound=rain`.
 * Only preselects: browsers forbid starting audio without a user gesture.
 */
export interface LaunchIntent {
  readonly mode: PlaybackMode;
  readonly sleepMinutes?: number;
  readonly focusPreset?: FocusPresetId;
  readonly sound?: SoundSource;
}

const MODE_ALIASES: Readonly<Record<string, PlaybackMode>> = {
  sleep: "auto-sleep",
  "auto-sleep": "auto-sleep",
  focus: "focus",
  manual: "manual",
};
const FOCUS_PRESETS: readonly string[] = ["25-5", "50-10", "continuous"];
const SOUNDS: readonly string[] = ["white", "pink", "brown", "waves", "rain"];

/** Query keys consumed by `parseLaunchParams` (stripped from the URL after launch). */
export const LAUNCH_PARAM_KEYS = ["mode", "min", "preset", "sound"] as const;

export function parseLaunchParams(search: string): LaunchIntent | null {
  const params = new URLSearchParams(search);
  const mode = MODE_ALIASES[params.get("mode") ?? ""];
  if (!mode) return null;

  if (mode === "auto-sleep") {
    const min = Number(params.get("min"));
    return (SLEEP_PROGRAM_PRESETS_MIN as readonly number[]).includes(min)
      ? { mode, sleepMinutes: min }
      : { mode };
  }
  if (mode === "focus") {
    const preset = params.get("preset") ?? "";
    return FOCUS_PRESETS.includes(preset) ? { mode, focusPreset: preset as FocusPresetId } : { mode };
  }
  const sound = params.get("sound") ?? "";
  return SOUNDS.includes(sound) ? { mode, sound: sound as SoundSource } : { mode };
}
