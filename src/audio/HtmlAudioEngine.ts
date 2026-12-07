import { evaluateSleepProgram } from "../core/sleep/sleepProgram.ts";
import type { TelemetryCollector } from "../core/telemetry/collector.ts";
import type {
  EngineDiagnostics,
  GeneratedNoiseAsset,
  SleepProgramSchedule,
} from "../core/types.ts";
import type { AudioEnginePort, EngineCallbacks } from "./AudioEnginePort.ts";

type AutoStage = "none" | "primary" | "crossfade" | "secondary" | "fadeout";

/** Overlap (s) between relayed players; also the fade baked into relay loops. */
export const HTML_RELAY_FADE_SEC = 6;
/** Start the next player this many seconds early at most (then wait with a timer). */
const RELAY_ARM_SEC = 0.6;
const POOL_SIZE = 3;

/**
 * Tier 2 mobile & iOS lock-screen-safe audio engine.
 * Plays pre-rendered PCM WAV Blobs via native <audio> elements
 * WITHOUT ever calling AudioContext.createMediaElementSource().
 *
 * Gapless looping (relay): Safari restarts a looping <audio> with an audible gap, so loops are
 * NOT played with `el.loop`. Their WAV carries an equal-power fade-in/out (`relayFadeSec`), and
 * a second element starts the same file `relayFadeSec` before the first ends: the overlapping
 * head and tail are different noise, so the sum keeps constant power (a 1 s late start, e.g. a
 * throttled background tick, dips < 1 dB at 6 s). The partner is pre-staged (src loaded, at 0) so
 * the relay is a bare play(). Elements come from a pool of three (lead, relay partner, preloaded
 * next Sleep stage) and are unlocked inside the user's tap via `prime()`.
 *
 * Auto Sleep: a 3-minute equal-power crossfade bridge WAV morphs Phase 1 into Phase 2 Brown
 * (-4 dB baked into PCM, since audio.volume is read-only on iOS); a compact 16 kHz mono
 * dB-linear WAV tail plays Phase 3.
 */
export class HtmlAudioEngine implements AudioEnginePort {
  readonly kind = "html-audio" as const;
  readonly relayFadeSec = HTML_RELAY_FADE_SEC;

  private readonly pool: HTMLAudioElement[];
  private activeElement: HTMLAudioElement;
  /** Element holding the next Sleep stage (bridge / secondary loop / fade tail). */
  private preloadElement: HTMLAudioElement | null = null;
  private readonly callbacks: EngineCallbacks;
  private readonly telemetry: TelemetryCollector;

  private loopBlobUrl: string | null = null;
  private fadeBlobUrl: string | null = null;
  private crossfadeBlobUrl: string | null = null;
  private secondaryLoopUrl: string | null = null;
  private secondaryFadeUrl: string | null = null;
  private silentUrl: string | null = null;

  private currentAsset: GeneratedNoiseAsset | null = null;
  private secondaryAsset: GeneratedNoiseAsset | null = null;

  /** URL of the loop currently relayed between players (null = native loop or one-shot). */
  private relayUrl: string | null = null;
  private relayFade = 0;
  private relayTimer: ReturnType<typeof setTimeout> | null = null;
  private relayInFlight = false;
  private relayCount = 0;
  private poolUnlocked = false;

  private isPlayingState = false;
  private isFadingState = false;
  private autoSleepActive = false;
  private autoSleepStage: AutoStage = "none";
  private suppressingPauseEvents = false;

  private desiredVolume = 0.45;
  private volumeControllable = true;
  private heartbeatCount = 0;
  private errorCount = 0;
  private lastError: string | null = null;

  constructor(callbacks: EngineCallbacks, telemetry: TelemetryCollector) {
    this.callbacks = callbacks;
    this.telemetry = telemetry;

    this.pool = Array.from({ length: POOL_SIZE }, () => this.createAudioElement());
    this.activeElement = this.pool[0]!;
    this.pool.forEach((el, i) => this.bindEvents(el, i));
    this.probeVolumeControllability();
  }

