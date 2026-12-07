import { dbToLinear, evaluateFadeOutEnvelope, evaluateSleepProgram } from "../core/sleep/sleepProgram.ts";
import type { TelemetryCollector } from "../core/telemetry/collector.ts";
import type {
  EngineDiagnostics,
  GeneratedNoiseAsset,
  SleepProgramSchedule,
} from "../core/types.ts";
import type { AudioEnginePort, EngineCallbacks } from "./AudioEnginePort.ts";

const START_FADE_IN_SEC = 3.0;
const MANUAL_STOP_FADE_SEC = 1.5;
/** 0.1 ms safety gap after a scheduled curve (inaudible; avoids float-equality overlap errors). */
const CURVE_GUARD_SEC = 1e-4;

/**
 * Tier 1 sample-accurate gapless Web Audio API engine.
 * - Manual mode: single looping AudioBufferSourceNode + GainNode (3s fade-in, 1.5s gentle stop).
 * - Auto Sleep Mode: two looping AudioBufferSourceNodes (primary + brown) with the ENTIRE
 *   multi-stage gain automation (masking -> 120s equal-power crossfade -> -4 dB settle ->
 *   10 min dB-linear fade to silence) scheduled ONCE on AudioParam at start (zero JS timers needed!).
 */
export class WebAudioEngine implements AudioEnginePort {
  readonly kind = "web-audio" as const;

  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private primaryGain: GainNode | null = null;
  private secondaryGain: GainNode | null = null;
  private primarySource: AudioBufferSourceNode | null = null;
  private secondarySource: AudioBufferSourceNode | null = null;
  private audioBuffer: AudioBuffer | null = null;
  private currentAsset: GeneratedNoiseAsset | null = null;
  private readonly callbacks: EngineCallbacks;
  private readonly telemetry: TelemetryCollector;
  private desiredVolume = 0.45;
  private isPlayingState = false;
  private isFadingState = false;
  private autoSleepActive = false;
  private startedAtCtxSec = 0;
  private heartbeatTimer: number | null = null;
  private heartbeatCount = 0;
  private errorCount = 0;
  private lastError: string | null = null;

  constructor(callbacks: EngineCallbacks, telemetry: TelemetryCollector) {
    this.callbacks = callbacks;
    this.telemetry = telemetry;
  }

