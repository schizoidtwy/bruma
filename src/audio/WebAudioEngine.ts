import type { TelemetryCollector } from "../core/telemetry/collector.ts";
import type { EngineDiagnostics, GeneratedNoiseAsset } from "../core/types.ts";
import type { AudioEnginePort, EngineCallbacks } from "./AudioEnginePort.ts";

/**
 * Sample-accurate gapless Web Audio API playback engine (desktop & optional Android).
 * Decodes Int16 PCM directly into an AudioBuffer (zero decodeAudioData latency)
 * and uses a GainNode for click-free start/stop/volume ramps and linear sleep fade-out.
 */
export class WebAudioEngine implements AudioEnginePort {
  readonly kind = "web-audio" as const;

  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private audioBuffer: AudioBuffer | null = null;
  private currentAsset: GeneratedNoiseAsset | null = null;
  private readonly callbacks: EngineCallbacks;
  private readonly telemetry: TelemetryCollector;
  private desiredVolume = 0.55;
  private isPlayingState = false;
  private isFadingState = false;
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
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = 0;
      this.gainNode.connect(this.ctx.destination);

      this.ctx.onstatechange = () => {
        this.telemetry.record("audio", "web_audio.statechange", {
          state: this.ctx?.state ?? "closed",
        });
      };
    }
    return this.ctx;
  }

  async loadAsset(asset: GeneratedNoiseAsset): Promise<void> {
    const wasPlaying = this.isPlayingState;
    this.currentAsset = asset;
    this.isFadingState = false;

    const ctx = this.ensureContext(asset.sampleRate);
    const frameCount = Math.floor(asset.loopPcm.length / asset.channels);
    const buffer = ctx.createBuffer(asset.channels, frameCount, asset.sampleRate);

    for (let c = 0; c < asset.channels; c++) {
      const chData = buffer.getChannelData(c);
      for (let i = 0; i < frameCount; i++) {
        chData[i] = asset.loopPcm[i * asset.channels + c]! / 32768;
      }
    }

    this.audioBuffer = buffer;
    this.telemetry.record("audio", "web_audio.loaded", {
      color: asset.color,
      channels: asset.channels,
      sampleRate: asset.sampleRate,
      durationSec: buffer.duration,
    });

    if (wasPlaying) {
      this.stopSourceOnly();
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

    this.stopSourceOnly();

    const src = ctx.createBufferSource();
    src.buffer = this.audioBuffer;
    src.loop = true;
    src.connect(this.gainNode!);

    const now = ctx.currentTime;
    this.gainNode!.gain.cancelScheduledValues(now);
    this.gainNode!.gain.setValueAtTime(0.0001, now);
    this.gainNode!.gain.linearRampToValueAtTime(Math.max(0.0001, this.desiredVolume), now + 0.08);

    src.start(now);
    this.sourceNode = src;
    this.startedAtCtxSec = now;
    this.isPlayingState = true;
    this.isFadingState = false;

    this.startHeartbeat();
    this.telemetry.record("audio", "web_audio.playing", {
      ctxState: ctx.state,
      sampleRate: ctx.sampleRate,
    });
  }

  pause(): void {
    if (!this.isPlayingState) return;
    this.fadeOutAndStopQuick();
    this.isPlayingState = false;
    this.isFadingState = false;
    this.stopHeartbeat();
    this.telemetry.record("audio", "web_audio.pause");
  }

  stop(): void {
    this.fadeOutAndStopQuick();
    this.isPlayingState = false;
    this.isFadingState = false;
    this.stopHeartbeat();
  }

  setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, volume));
    this.desiredVolume = clamped;
    if (this.ctx && this.gainNode && !this.isFadingState) {
      const now = this.ctx.currentTime;
      this.gainNode.gain.cancelScheduledValues(now);
      this.gainNode.gain.setTargetAtTime(clamped, now, 0.025);
    }
  }

  async startFadeOut(remainingMs: number): Promise<void> {
    if (!this.ctx || !this.gainNode || !this.isPlayingState || this.isFadingState) {
      return;
    }
    this.isFadingState = true;
    const durationSec = Math.max(0.1, remainingMs / 1000);
    const now = this.ctx.currentTime;

    this.gainNode.gain.cancelScheduledValues(now);
    this.gainNode.gain.setValueAtTime(Math.max(0.0001, this.gainNode.gain.value), now);
    this.gainNode.gain.linearRampToValueAtTime(0.0001, now + durationSec);

    this.telemetry.record("audio", "web_audio.fade_ramp", {
      durationSec: Number(durationSec.toFixed(2)),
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

  private fadeOutAndStopQuick(): void {
    const src = this.sourceNode;
    this.sourceNode = null;
    if (!src) return;

    if (this.ctx && this.gainNode) {
      const now = this.ctx.currentTime;
      this.gainNode.gain.cancelScheduledValues(now);
      this.gainNode.gain.setValueAtTime(this.gainNode.gain.value, now);
      this.gainNode.gain.linearRampToValueAtTime(0.0001, now + 0.04);
      try {
        src.stop(now + 0.05);
      } catch {
        // Already stopped
      }
    } else {
      try {
        src.stop();
      } catch {
        // Already stopped
      }
    }
  }

  private stopSourceOnly(): void {
    if (this.sourceNode) {
      try {
        this.sourceNode.stop();
        this.sourceNode.disconnect();
      } catch {
        // Ignore already stopped
      }
      this.sourceNode = null;
    }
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
    this.stopSourceOnly();
    if (this.ctx && this.ctx.state !== "closed") {
      void this.ctx.close();
    }
    this.ctx = null;
    this.gainNode = null;
    this.audioBuffer = null;
    this.isPlayingState = false;
    this.isFadingState = false;
  }
}