  private createAudioElement(): HTMLAudioElement {
    const el = document.createElement("audio");
    el.loop = false;
    el.preload = "auto";
    el.setAttribute("playsinline", "");
    el.setAttribute("webkit-playsinline", "");
    return el;
  }

  private probeVolumeControllability(): void {
    const probe = this.pool[0]!;
    try {
      probe.volume = 0.5;
      this.volumeControllable = Math.abs(probe.volume - 0.5) < 0.05;
    } catch {
      this.volumeControllable = false;
    }
    this.applyVolume();
  }

  private applyVolume(): void {
    for (const el of this.pool) {
      try {
        el.volume = this.desiredVolume;
      } catch {
        // iOS read-only volume
      }
    }
  }

  private bindEvents(el: HTMLAudioElement, slot: number): void {
    el.addEventListener("timeupdate", () => {
      if (el !== this.activeElement || this.isPriming(el)) return;
      this.heartbeatCount += 1;
      this.maybeRelay(el);
      this.callbacks.onHeartbeat();
    });

    el.addEventListener("playing", () => {
      if (el !== this.activeElement || this.isPriming(el)) return;
      const wasPausedExternally = !this.isPlayingState && !this.suppressingPauseEvents;
      this.isPlayingState = true;
      this.telemetry.record("audio", "html_audio.playing", {
        slot,
        relay: this.relayUrl !== null,
        fading: this.isFadingState,
        autoSleepStage: this.autoSleepStage,
        external: wasPausedExternally,
      });
      if (wasPausedExternally) {
        this.callbacks.onExternalPlay?.();
      }
    });

    el.addEventListener("pause", () => {
      if (el !== this.activeElement || this.isPriming(el)) return;
      const wasExpectedPlaying = this.isPlayingState && !this.suppressingPauseEvents && !el.ended;
      this.isPlayingState = false;
      this.clearRelayTimer();
      this.telemetry.record("audio", "html_audio.pause", {
        slot,
        ended: el.ended,
        fading: this.isFadingState,
        external: wasExpectedPlaying,
      });
      if (wasExpectedPlaying) {
        this.callbacks.onExternalPause?.();
      }
    });

    el.addEventListener("ended", () => {
      if (this.isPriming(el)) return;
      if (el !== this.activeElement) {
        // Old relay tail finished: rewind it now so the next relay is a bare play().
        if (this.relayUrl !== null && el.src === this.relayUrl) this.rewind(el);
        return;
      }
      // Relay missed its window (throttled events): continue from the top instead of stopping.
      if (this.relayUrl !== null && el.src === this.relayUrl && !this.isFadingState) {
        void this.relay(el, true);
        return;
      }
      // Crossfade bridge finished: hand off to the secondary loop instead of stopping.
      if (this.autoSleepActive && this.autoSleepStage === "crossfade") {
        void this.handoffToStage("secondary", this.secondaryLoopUrl, true, 0);
        return;
      }

      this.isPlayingState = false;
      this.isFadingState = false;
      this.autoSleepActive = false;
      this.autoSleepStage = "none";
      this.relayUrl = null;
      this.telemetry.record("audio", "html_audio.ended", { slot });
      this.callbacks.onEnded();
    });

    el.addEventListener("error", () => {
      if (el !== this.activeElement || this.isPriming(el)) return;
      const code = el.error?.code ?? 0;
      const msg = el.error?.message || `MediaError code ${code}`;
      this.errorCount += 1;
      this.lastError = msg;
      this.telemetry.increment("audioErrors");
      this.telemetry.record("error", "html_audio.error", { slot, code, msg });
      this.callbacks.onError(msg);
    });
  }

  // ---------------------------------------------------------------------------
  // Relay looping
  // ---------------------------------------------------------------------------

  /** Points `el` at a loop: relayed when the asset carries relay fades, else native `loop`. */
  private setLoopSource(el: HTMLAudioElement, url: string, asset: GeneratedNoiseAsset | null): void {
    const fade = asset?.relayFadeSec ?? 0;
    el.loop = fade <= 0;
    if (el.src !== url) el.src = url;
    this.relayUrl = fade > 0 ? url : null;
    this.relayFade = fade;
  }

