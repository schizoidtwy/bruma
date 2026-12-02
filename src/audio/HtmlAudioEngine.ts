import type { TelemetryCollector } from "../core/telemetry/collector.ts";
import type { EngineDiagnostics, GeneratedNoiseAsset } from "../core/types.ts";
import type { AudioEnginePort, EngineCallbacks } from "./AudioEnginePort.ts";

/**
 * Primary mobile & iOS lock-screen-safe audio engine.
 * Plays pre-rendered seamless PCM WAV Blobs on a single long-lived <audio loop> element.
 *
 * CRITICAL INVARIANT: NEVER wire this <audio> element into AudioContext.createMediaElementSource(),
 * because doing so causes iOS Safari to suspend playback when the screen locks.
 */
export class HtmlAudioEngine implements AudioEnginePort {
  readonly kind = "html-audio" as const;

  private readonly audio: HTMLAudioElement;
  private readonly callbacks: EngineCallbacks;
  private readonly telemetry: TelemetryCollector;
  private loopBlobUrl: string | null = null;
  private fadeBlobUrl: string | null = null;
  private currentAsset: GeneratedNoiseAsset | null = null;
  private isPlayingState = false;
  private isFadingState = false;
  private desiredVolume = 0.55;
  private volumeControllable = true;
  private heartbeatCount = 0;
  private errorCount = 0;
  private lastError: string | null = null;

  constructor(callbacks: EngineCallbacks, telemetry: TelemetryCollector) {
    this.callbacks = callbacks;
    this.telemetry = telemetry;

    this.audio = document.createElement("audio");
    this.audio.loop = true;
    this.audio.preload = "auto";
    this.audio.setAttribute("playsinline", "");
    this.audio.setAttribute("webkit-playsinline", "");

    this.bindEvents();
    this.probeVolumeControllability();
  }

  private probeVolumeControllability(): void {
    try {
      this.audio.volume = 0.5;
      // On iOS Safari, audio.volume is read-only and stays 1.0 regardless of assignment
      this.volumeControllable = Math.abs(this.audio.volume - 0.5) < 0.05;
      this.audio.volume = this.desiredVolume;
    } catch {
      this.volumeControllable = false;
    }
  }

  private bindEvents(): void {
    this.audio.addEventListener("timeupdate", () => {
      this.heartbeatCount += 1;
      this.callbacks.onHeartbeat();
    });

    this.audio.addEventListener("playing", () => {
      this.isPlayingState = true;
      this.telemetry.record("audio", "html_audio.playing", {
        loop: this.audio.loop,
        fading: this.isFadingState,
      });
    });

    this.audio.addEventListener("pause", () => {
      this.isPlayingState = false;
      this.telemetry.record("audio", "html_audio.pause", {
        ended: this.audio.ended,
        fading: this.isFadingState,
      });
    });

    this.audio.addEventListener("ended", () => {
      this.isPlayingState = false;
      this.isFadingState = false;
      this.telemetry.record("audio", "html_audio.ended");
      this.callbacks.onEnded();
    });

    this.audio.addEventListener("error", () => {
      const code = this.audio.error?.code ?? 0;
      const msg = this.audio.error?.message || `MediaError code ${code}`;
      this.errorCount += 1;
      this.lastError = msg;
      this.telemetry.increment("audioErrors");
      this.telemetry.record("error", "html_audio.error", { code, msg });
      this.callbacks.onError(msg);
    });
  }

  async loadAsset(asset: GeneratedNoiseAsset): Promise<void> {
    const wasPlaying = this.isPlayingState;
    this.revokeBlobUrls();

    this.currentAsset = asset;
    this.isFadingState = false;

    this.loopBlobUrl = URL.createObjectURL(new Blob([asset.loopWav], { type: "audio/wav" }));
    this.fadeBlobUrl = URL.createObjectURL(new Blob([asset.fadeWav], { type: "audio/wav" }));

    this.audio.loop = true;
    this.audio.src = this.loopBlobUrl;
    this.audio.volume = this.desiredVolume;
    this.audio.load();

    this.telemetry.record("audio", "html_audio.loaded", {
      color: asset.color,
      loopBytes: asset.loopWav.byteLength,
      fadeBytes: asset.fadeWav.byteLength,
      wasPlaying,
    });

    if (wasPlaying) {
      await this.play();
    }
  }

  async play(): Promise<void> {
    if (!this.loopBlobUrl) {
      throw new Error("No audio asset loaded in HtmlAudioEngine.");
    }
    if (this.isFadingState && this.audio.ended) {
      // Restore loop source when replaying after a completed fade-out
      this.isFadingState = false;
      this.audio.loop = true;
      this.audio.src = this.loopBlobUrl;
    }
    this.audio.volume = this.desiredVolume;
    await this.audio.play();
    this.isPlayingState = true;
  }

  pause(): void {
    this.audio.pause();
    this.isPlayingState = false;
  }

  stop(): void {
    this.audio.pause();
    this.isPlayingState = false;
    this.isFadingState = false;
    if (this.loopBlobUrl && this.audio.src !== this.loopBlobUrl) {
      this.audio.loop = true;
      this.audio.src = this.loopBlobUrl;
    }
    try {
      this.audio.currentTime = 0;
    } catch {
      // Ignore if media is not seekable yet
    }
  }

  setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.desiredVolume = clamped;
    try {
      this.audio.volume = clamped;
    } catch {
      // iOS read-only volume
    }
  }

  async startFadeOut(remainingMs: number): Promise<void> {
    if (!this.fadeBlobUrl || !this.currentAsset || this.isFadingState) {
      return;
    }
    this.isFadingState = true;
    const fadeSec = this.currentAsset.fadeDurationSec;
    const remainingSec = Math.max(0.2, remainingMs / 1000);
    const startOffsetSec = Math.max(0, fadeSec - remainingSec);

    this.audio.loop = false;
    this.audio.src = this.fadeBlobUrl;
    this.audio.volume = this.desiredVolume;

    this.telemetry.record("audio", "html_audio.fade_swap", {
      fadeSec,
      remainingSec: Number(remainingSec.toFixed(2)),
      startOffsetSec: Number(startOffsetSec.toFixed(2)),
    });

    try {
      if (startOffsetSec > 0.1) {
        this.audio.currentTime = startOffsetSec;
      }
    } catch {
      // Some browsers require metadata before seeking; start from 0 gracefully
    }

    await this.audio.play();
  }

  getDiagnostics(): EngineDiagnostics {
    return {
      kind: this.kind,
      isPlaying: this.isPlayingState && !this.audio.paused,
      isFading: this.isFadingState,
      volume: this.desiredVolume,
      volumeControllable: this.volumeControllable,
      currentTimeSec: Number((this.audio.currentTime || 0).toFixed(2)),
      durationSec: Number.isFinite(this.audio.duration) ? Number(this.audio.duration.toFixed(2)) : 0,
      readyState: this.audio.readyState,
      loop: this.audio.loop,
      blobUrlActive: this.loopBlobUrl !== null,
      heartbeatCount: this.heartbeatCount,
      errorCount: this.errorCount,
      lastError: this.lastError,
    };
  }

  private revokeBlobUrls(): void {
    if (this.loopBlobUrl) {
      URL.revokeObjectURL(this.loopBlobUrl);
      this.loopBlobUrl = null;
    }
    if (this.fadeBlobUrl) {
      URL.revokeObjectURL(this.fadeBlobUrl);
      this.fadeBlobUrl = null;
    }
  }

  dispose(): void {
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    this.revokeBlobUrls();
    this.isPlayingState = false;
    this.isFadingState = false;
  }
}
