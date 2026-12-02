import { dbToLinear, evaluateSleepProgram } from "../core/sleep/sleepProgram.ts";
import type { TelemetryCollector } from "../core/telemetry/collector.ts";
import type {
  EngineDiagnostics,
  GeneratedNoiseAsset,
  SleepProgramSchedule,
} from "../core/types.ts";
import type { AudioEnginePort, EngineCallbacks } from "./AudioEnginePort.ts";

/**
 * Tier 2 mobile & iOS lock-screen-safe audio engine.
 * Plays pre-rendered seamless PCM WAV Blobs via native <audio> elements
 * WITHOUT ever calling AudioContext.createMediaElementSource().
 *
 * For Auto Sleep Mode on iOS/mobile:
 * - Uses two preloaded <audio> elements with overlapping handoff (starts secondary before pausing
 *   primary) to avoid jarring silence gaps during stage transition.
 * - Uses a compact 16 kHz mono dB-linear fade-out WAV tail for Phase 3 (works on plain HTTP LAN
 *   and iOS Safari where audio.volume is read-only).
 */
export class HtmlAudioEngine implements AudioEnginePort {
  readonly kind = "html-audio" as const;

  private readonly primaryAudio: HTMLAudioElement;
  private readonly secondaryAudio: HTMLAudioElement;
  private activeElement: HTMLAudioElement;
  private readonly callbacks: EngineCallbacks;
  private readonly telemetry: TelemetryCollector;

  private loopBlobUrl: string | null = null;
  private fadeBlobUrl: string | null = null;
  private secondaryLoopUrl: string | null = null;
  private secondaryFadeUrl: string | null = null;

  private currentAsset: GeneratedNoiseAsset | null = null;
  private secondaryAsset: GeneratedNoiseAsset | null = null;

  private isPlayingState = false;
  private isFadingState = false;
  private autoSleepActive = false;
  private autoSleepStage: "none" | "primary" | "secondary" | "fadeout" = "none";

  private desiredVolume = 0.45;
  private volumeControllable = true;
  private heartbeatCount = 0;
  private errorCount = 0;
  private lastError: string | null = null;

  constructor(callbacks: EngineCallbacks, telemetry: TelemetryCollector) {
    this.callbacks = callbacks;
    this.telemetry = telemetry;

    this.primaryAudio = this.createAudioElement();
    this.secondaryAudio = this.createAudioElement();
    this.activeElement = this.primaryAudio;

    this.bindEvents(this.primaryAudio, "primary");
    this.bindEvents(this.secondaryAudio, "secondary");
    this.probeVolumeControllability();
  }

  private createAudioElement(): HTMLAudioElement {
    const el = document.createElement("audio");
    el.loop = true;
    el.preload = "auto";
    el.setAttribute("playsinline", "");
    el.setAttribute("webkit-playsinline", "");
    return el;
  }

  private probeVolumeControllability(): void {
    try {
      this.primaryAudio.volume = 0.5;
      this.volumeControllable = Math.abs(this.primaryAudio.volume - 0.5) < 0.05;
      this.primaryAudio.volume = this.desiredVolume;
      this.secondaryAudio.volume = this.desiredVolume;
    } catch {
      this.volumeControllable = false;
    }
  }

  private bindEvents(el: HTMLAudioElement, slot: "primary" | "secondary"): void {
    el.addEventListener("timeupdate", () => {
      if (el !== this.activeElement) return;
      this.heartbeatCount += 1;
      this.callbacks.onHeartbeat();
    });

    el.addEventListener("playing", () => {
      if (el !== this.activeElement) return;
      this.isPlayingState = true;
      this.telemetry.record("audio", "html_audio.playing", {
        slot,
        loop: el.loop,
        fading: this.isFadingState,
        autoSleepStage: this.autoSleepStage,
      });
    });

    el.addEventListener("pause", () => {
      if (el !== this.activeElement) return;
      this.isPlayingState = false;
      this.telemetry.record("audio", "html_audio.pause", {
        slot,
        ended: el.ended,
        fading: this.isFadingState,
      });
    });

    el.addEventListener("ended", () => {
      if (el !== this.activeElement) return;
      this.isPlayingState = false;
      this.isFadingState = false;
      this.autoSleepActive = false;
      this.autoSleepStage = "none";
      this.telemetry.record("audio", "html_audio.ended", { slot });
      this.callbacks.onEnded();
    });

    el.addEventListener("error", () => {
      if (el !== this.activeElement) return;
      const code = el.error?.code ?? 0;
      const msg = el.error?.message || `MediaError code ${code}`;
      this.errorCount += 1;
      this.lastError = msg;
      this.telemetry.increment("audioErrors");
      this.telemetry.record("error", "html_audio.error", { slot, code, msg });
      this.callbacks.onError(msg);
    });
  }