  private clearRelayTimer(): void {
    if (this.relayTimer !== null) {
      clearTimeout(this.relayTimer);
      this.relayTimer = null;
    }
  }

  private maybeRelay(el: HTMLAudioElement): void {
    if (this.relayUrl === null || this.relayInFlight || this.isFadingState) return;
    if (el.paused || el.src !== this.relayUrl) return;
    const d = el.duration;
    if (!Number.isFinite(d) || d <= this.relayFade * 2) return;
    const untilHandoff = d - this.relayFade - el.currentTime;
    if (untilHandoff <= 0.02) {
      this.clearRelayTimer();
      void this.relay(el, false);
    } else if (untilHandoff <= RELAY_ARM_SEC && this.relayTimer === null) {
      // timeupdate fires every ~250 ms: a timer lands closer to the exact overlap point.
      this.relayTimer = setTimeout(() => {
        this.relayTimer = null;
        if (el === this.activeElement) void this.relay(el, false);
      }, untilHandoff * 1000);
    }
  }

  /** A free element for the next player: never the lead nor the preloaded next stage. */
  private pickFree(exclude: HTMLAudioElement, preferSrc: string | null): HTMLAudioElement {
    const free = this.pool.filter((e) => e !== exclude && e !== this.preloadElement);
    return (
      free.find((e) => e.paused && e.src === preferSrc) ??
      free.find((e) => e.paused) ??
      free[0] ??
      this.pool.find((e) => e !== exclude)!
    );
  }