  private ensureContext(sampleRate: number): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate, latencyHint: "playback" });
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0;
      this.masterGain.connect(this.ctx.destination);

      this.primaryGain = this.ctx.createGain();
      this.primaryGain.gain.value = 1;
      this.primaryGain.connect(this.masterGain);

      this.secondaryGain = this.ctx.createGain();
      this.secondaryGain.gain.value = 0;
      this.secondaryGain.connect(this.masterGain);

      this.ctx.onstatechange = () => {
        const st = this.ctx?.state ?? "closed";
        this.telemetry.record("audio", "web_audio.statechange", { state: st });
        // iOS/OS phone calls or Bluetooth disconnects can suspend/interrupt an active AudioContext
        if ((st === "suspended" || (st as string) === "interrupted") && this.isPlayingState) {
          this.isPlayingState = false;
          this.stopHeartbeat();
          this.callbacks.onExternalPause?.();
        }
      };
    }
    return this.ctx;
  }

  private pcmToAudioBuffer(ctx: AudioContext, asset: GeneratedNoiseAsset): AudioBuffer {
    const frameCount = Math.floor(asset.loopPcm.length / asset.channels);
    const buffer = ctx.createBuffer(asset.channels, frameCount, asset.sampleRate);
    for (let c = 0; c < asset.channels; c++) {
      const chData = buffer.getChannelData(c);
      for (let i = 0; i < frameCount; i++) {
        chData[i] = asset.loopPcm[i * asset.channels + c]! / 32768;
      }
    }
    return buffer;
  }

  async loadAsset(asset: GeneratedNoiseAsset): Promise<void> {
    const wasPlaying = this.isPlayingState && !this.autoSleepActive;
    this.currentAsset = asset;
    this.isFadingState = false;
    this.autoSleepActive = false;

    const ctx = this.ensureContext(asset.sampleRate);
    this.audioBuffer = this.pcmToAudioBuffer(ctx, asset);

    this.telemetry.record("audio", "web_audio.loaded", {
      color: asset.color,
      profile: asset.spectralProfile,
      channels: asset.channels,
      sampleRate: asset.sampleRate,
      durationSec: this.audioBuffer.duration,
    });

    if (wasPlaying) {
      this.stopSourcesNow();
      await this.play();
    }
  }

  async play(): Promise<void> {
    if (!this.audioBuffer || !this.currentAsset) {
      throw new Error("No audio buffer loaded in WebAudioEngine.");
    }
    const ctx = this.ensureContext(this.currentAsset.sampleRate);
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    this.stopSourcesNow();
    this.autoSleepActive = false;

    const src = ctx.createBufferSource();
    src.buffer = this.audioBuffer;
    src.loop = true;
    src.connect(this.primaryGain!);

    const now = ctx.currentTime;
    this.primaryGain!.gain.cancelScheduledValues(now);
    this.primaryGain!.gain.setValueAtTime(1, now);
    this.secondaryGain!.gain.cancelScheduledValues(now);
    this.secondaryGain!.gain.setValueAtTime(0, now);

    this.masterGain!.gain.cancelScheduledValues(now);
    this.masterGain!.gain.setValueAtTime(0.0001, now);
    this.masterGain!.gain.linearRampToValueAtTime(
      Math.max(0.0001, this.desiredVolume),
      now + START_FADE_IN_SEC
    );

    src.start(now);
    this.primarySource = src;
    this.startedAtCtxSec = now;
    this.isPlayingState = true;
    this.isFadingState = false;

    this.startHeartbeat();
    this.telemetry.record("audio", "web_audio.playing", {
      ctxState: ctx.state,
      sampleRate: ctx.sampleRate,
      fadeInSec: START_FADE_IN_SEC,
    });
  }

  /**
   * Schedules the entire multi-stage Auto Sleep Program automation on Web Audio AudioParams.
   * Uses PER-PHASE scheduling so even an 8-hour program gets full 128-step resolution
   * on the 3-minute crossfade and 10-minute dB-linear fade-out (zero JS timers needed!).
   */
  async startSleepProgram(
    primaryAsset: GeneratedNoiseAsset,
    secondaryAsset: GeneratedNoiseAsset,
    schedule: SleepProgramSchedule,
    elapsedMs: number
  ): Promise<void> {
    const ctx = this.ensureContext(primaryAsset.sampleRate);
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    this.stopSourcesNow();
    this.currentAsset = primaryAsset;
    const primaryBuf = this.pcmToAudioBuffer(ctx, primaryAsset);
    const secondaryBuf = this.pcmToAudioBuffer(ctx, secondaryAsset);
    this.audioBuffer = primaryBuf;

    const src1 = ctx.createBufferSource();
    src1.buffer = primaryBuf;
    src1.loop = true;
    src1.connect(this.primaryGain!);

    const src2 = ctx.createBufferSource();
    src2.buffer = secondaryBuf;
    src2.loop = true;
    src2.connect(this.secondaryGain!);

    const now = ctx.currentTime;
    const remainingTotalSec = Math.max(0.2, (schedule.totalMs - elapsedMs) / 1000);
    const endAtCtx = now + remainingTotalSec;

    // Master gentle fade-in
    const fadeInSec = Math.min(START_FADE_IN_SEC, remainingTotalSec * 0.15);
    this.masterGain!.gain.cancelScheduledValues(now);
    this.masterGain!.gain.setValueAtTime(0.0001, now);
    this.masterGain!.gain.linearRampToValueAtTime(
      Math.max(0.0001, this.desiredVolume),
      now + fadeInSec
    );

    const pGain = this.primaryGain!.gain;
    const sGain = this.secondaryGain!.gain;
    pGain.cancelScheduledValues(now);
    sGain.cancelScheduledValues(now);

    const initEval = evaluateSleepProgram(schedule, elapsedMs);
    pGain.setValueAtTime(initEval.primaryGainLinear, now);
    sGain.setValueAtTime(initEval.secondaryGainLinear, now);

    // Helper: convert program elapsed ms to AudioContext absolute seconds
    const toCtxSec = (programMs: number): number =>
      now + Math.max(0, (programMs - elapsedMs) / 1000);

    // Curve end times per param. `T + D` and `now + delta` are computed through different
    // float paths; an event even 1 ulp before a curve's end throws NotSupportedError
    // ("overlaps setValueCurveAtTime"), so later events are clamped just past it.
    let pCurveEnd = now;
    let sCurveEnd = now;
    const after = (t: number, curveEnd: number): number => Math.max(t, curveEnd + CURVE_GUARD_SEC);

    // Phase 2a: Dedicated high-resolution 128-point equal-power crossfade curve
    if (schedule.crossfadeEndMs > schedule.maskingEndMs && elapsedMs < schedule.crossfadeEndMs) {
      const segStartMs = Math.max(elapsedMs, schedule.maskingEndMs);
      const segDurSec = Math.max(0.05, (schedule.crossfadeEndMs - segStartMs) / 1000);
      const steps = 128;
      const pCurve = new Float32Array(steps);
      const sCurve = new Float32Array(steps);
      for (let i = 0; i < steps; i++) {
        const ms = segStartMs + (i / (steps - 1)) * (schedule.crossfadeEndMs - segStartMs);
        const ev = evaluateSleepProgram(schedule, ms);
        pCurve[i] = ev.primaryGainLinear;
        sCurve[i] = ev.secondaryGainLinear;
      }
      const startCtx = toCtxSec(segStartMs);
      pGain.setValueCurveAtTime(pCurve, startCtx, segDurSec);
      sGain.setValueCurveAtTime(sCurve, startCtx, segDurSec);
      pCurveEnd = startCtx + segDurSec;
      sCurveEnd = startCtx + segDurSec;
    }

    // Phase 2b: Hold constant settle gain cleanly (even for 7.5 hours!)
    if (schedule.settleEndMs > schedule.crossfadeEndMs && elapsedMs < schedule.settleEndMs) {
      const holdStartMs = Math.max(elapsedMs, schedule.crossfadeEndMs);
      const settleLin = dbToLinear(schedule.settleGainDb);
      const holdCtx = toCtxSec(holdStartMs);
      pGain.setValueAtTime(0, after(holdCtx, pCurveEnd));
      sGain.setValueAtTime(settleLin, after(holdCtx, sCurveEnd));
    }

    // Phase 3: Dedicated high-resolution 128-point dB-linear fade-out curve
    if (schedule.totalMs > schedule.settleEndMs && elapsedMs < schedule.totalMs) {
      const fadeStartMs = Math.max(elapsedMs, schedule.settleEndMs);
      const fadeDurSec = Math.max(0.05, (schedule.totalMs - fadeStartMs) / 1000);
      const steps = 128;
      const sFadeCurve = new Float32Array(steps);
      for (let i = 0; i < steps; i++) {
        const ms = fadeStartMs + (i / (steps - 1)) * (schedule.totalMs - fadeStartMs);
        const ev = evaluateSleepProgram(schedule, ms);
        sFadeCurve[i] = ev.secondaryGainLinear;
      }
      const fadeStartCtx = toCtxSec(fadeStartMs);
      pGain.setValueAtTime(0, after(fadeStartCtx, pCurveEnd));
      sGain.setValueCurveAtTime(sFadeCurve, after(fadeStartCtx, sCurveEnd), fadeDurSec);
    }

    src1.onended = () => {
      if (this.primarySource === src1 && this.autoSleepActive) {
        this.isPlayingState = false;
        this.isFadingState = false;
        this.autoSleepActive = false;
        this.stopHeartbeat();
        this.callbacks.onEnded();
      }
    };

    src1.start(now);
    src2.start(now);
    src1.stop(endAtCtx + 0.05);
    src2.stop(endAtCtx + 0.05);

    this.primarySource = src1;
    this.secondarySource = src2;
    this.startedAtCtxSec = now;
    this.isPlayingState = true;
    this.autoSleepActive = true;
    this.isFadingState = elapsedMs >= schedule.settleEndMs;

    this.startHeartbeat();
    this.telemetry.record("sleep", "web_audio.program_scheduled", {
      startColor: schedule.startColor,
      targetColor: schedule.targetColor,
      totalSec: Number((schedule.totalMs / 1000).toFixed(1)),
      remainingSec: Number(remainingTotalSec.toFixed(1)),
      crossfadeSec: Number(((schedule.crossfadeEndMs - schedule.maskingEndMs) / 1000).toFixed(1)),
      fadeOutSec: Number((schedule.fadeOutMs / 1000).toFixed(1)),
      settleGainDb: schedule.settleGainDb,
    });
  }

  syncSleepProgram(schedule: SleepProgramSchedule, elapsedMs: number): void {
    // Web Audio automation runs natively on the audio thread; just track fading state
    this.isFadingState = elapsedMs >= schedule.settleEndMs;
  }

  pause(): void {
    if (!this.isPlayingState) return;
    this.fadeOutAndStop(0.25);
    this.isPlayingState = false;
    this.isFadingState = false;
    this.autoSleepActive = false;
    this.stopHeartbeat();
    this.telemetry.record("audio", "web_audio.pause");
  }

  stop(): void {
    this.fadeOutAndStop(MANUAL_STOP_FADE_SEC);
    this.isPlayingState = false;
    this.isFadingState = false;
    this.autoSleepActive = false;
    this.stopHeartbeat();
  }

  setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.desiredVolume = clamped;
    if (this.ctx && this.masterGain && (!this.isFadingState || this.autoSleepActive)) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(clamped, now, 0.03);
    }
  }

  async startFadeOut(remainingMs: number): Promise<void> {
    if (!this.ctx || !this.masterGain || !this.isPlayingState || this.isFadingState) {
      return;
    }
    this.isFadingState = true;
    const durationSec = Math.max(0.2, remainingMs / 1000);
    const now = this.ctx.currentTime;

    // dB-linear fade curve on masterGain
    const steps = 64;
    const curve = new Float32Array(steps);
    const startGain = Math.max(0.0001, this.masterGain.gain.value);
    for (let i = 0; i < steps; i++) {
      curve[i] = startGain * evaluateFadeOutEnvelope(i / (steps - 1), remainingMs);
    }

    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueCurveAtTime(curve, now, durationSec);

    this.telemetry.record("audio", "web_audio.fade_curve", {
      durationSec: Number(durationSec.toFixed(2)),
      floorDb: -50,
      startGainLinear: Number(startGain.toFixed(4)),
    });
  }

  getDiagnostics(): EngineDiagnostics {
    const ctx = this.ctx;
    const durationSec = this.audioBuffer?.duration ?? 0;
    const elapsed = ctx && this.isPlayingState ? Math.max(0, ctx.currentTime - this.startedAtCtxSec) : 0;
    const currentTimeSec = durationSec > 0 ? elapsed % durationSec : 0;

    return {
      kind: this.kind,
      isPlaying: this.isPlayingState,
      isFading: this.isFadingState,
      autoSleepActive: this.autoSleepActive,
      autoSleepTier: this.autoSleepActive ? "web-audio-scheduled" : "none",
      volume: this.desiredVolume,
      volumeControllable: true,
      currentTimeSec: Number(currentTimeSec.toFixed(2)),
      durationSec: Number(durationSec.toFixed(2)),
      readyState: this.audioBuffer ? 4 : 0,
      loop: true,
      audioContextState: ctx?.state ?? "uninitialized",
      sampleRate: ctx?.sampleRate,
      baseLatencyMs:
        typeof ctx?.baseLatency === "number" ? Number((ctx.baseLatency * 1000).toFixed(2)) : undefined,
      outputLatencyMs:
        typeof (ctx as AudioContext & { outputLatency?: number })?.outputLatency === "number"
          ? Number((((ctx as AudioContext & { outputLatency: number }).outputLatency) * 1000).toFixed(2))
          : undefined,
      heartbeatCount: this.heartbeatCount,
      errorCount: this.errorCount,
      lastError: this.lastError,
    };
  }

  private fadeOutAndStop(fadeSec: number): void {
    const s1 = this.primarySource;
    const s2 = this.secondarySource;
    this.primarySource = null;
    this.secondarySource = null;
    if (!s1 && !s2) return;

    if (this.ctx && this.masterGain) {
      const now = this.ctx.currentTime;
      const safeFade = Math.max(0.05, fadeSec);
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
      this.masterGain.gain.linearRampToValueAtTime(0.0001, now + safeFade);
      for (const s of [s1, s2]) {
        if (!s) continue;
        s.onended = null;
        try {
          s.stop(now + safeFade + 0.03);
        } catch {
          // Already stopped
        }
      }
    } else {
      for (const s of [s1, s2]) {
        if (!s) continue;
        s.onended = null;
        try {
          s.stop();
        } catch {
          // Ignore
        }
      }
    }
  }

  private stopSourcesNow(): void {
    for (const s of [this.primarySource, this.secondarySource]) {
      if (!s) continue;
      s.onended = null;
      try {
        s.stop();
        s.disconnect();
      } catch {
        // Ignore
      }
    }
    this.primarySource = null;
    this.secondarySource = null;
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      this.heartbeatCount += 1;
      this.callbacks.onHeartbeat();
    }, 250);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  dispose(): void {
    this.stopHeartbeat();
    this.stopSourcesNow();
    if (this.ctx && this.ctx.state !== "closed") {
      void this.ctx.close();
    }
    this.ctx = null;
    this.masterGain = null;
    this.primaryGain = null;
    this.secondaryGain = null;
    this.audioBuffer = null;
    this.isPlayingState = false;
    this.isFadingState = false;
    this.autoSleepActive = false;
  }
}

// Keep helper reference available if needed for future dB diagnostics
export { dbToLinear };