  async loadAsset(asset: GeneratedNoiseAsset): Promise<void> {
    const wasPlaying = this.isPlayingState && !this.autoSleepActive;
    this.secondaryAudio.pause();
    this.revokeAllBlobUrls();

    this.currentAsset = asset;
    this.secondaryAsset = null;
    this.isFadingState = false;
    this.autoSleepActive = false;
    this.autoSleepStage = "none";
    this.activeElement = this.primaryAudio;

    this.loopBlobUrl = URL.createObjectURL(new Blob([asset.loopWav], { type: "audio/wav" }));
    this.fadeBlobUrl = URL.createObjectURL(new Blob([asset.fadeWav], { type: "audio/wav" }));

    this.primaryAudio.loop = true;
    this.primaryAudio.src = this.loopBlobUrl;
    this.primaryAudio.volume = this.desiredVolume;
    this.primaryAudio.load();

    this.telemetry.record("audio", "html_audio.loaded", {
      color: asset.color,
      profile: asset.spectralProfile,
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
    this.activeElement = this.primaryAudio;
    if (this.isFadingState && this.primaryAudio.ended) {
      this.isFadingState = false;
      this.primaryAudio.loop = true;
      this.primaryAudio.src = this.loopBlobUrl;
    }
    this.primaryAudio.volume = this.desiredVolume;
    await this.primaryAudio.play();
    this.isPlayingState = true;
  }

  async startSleepProgram(
    primaryAsset: GeneratedNoiseAsset,
    secondaryAsset: GeneratedNoiseAsset,
    schedule: SleepProgramSchedule,
    elapsedMs: number
  ): Promise<void> {
    this.primaryAudio.pause();
    this.secondaryAudio.pause();
    this.revokeAllBlobUrls();

    this.currentAsset = primaryAsset;
    this.secondaryAsset = secondaryAsset;
    this.autoSleepActive = true;
    this.isFadingState = false;

    this.loopBlobUrl = URL.createObjectURL(new Blob([primaryAsset.loopWav], { type: "audio/wav" }));
    this.fadeBlobUrl = URL.createObjectURL(new Blob([primaryAsset.fadeWav], { type: "audio/wav" }));
    this.secondaryLoopUrl = URL.createObjectURL(new Blob([secondaryAsset.loopWav], { type: "audio/wav" }));
    this.secondaryFadeUrl = URL.createObjectURL(new Blob([secondaryAsset.fadeWav], { type: "audio/wav" }));

    // Preload both elements so stage handoff has zero fetch/decode stall
    this.primaryAudio.loop = true;
    this.primaryAudio.src = this.loopBlobUrl;
    this.primaryAudio.volume = this.desiredVolume;
    this.primaryAudio.load();

    const settleScale = dbToLinear(schedule.settleGainDb);
    this.secondaryAudio.loop = true;
    this.secondaryAudio.src = this.secondaryLoopUrl;
    this.secondaryAudio.volume = Math.max(0, Math.min(1, this.desiredVolume * settleScale));
    this.secondaryAudio.load();

    this.telemetry.record("sleep", "html_audio.program_prepared", {
      startColor: schedule.startColor,
      targetColor: schedule.targetColor,
      primaryBytes: primaryAsset.loopWav.byteLength,
      secondaryBytes: secondaryAsset.loopWav.byteLength,
      fadeTailBytes: secondaryAsset.fadeWav.byteLength,
      fadeDurationSec: secondaryAsset.fadeDurationSec,
    });

    const ev = evaluateSleepProgram(schedule, elapsedMs);
    if (ev.phase === "fadeout") {
      await this.enterAutoFadeOut(schedule, elapsedMs);
    } else if (ev.phase === "settle" || ev.phase === "crossfade") {
      this.autoSleepStage = "secondary";
      this.activeElement = this.secondaryAudio;
      await this.secondaryAudio.play();
      this.isPlayingState = true;
    } else {
      this.autoSleepStage = "primary";
      this.activeElement = this.primaryAudio;
      await this.primaryAudio.play();
      this.isPlayingState = true;
    }
  }

  syncSleepProgram(schedule: SleepProgramSchedule, elapsedMs: number): void {
    if (!this.autoSleepActive || !this.isPlayingState) return;
    const ev = evaluateSleepProgram(schedule, elapsedMs);

    // Smooth overlapping handoff from Phase 1 (primary) to Phase 2 (brown settle)
    if (
      (ev.phase === "crossfade" || ev.phase === "settle") &&
      this.autoSleepStage === "primary"
    ) {
      this.autoSleepStage = "secondary";
      const settleScale = dbToLinear(schedule.settleGainDb);
      this.secondaryAudio.loop = true;
      this.secondaryAudio.volume = Math.max(0, Math.min(1, this.desiredVolume * settleScale));

      // Overlap handoff: start secondary first, pause primary once secondary is playing
      this.activeElement = this.secondaryAudio;
      void this.secondaryAudio.play().then(
        () => {
          this.primaryAudio.pause();
          this.telemetry.record("sleep", "html_audio.stage_handoff", {
            from: "primary",
            to: "secondary",
            phase: ev.phase,
          });
        },
        (err) => {
          this.telemetry.record("error", "html_audio.handoff_failed", {
            message: err instanceof Error ? err.message : String(err),
          });
        }
      );
      return;
    }

    // Enter Phase 3: swap to compact 16 kHz mono dB-linear fade-out WAV tail
    if (ev.phase === "fadeout" && this.autoSleepStage !== "fadeout") {
      void this.enterAutoFadeOut(schedule, elapsedMs);
    }
  }

  private async enterAutoFadeOut(schedule: SleepProgramSchedule, elapsedMs: number): Promise<void> {
    if (!this.secondaryFadeUrl || !this.secondaryAsset) return;
    this.autoSleepStage = "fadeout";
    this.isFadingState = true;

    const remainingSec = Math.max(0.2, (schedule.totalMs - elapsedMs) / 1000);
    const tailSec = this.secondaryAsset.fadeDurationSec;
    const startOffsetSec = Math.max(0, tailSec - remainingSec);

    // Use the non-playing slot when possible for clean overlap, then stop the other
    const targetEl = this.activeElement === this.primaryAudio ? this.secondaryAudio : this.primaryAudio;
    const prevEl = this.activeElement;

    targetEl.loop = false;
    targetEl.src = this.secondaryFadeUrl;
    targetEl.volume = this.desiredVolume;
    this.activeElement = targetEl;

    this.telemetry.record("sleep", "html_audio.auto_fade_tail", {
      tailSec,
      remainingSec: Number(remainingSec.toFixed(2)),
      startOffsetSec: Number(startOffsetSec.toFixed(2)),
    });

    try {
      if (startOffsetSec > 0.1) {
        targetEl.currentTime = startOffsetSec;
      }
    } catch {
      // Ignore pre-metadata seek error
    }

    await targetEl.play();
    if (prevEl !== targetEl) {
      prevEl.pause();
    }
    this.isPlayingState = true;
  }

  pause(): void {
    this.primaryAudio.pause();
    this.secondaryAudio.pause();
    this.isPlayingState = false;
  }

  stop(): void {
    this.primaryAudio.pause();
    this.secondaryAudio.pause();
    this.isPlayingState = false;
    this.isFadingState = false;
    this.autoSleepActive = false;
    this.autoSleepStage = "none";
    this.activeElement = this.primaryAudio;

    if (this.loopBlobUrl && this.primaryAudio.src !== this.loopBlobUrl) {
      this.primaryAudio.loop = true;
      this.primaryAudio.src = this.loopBlobUrl;
    }
    try {
      this.primaryAudio.currentTime = 0;
    } catch {
      // Ignore
    }
  }

  setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.desiredVolume = clamped;
    try {
      this.primaryAudio.volume = clamped;
      this.secondaryAudio.volume =
        this.autoSleepStage === "secondary" ? clamped * dbToLinear(-4) : clamped;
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

    this.activeElement = this.primaryAudio;
    this.primaryAudio.loop = false;
    this.primaryAudio.src = this.fadeBlobUrl;
    this.primaryAudio.volume = this.desiredVolume;

    this.telemetry.record("audio", "html_audio.fade_swap", {
      fadeSec,
      remainingSec: Number(remainingSec.toFixed(2)),
      startOffsetSec: Number(startOffsetSec.toFixed(2)),
    });

    try {
      if (startOffsetSec > 0.1) {
        this.primaryAudio.currentTime = startOffsetSec;
      }
    } catch {
      // Ignore
    }

    await this.primaryAudio.play();
  }

  getDiagnostics(): EngineDiagnostics {
    const el = this.activeElement;
    return {
      kind: this.kind,
      isPlaying: this.isPlayingState && !el.paused,
      isFading: this.isFadingState,
      autoSleepActive: this.autoSleepActive,
      autoSleepTier: this.autoSleepActive ? "html-audio-staged" : "none",
      volume: this.desiredVolume,
      volumeControllable: this.volumeControllable,
      currentTimeSec: Number((el.currentTime || 0).toFixed(2)),
      durationSec: Number.isFinite(el.duration) ? Number(el.duration.toFixed(2)) : 0,
      readyState: el.readyState,
      loop: el.loop,
      blobUrlActive: this.loopBlobUrl !== null,
      heartbeatCount: this.heartbeatCount,
      errorCount: this.errorCount,
      lastError: this.lastError,
    };
  }

  private revokeAllBlobUrls(): void {
    for (const url of [
      this.loopBlobUrl,
      this.fadeBlobUrl,
      this.secondaryLoopUrl,
      this.secondaryFadeUrl,
    ]) {
      if (url) URL.revokeObjectURL(url);
    }
    this.loopBlobUrl = null;
    this.fadeBlobUrl = null;
    this.secondaryLoopUrl = null;
    this.secondaryFadeUrl = null;
  }

  dispose(): void {
    for (const el of [this.primaryAudio, this.secondaryAudio]) {
      el.pause();
      el.removeAttribute("src");
      el.load();
    }
    this.revokeAllBlobUrls();
    this.isPlayingState = false;
    this.isFadingState = false;
    this.autoSleepActive = false;
    this.autoSleepStage = "none";
  }
}