  private async relay(from: HTMLAudioElement, afterEnded: boolean): Promise<void> {
    const url = this.relayUrl;
    if (url === null || this.relayInFlight) return;
    this.relayInFlight = true;
    this.clearRelayTimer();

    const to = this.pickFree(from, url);
    to.loop = false;
    if (to.src !== url) to.src = url;
    else if (to.currentTime > 0.05) this.rewind(to);
    const lateSec = afterEnded ? null : from.currentTime - (from.duration - this.relayFade);
    this.activeElement = to; // the old lead keeps playing its fade-out tail, then ends silently

    this.suppressingPauseEvents = true;
    try {
      await to.play();
      this.isPlayingState = true;
      this.relayCount += 1;
      const late = lateSec === null || lateSec > 0.5;
      if (this.relayCount <= 3 || this.relayCount % 50 === 0 || late) {
        this.telemetry.record("audio", "html_audio.relay", {
          count: this.relayCount,
          lateSec: lateSec === null ? "after-ended" : Number(lateSec.toFixed(3)),
          stage: this.autoSleepStage,
        });
      }
    } catch (err) {
      // Could not start the partner (e.g. iOS refused background play): keep the old lead and
      // fall back to its native loop (gap + fades, but never silence).
      this.activeElement = from;
      from.loop = true;
      this.relayUrl = null;
      if (afterEnded) void from.play().catch(() => undefined);
      this.telemetry.record("error", "html_audio.relay_failed", {
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.suppressingPauseEvents = false;
      this.relayInFlight = false;
    }
  }

  /** Events of the silent unlock playback are not real playback. */
  private isPriming(el: HTMLAudioElement): boolean {
    return this.silentUrl !== null && el.src === this.silentUrl;
  }

  private rewind(el: HTMLAudioElement): void {
    try {
      el.currentTime = 0;
    } catch {
      // ignore
    }
  }

  /** Seeks once metadata is known (WebKit drops/throws on earlier seeks). */
  private seekWhenReady(el: HTMLAudioElement, sec: number): void {
    const go = () => {
      try {
        el.currentTime = sec;
      } catch {
        // ignore
      }
    };
    if (el.readyState >= 1) go();
    else el.addEventListener("loadedmetadata", go, { once: true });
  }

  /** Loads the relay partner ahead of time (src set, rewound) so the relay is a bare play(). */
  private stagePartner(): void {
    if (this.relayUrl === null) return;
    const partner = this.pickFree(this.activeElement, this.relayUrl);
    if (!partner.paused) partner.pause(); // e.g. still finishing its silent unlock
    partner.loop = false;
    if (partner.src !== this.relayUrl) {
      partner.src = this.relayUrl;
      partner.load();
    } else if (partner.paused && partner.currentTime > 0.05) {
      this.rewind(partner);
    }
  }

  /**
   * iOS requires each media element's first play() to come from a user gesture; relays and stage
   * hand-offs later happen in the background. Must be called synchronously inside the tap (before
   * any await): every idle element plays a tiny silent WAV, unmuted, and is paused again. The
   * element keeps that permission across later `src` changes.
   */
  prime(): void {
    if (this.poolUnlocked) return;
    this.poolUnlocked = true;
    this.silentUrl ??= URL.createObjectURL(new Blob([silentWav()], { type: "audio/wav" }));
    const silent = this.silentUrl;
    const targets = this.pool.filter((el) => el.paused && (el !== this.activeElement || !el.getAttribute("src")));
    for (const el of targets) {
      const prev = el.getAttribute("src");
      const prevLoop = el.loop;
      el.muted = false;
      el.src = silent;
      // Restore only if nobody re-assigned the element meanwhile (loadAsset may run first).
      const restore = () => {
        if (el.src !== silent) return;
        el.pause();
        el.loop = prevLoop;
        if (prev) {
          el.src = prev;
          el.load();
        } else {
          el.removeAttribute("src");
        }
      };
      el.play().then(restore, restore);
    }
    this.telemetry.record("audio", "html_audio.pool_unlocked", { size: targets.length });
  }

  /** Pauses every element except `keep` (old relay tails, previous stage). */
  private pauseOthers(keep: HTMLAudioElement): void {
    for (const el of this.pool) if (el !== keep && !el.paused) el.pause();
  }

  // ---------------------------------------------------------------------------
  // AudioEnginePort
  // ---------------------------------------------------------------------------

  async loadAsset(asset: GeneratedNoiseAsset): Promise<void> {
    const wasPlaying = this.isPlayingState && !this.autoSleepActive;
    this.suppressingPauseEvents = true;
    for (const el of this.pool) el.pause();
    this.suppressingPauseEvents = false;
    this.clearRelayTimer();
    this.revokeAllBlobUrls();

    this.currentAsset = asset;
    this.secondaryAsset = null;
    this.isFadingState = false;
    this.autoSleepActive = false;
    this.autoSleepStage = "none";
    this.preloadElement = null;
    this.activeElement = this.pool[0]!;
    this.isPlayingState = false;

    this.loopBlobUrl = URL.createObjectURL(new Blob([asset.loopWav], { type: "audio/wav" }));
    this.fadeBlobUrl = URL.createObjectURL(new Blob([asset.fadeWav], { type: "audio/wav" }));

    const lead = this.activeElement;
    this.setLoopSource(lead, this.loopBlobUrl, asset);
    lead.volume = this.desiredVolume;
    lead.load();

    this.telemetry.record("audio", "html_audio.loaded", {
      color: asset.color,
      profile: asset.spectralProfile,
      loopBytes: asset.loopWav.byteLength,
      fadeBytes: asset.fadeWav.byteLength,
      relayFadeSec: asset.relayFadeSec ?? 0,
      wasPlaying,
    });

    if (wasPlaying) {
      // Hot swap: skip the relay fade-in so the new sound arrives at full level.
      this.seekPastFadeIn(lead);
      await this.play();
    }
  }

  private seekPastFadeIn(el: HTMLAudioElement): void {
    if (this.relayUrl !== null) this.seekWhenReady(el, this.relayFade);
  }

  async play(): Promise<void> {
    if (!this.loopBlobUrl) {
      throw new Error("No audio asset loaded in HtmlAudioEngine.");
    }
    this.suppressingPauseEvents = true;
    try {
      const lead = this.activeElement;
      if (this.isFadingState && lead.ended) {
        this.isFadingState = false;
        this.setLoopSource(lead, this.loopBlobUrl, this.currentAsset);
      }
      lead.volume = this.desiredVolume;
      await lead.play();
      this.isPlayingState = true;
    } finally {
      this.suppressingPauseEvents = false;
    }
    this.prime(); // fallback when the caller could not prime inside the gesture
    this.stagePartner();
  }

  async startSleepProgram(
    primaryAsset: GeneratedNoiseAsset,
    secondaryAsset: GeneratedNoiseAsset,
    schedule: SleepProgramSchedule,
    elapsedMs: number,
    crossfadeBridgeWav?: ArrayBuffer | null
  ): Promise<void> {
    this.suppressingPauseEvents = true;
    for (const el of this.pool) el.pause();
    this.suppressingPauseEvents = false;
    this.clearRelayTimer();
    this.revokeAllBlobUrls();

    this.currentAsset = primaryAsset;
    this.secondaryAsset = secondaryAsset;
    this.autoSleepActive = true;
    this.isFadingState = false;
    this.activeElement = this.pool[0]!;

    this.loopBlobUrl = URL.createObjectURL(new Blob([primaryAsset.loopWav], { type: "audio/wav" }));
    this.fadeBlobUrl = URL.createObjectURL(new Blob([primaryAsset.fadeWav], { type: "audio/wav" }));
    this.secondaryLoopUrl = URL.createObjectURL(new Blob([secondaryAsset.loopWav], { type: "audio/wav" }));
    this.secondaryFadeUrl = URL.createObjectURL(new Blob([secondaryAsset.fadeWav], { type: "audio/wav" }));
    if (crossfadeBridgeWav) {
      this.crossfadeBlobUrl = URL.createObjectURL(
        new Blob([crossfadeBridgeWav], { type: "audio/wav" })
      );
    }

    // Lead = primary loop; preload the next stage (bridge if present, else secondary loop).
    const lead = this.activeElement;
    this.setLoopSource(lead, this.loopBlobUrl, primaryAsset);
    lead.volume = this.desiredVolume;
    lead.load();

    const next = this.pool[1]!;
    next.loop = false;
    next.src = this.crossfadeBlobUrl ?? this.secondaryLoopUrl;
    next.volume = this.desiredVolume;
    next.load();
    this.preloadElement = next;

    this.telemetry.record("sleep", "html_audio.program_prepared", {
      startColor: schedule.startColor,
      targetColor: schedule.targetColor,
      primaryBytes: primaryAsset.loopWav.byteLength,
      crossfadeBytes: crossfadeBridgeWav?.byteLength ?? 0,
      secondaryBytes: secondaryAsset.loopWav.byteLength,
      fadeTailBytes: secondaryAsset.fadeWav.byteLength,
      fadeDurationSec: secondaryAsset.fadeDurationSec,
      relayFadeSec: primaryAsset.relayFadeSec ?? 0,
    });

    const ev = evaluateSleepProgram(schedule, elapsedMs);
    if (ev.phase === "fadeout") {
      await this.enterAutoFadeOut(schedule, elapsedMs);
    } else if (ev.phase === "settle") {
      await this.handoffToStage("secondary", this.secondaryLoopUrl, true, 0);
    } else if (ev.phase === "crossfade" && this.crossfadeBlobUrl) {
      const offsetSec = Math.max(0, (elapsedMs - schedule.maskingEndMs) / 1000);
      await this.handoffToStage("crossfade", this.crossfadeBlobUrl, false, offsetSec);
    } else {
      this.autoSleepStage = "primary";
      if (elapsedMs > 0) this.seekPastFadeIn(lead); // resume: no fade-in dip
      await lead.play();
      this.isPlayingState = true;
      this.prime();
      this.stagePartner();
    }
  }

  syncSleepProgram(schedule: SleepProgramSchedule, elapsedMs: number): void {
    if (!this.autoSleepActive || !this.isPlayingState) return;
    const ev = evaluateSleepProgram(schedule, elapsedMs);

    // Phase 2a: Play the real 3-minute sample-by-sample equal-power crossfade bridge WAV
    if (ev.phase === "crossfade" && this.autoSleepStage === "primary") {
      if (this.crossfadeBlobUrl) {
        const offsetSec = Math.max(0, (elapsedMs - schedule.maskingEndMs) / 1000);
        void this.handoffToStage("crossfade", this.crossfadeBlobUrl, false, offsetSec);
      } else {
        void this.handoffToStage("secondary", this.secondaryLoopUrl, true, 0);
      }
      return;
    }

    // Phase 2b: Hand off cleanly to the -4 dB baked Brown loop
    if (
      ev.phase === "settle" &&
      (this.autoSleepStage === "primary" || this.autoSleepStage === "crossfade")
    ) {
      void this.handoffToStage("secondary", this.secondaryLoopUrl, true, 0);
      return;
    }

    // Phase 3: Swap to compact 16 kHz mono dB-linear fade-out WAV tail
    if (ev.phase === "fadeout" && this.autoSleepStage !== "fadeout") {
      void this.enterAutoFadeOut(schedule, elapsedMs);
    }
  }

  private async handoffToStage(
    nextStage: AutoStage,
    blobUrl: string | null,
    loop: boolean,
    startOffsetSec: number
  ): Promise<void> {
    if (!blobUrl) return;
    const prevStage = this.autoSleepStage;
    this.autoSleepStage = nextStage;
    this.clearRelayTimer();

    const prevEl = this.activeElement;
    const targetEl =
      this.preloadElement && this.preloadElement !== prevEl && this.preloadElement.src === blobUrl
        ? this.preloadElement
        : this.pickFree(prevEl, blobUrl);
    this.preloadElement = null;

    let offset = startOffsetSec;
    if (loop) {
      // Only the secondary loop is looped here; it carries relay fades when relayed.
      this.setLoopSource(targetEl, blobUrl, this.secondaryAsset);
      if (this.relayUrl !== null) offset = Math.max(offset, this.relayFade); // no fade-in dip
    } else {
      targetEl.loop = false;
      if (targetEl.src !== blobUrl) targetEl.src = blobUrl;
      this.relayUrl = null;
    }
    targetEl.volume = this.desiredVolume;
    this.activeElement = targetEl;

    if (offset > 0.1) this.seekWhenReady(targetEl, offset);

    this.suppressingPauseEvents = true;
    try {
      await targetEl.play();
      this.pauseOthers(targetEl);
      this.isPlayingState = true;
      this.telemetry.record("sleep", "html_audio.stage_handoff", {
        from: prevStage,
        to: nextStage,
        loop,
        relay: this.relayUrl !== null,
        startOffsetSec: Number(offset.toFixed(2)),
      });

      // Preload the next stage in an idle element so the next handoff is instant
      const nextUrl =
        nextStage === "crossfade" ? this.secondaryLoopUrl : nextStage === "secondary" ? this.secondaryFadeUrl : null;
      if (nextUrl) {
        const idle = this.pickFree(targetEl, null);
        idle.loop = false;
        idle.src = nextUrl;
        idle.load();
        this.preloadElement = idle;
      }
      this.stagePartner();
    } catch (err) {
      this.telemetry.record("error", "html_audio.handoff_failed", {
        nextStage,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.suppressingPauseEvents = false;
    }
  }

  private async enterAutoFadeOut(schedule: SleepProgramSchedule, elapsedMs: number): Promise<void> {
    if (!this.secondaryFadeUrl || !this.secondaryAsset) return;
    this.isFadingState = true;
    const remainingSec = Math.max(0.2, (schedule.totalMs - elapsedMs) / 1000);
    const tailSec = this.secondaryAsset.fadeDurationSec;
    const startOffsetSec = Math.max(0, tailSec - remainingSec);

    this.telemetry.record("sleep", "html_audio.auto_fade_tail", {
      tailSec,
      remainingSec: Number(remainingSec.toFixed(2)),
      startOffsetSec: Number(startOffsetSec.toFixed(2)),
    });

    await this.handoffToStage("fadeout", this.secondaryFadeUrl, false, startOffsetSec);
  }

  pause(): void {
    this.suppressingPauseEvents = true;
    this.isPlayingState = false;
    this.clearRelayTimer();
    for (const el of this.pool) el.pause();
    this.suppressingPauseEvents = false;
  }

  stop(): void {
    this.suppressingPauseEvents = true;
    this.clearRelayTimer();
    for (const el of this.pool) el.pause();
    this.isPlayingState = false;
    this.isFadingState = false;
    this.autoSleepActive = false;
    this.autoSleepStage = "none";
    this.preloadElement = null;
    this.activeElement = this.pool[0]!;

    if (this.loopBlobUrl) {
      this.setLoopSource(this.activeElement, this.loopBlobUrl, this.currentAsset);
    }
    try {
      this.activeElement.currentTime = 0;
    } catch {
      // Ignore
    }
    this.suppressingPauseEvents = false;
  }

  setVolume(volume: number): void {
    this.desiredVolume = Math.max(0, Math.min(1, volume));
    this.applyVolume();
  }

  async startFadeOut(remainingMs: number): Promise<void> {
    if (!this.fadeBlobUrl || !this.currentAsset || this.isFadingState) {
      return;
    }
    this.isFadingState = true;
    this.clearRelayTimer();
    this.relayUrl = null;
    const fadeSec = this.currentAsset.fadeDurationSec;
    const remainingSec = Math.max(0.2, remainingMs / 1000);
    const startOffsetSec = Math.max(0, fadeSec - remainingSec);

    const lead = this.activeElement;
    this.suppressingPauseEvents = true;
    this.pauseOthers(lead);
    this.suppressingPauseEvents = false;
    lead.loop = false;
    lead.src = this.fadeBlobUrl;
    lead.volume = this.desiredVolume;

    this.telemetry.record("audio", "html_audio.fade_swap", {
      fadeSec,
      remainingSec: Number(remainingSec.toFixed(2)),
      startOffsetSec: Number(startOffsetSec.toFixed(2)),
    });

    try {
      if (startOffsetSec > 0.1) {
        lead.currentTime = startOffsetSec;
      }
    } catch {
      // Ignore
    }

    await lead.play();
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
      loop: el.loop || this.relayUrl !== null,
      blobUrlActive: this.loopBlobUrl !== null,
      heartbeatCount: this.heartbeatCount,
      relayCount: this.relayCount,
      errorCount: this.errorCount,
      lastError: this.lastError,
    };
  }

  private revokeAllBlobUrls(): void {
    for (const url of [
      this.loopBlobUrl,
      this.fadeBlobUrl,
      this.crossfadeBlobUrl,
      this.secondaryLoopUrl,
      this.secondaryFadeUrl,
    ]) {
      if (url) URL.revokeObjectURL(url);
    }
    this.loopBlobUrl = null;
    this.fadeBlobUrl = null;
    this.crossfadeBlobUrl = null;
    this.secondaryLoopUrl = null;
    this.secondaryFadeUrl = null;
    this.relayUrl = null;
  }

  dispose(): void {
    this.clearRelayTimer();
    for (const el of this.pool) {
      el.pause();
      el.removeAttribute("src");
      el.load();
    }
    this.revokeAllBlobUrls();
    if (this.silentUrl) URL.revokeObjectURL(this.silentUrl);
    this.silentUrl = null;
    this.isPlayingState = false;
    this.isFadingState = false;
    this.autoSleepActive = false;
    this.autoSleepStage = "none";
  }
}

/** 0.5 s of 8 kHz mono 16-bit silence (used only to unlock elements inside a user gesture). */
function silentWav(): ArrayBuffer {
  const frames = 4000;
  const buf = new ArrayBuffer(44 + frames * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + frames * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true);
  v.setUint32(28, 16000, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, frames * 2, true);
  return buf;
}
