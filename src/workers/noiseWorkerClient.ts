import type { CrossfadeBridgeOptions } from "../core/dsp/generateAsset.ts";
import { DEFAULT_FADE_OUT_SEC, NOISE_PRESETS, presetSampleRate, shapeKey } from "../core/dsp/presets.ts";
import type { TelemetryCollector } from "../core/telemetry/collector.ts";
import type { GenerateAssetOptions, GeneratedNoiseAsset } from "../core/types.ts";
import type { NoiseWorkerRequest, NoiseWorkerResponse } from "./noise.worker.ts";

/**
 * Main-thread DSP fallback (only when Web Workers are unavailable). Loaded lazily so the
 * synthesis engine is never downloaded twice (it already lives in noise.worker.ts).
 */
function loadMainThreadDsp(): Promise<typeof import("../core/dsp/generateAsset.ts")> {
  return import("../core/dsp/generateAsset.ts");
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

/**
 * Off-thread noise generator client with in-memory LRU caching and automatic
 * main-thread fallback if Web Workers are unavailable.
 */
export class NoiseWorkerClient {
  private worker: Worker | null = null;
  private readonly workerSupported: boolean;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly cache = new Map<string, GeneratedNoiseAsset>();
  private readonly maxCacheEntries = 6;
  private readonly telemetry: TelemetryCollector;

  constructor(telemetry: TelemetryCollector) {
    this.telemetry = telemetry;
    this.workerSupported = typeof Worker !== "undefined";
    if (this.workerSupported) {
      try {
        this.worker = new Worker(new URL("./noise.worker.ts", import.meta.url), {
          type: "module",
        });
        this.worker.onmessage = (event: MessageEvent<NoiseWorkerResponse>) => {
          this.handleMessage(event.data);
        };
        this.worker.onerror = (err) => {
          this.telemetry.record("error", "worker.error", { message: err.message });
          for (const [, req] of this.pending) {
            req.reject(new Error(err.message || "Noise worker error"));
          }
          this.pending.clear();
          this.worker?.terminate();
          this.worker = null;
        };
      } catch (err) {
        this.telemetry.record("dsp", "worker.init_fallback", {
          reason: err instanceof Error ? err.message : String(err),
        });
        this.worker = null;
      }
    }
  }

  isWorkerActive(): boolean {
    return this.worker !== null;
  }

  getCacheKeys(): readonly string[] {
    return Array.from(this.cache.keys());
  }

  private buildKey(options: GenerateAssetOptions): string {
    const preset = NOISE_PRESETS[options.color];
    const profile = options.spectralProfile ?? "sleep";
    const sr = options.sampleRate ?? presetSampleRate(options.color);
    const ch = options.channels ?? 2;
    const dur = options.loopDurationSec ?? preset.defaultDurationSec;
    const loopGain = options.loopGainDb ?? 0;
    const fade = options.fadeDurationSec ?? DEFAULT_FADE_OUT_SEC;
    const fadeSr = options.fadeSampleRate ?? sr;
    const fadeMono = options.fadeMono ? "1ch" : `${ch}ch`;
    const fadeGain = options.fadeGainDb ?? 0;
    const shape = shapeKey(options.tone, options.layer) + (options.relayFadeSec ? `:r${options.relayFadeSec}` : "");
    return `${options.color}:${profile}:${ch}ch:${sr}hz:${dur}s:lg${loopGain}:f${fade}s@${fadeSr}hz:${fadeMono}:g${fadeGain}${shape}`;
  }

  async getOrGenerate(options: GenerateAssetOptions): Promise<GeneratedNoiseAsset> {
    const key = this.buildKey(options);
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      this.telemetry.increment("cacheHits");
      this.telemetry.setLastGeneration(cached.stats);
      this.telemetry.record("dsp", "cache.hit", { key });
      return cached;
    }

    this.telemetry.record("dsp", "generate.start", {
      key,
      viaWorker: this.worker !== null,
    });

    const asset = await this.runAssetGeneration(options);
    this.storeInCache(key, asset);
    this.telemetry.increment("workerGenerations");
    this.telemetry.setLastGeneration(asset.stats);
    this.telemetry.record("dsp", "generate.complete", {
      key,
      generationMs: asset.stats.generationMs,
      lufs: asset.stats.kWeightedLufs,
      peakDbfs: asset.stats.peakDbfs,
      byteLength: asset.stats.byteLength,
    });
    return asset;
  }

  async generateCrossfadeBridge(options: CrossfadeBridgeOptions): Promise<ArrayBuffer> {
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    let wav: ArrayBuffer;
    if (!this.worker) {
      wav = (await loadMainThreadDsp()).generateCrossfadeBridgeWav(options);
    } else {
      const requestId = this.nextRequestId++;
      // Pass structured clone of Int16Arrays (preserving cached loopPcm buffers on main thread)
      const payload: NoiseWorkerRequest = { type: "crossfade", requestId, options };
      wav = await new Promise<ArrayBuffer>((resolve, reject) => {
        this.pending.set(requestId, {
          resolve: (v) => resolve(v as ArrayBuffer),
          reject,
        });
        this.worker!.postMessage(payload);
      });
    }
    const ms = Number(((typeof performance !== "undefined" ? performance.now() : Date.now()) - t0).toFixed(1));
    this.telemetry.record("dsp", "crossfade_bridge.complete", {
      durationSec: options.durationSec,
      targetSampleRate: options.targetSampleRate ?? 16_000,
      channels: options.channels,
      bytes: wav.byteLength,
      generationMs: ms,
    });
    return wav;
  }

  private runAssetGeneration(options: GenerateAssetOptions): Promise<GeneratedNoiseAsset> {
    if (!this.worker) {
      return loadMainThreadDsp().then((dsp) => dsp.generateNoiseAsset(options));
    }

    const requestId = this.nextRequestId++;
    const payload: NoiseWorkerRequest = { type: "asset", requestId, options };

    return new Promise<GeneratedNoiseAsset>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: (v) => resolve(v as GeneratedNoiseAsset),
        reject,
      });
      this.worker!.postMessage(payload);
    });
  }

  private handleMessage(msg: NoiseWorkerResponse): void {
    const req = this.pending.get(msg.requestId);
    if (!req) return;
    this.pending.delete(msg.requestId);
    if (!msg.ok) {
      req.reject(new Error(msg.error));
      return;
    }
    if (msg.type === "crossfade") {
      req.resolve(msg.wav);
    } else {
      req.resolve(msg.asset);
    }
  }

  private storeInCache(key: string, asset: GeneratedNoiseAsset): void {
    if (this.cache.size >= this.maxCacheEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, asset);
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
    this.cache.clear();
  }
}
