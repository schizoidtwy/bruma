import { NOISE_PRESETS } from "../core/dsp/presets.ts";
import type { TelemetryCollector } from "../core/telemetry/collector.ts";
import type { SoundSource } from "../core/types.ts";

export interface MediaSessionHandlers {
  readonly onPlay: () => void;
  readonly onPause: () => void;
  readonly onStop: () => void;
}

export class MediaSessionAdapter {
  readonly supported: boolean;
  private readonly telemetry: TelemetryCollector;

  constructor(handlers: MediaSessionHandlers, telemetry: TelemetryCollector) {
    this.telemetry = telemetry;
    this.supported = typeof navigator !== "undefined" && "mediaSession" in navigator;

    if (!this.supported) return;

    const actions: Array<[MediaSessionAction, () => void]> = [
      ["play", handlers.onPlay],
      ["pause", handlers.onPause],
      ["stop", handlers.onStop],
    ];

    for (const [action, fn] of actions) {
      try {
        navigator.mediaSession.setActionHandler(action, () => {
          this.telemetry.record("platform", `media_session.${action}`);
          fn();
        });
      } catch {
        // Some browsers ignore unsupported actions like "stop"
      }
    }
  }

  /** Optional localized title provider (set by the composition root). */
  titleFor: ((source: SoundSource) => string) | null = null;

  updateMetadata(source: SoundSource): void {
    if (!this.supported || typeof MediaMetadata === "undefined") return;
    const preset = NOISE_PRESETS[source];
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: this.titleFor?.(source) ?? `Ruído ${preset.label}`,
        artist: "Bruma",
        album: "Som Ambiente",
        artwork: [
          {
            src: "./icons/icon.svg",
            sizes: "512x512",
            type: "image/svg+xml",
          },
        ],
      });
    } catch {
      // Ignore metadata failures in restricted contexts
    }
  }

  setPlaybackState(state: MediaSessionPlaybackState): void {
    if (!this.supported) return;
    try {
      navigator.mediaSession.playbackState = state;
    } catch {
      // Ignore
    }
  }
}
