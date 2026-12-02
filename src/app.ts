import {
  createAudioEngine,
  detectDeviceProfile,
  resolveEngineKind,
  type DeviceProfile,
} from "./audio/AudioEngineFactory.ts";
import type { AudioEnginePort } from "./audio/AudioEnginePort.ts";
import { DEFAULT_FADE_OUT_SEC } from "./core/dsp/generateAsset.ts";
import { AppStore, createInitialState } from "./core/state/store.ts";
import { TelemetryCollector } from "./core/telemetry/collector.ts";
import { SleepTimer } from "./core/timer/sleepTimer.ts";
import type {
  AppState,
  ChannelMode,
  DebugSnapshot,
  EnginePreference,
  GeneratedNoiseAsset,
  NoiseColor,
  PlatformDiagnostics,
} from "./core/types.ts";
import { attachDebugBridge } from "./debug/debugBridge.ts";
import { configureAudioSession, type AudioSessionInfo } from "./platform/audioSession.ts";
import { MediaSessionAdapter } from "./platform/mediaSession.ts";
import { PerformanceMonitor } from "./platform/performanceMonitor.ts";
import { registerServiceWorker } from "./platform/serviceWorker.ts";
import { loadPreferences, savePreferences } from "./platform/storage.ts";
import { VisibilityAdapter } from "./platform/visibility.ts";
import { NoiseWorkerClient } from "./workers/noiseWorkerClient.ts";

export const APP_VERSION = "0.1.0";

function isDebugQueryActive(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    const val = params.get("debug");
    return val === "1" || val === "true";
  } catch {
    return false;
  }
}

export class BrumaController {
  readonly store: AppStore;
  readonly telemetry: TelemetryCollector;

  private readonly timer: SleepTimer;
  private readonly workerClient: NoiseWorkerClient;
  private readonly mediaSession: MediaSessionAdapter;
  private readonly visibility: VisibilityAdapter;
  private readonly perfMonitor: PerformanceMonitor;
  private readonly deviceProfile: DeviceProfile;
  private readonly audioSessionInfo: AudioSessionInfo;

  private engine: AudioEnginePort;
  private loadedAssetKey: string | null = null;
  private loadSequence = 0;
  private uiTickInterval: number | null = null;
  private serviceWorkerStatus: PlatformDiagnostics["serviceWorkerStatus"] = "pending";

  constructor() {
    this.telemetry = new TelemetryCollector(250);
    this.deviceProfile = detectDeviceProfile();
    const prefs = loadPreferences();
    const debugFromUrl = isDebugQueryActive();
    const enginePreference: EnginePreference = prefs.enginePreference ?? "auto";
    const activeEngine = resolveEngineKind(enginePreference, this.deviceProfile);

    this.store = new AppStore(
      createInitialState({
        color: prefs.color ?? "pink",
        volume: prefs.volume ?? 0.55,
        channels: prefs.channels ?? 2,
        enginePreference,
        activeEngine,
        debugEnabled: debugFromUrl || (prefs.debugEnabled ?? false),
      })
    );

    this.timer = new SleepTimer();
    this.workerClient = new NoiseWorkerClient(this.telemetry);
    this.perfMonitor = new PerformanceMonitor();
    this.audioSessionInfo = configureAudioSession(this.telemetry);

    this.engine = createAudioEngine(activeEngine, this.buildEngineCallbacks(), this.telemetry);
    this.engine.setVolume(this.store.getState().volume);

    this.mediaSession = new MediaSessionAdapter(
      {
        onPlay: () => {
          void this.play();
        },
        onPause: () => {
          this.pause();
        },
        onStop: () => {
          this.stop();
        },
      },
      this.telemetry
    );

    this.visibility = new VisibilityAdapter(() => {
      this.evaluateTimer("visibility");
    }, this.telemetry);

    this.registerDebugBridge();
    this.telemetry.record("lifecycle", "app.boot", {
      version: APP_VERSION,
      activeEngine,
      isIOS: this.deviceProfile.isIOS,
      isAndroid: this.deviceProfile.isAndroid,
      isSecureContext: window.isSecureContext,
    });

    void registerServiceWorker(this.telemetry).then((status) => {
      this.serviceWorkerStatus = status;
    });
  }

  private buildEngineCallbacks() {
    return {
      onHeartbeat: () => {
        this.evaluateTimer("heartbeat");
      },
      onEnded: () => {
        this.telemetry.record("audio", "engine.ended");
        this.timer.clear();
        this.stopUiTick();
        this.mediaSession.setPlaybackState("paused");
        this.store.patch({
          status: "idle",
          timer: this.timer.getSnapshot(),
        });
      },
      onError: (message: string) => {
        this.stopUiTick();
        this.mediaSession.setPlaybackState("paused");
        this.store.patch({
          status: "error",
          errorMessage: message,
        });
      },
    };
  }

  private registerDebugBridge(): void {
    attachDebugBridge({
      getSnapshot: () => this.getDebugSnapshot(),
      exportJson: () => JSON.stringify(this.getDebugSnapshot(), null, 2),
      getEvents: (limit?: number) => this.telemetry.getEvents(limit),
      clearEvents: () => this.telemetry.clearEvents(),
      setEngine: (pref: EnginePreference) => this.setEnginePreference(pref),
      setChannels: (ch: ChannelMode) => this.setChannels(ch),
      triggerTimer: (durationSec: number, fadeOutSec?: number) => {
        const fade = fadeOutSec ?? Math.min(DEFAULT_FADE_OUT_SEC, Math.max(1, Math.floor(durationSec / 2)));
        this.setSleepTimer(durationSec * 1000, fade * 1000);
      },
      togglePanel: (force?: boolean) => this.toggleDebug(force),
    });
  }

  private persist(): void {
    const s = this.store.getState();
    savePreferences({
      color: s.color,
      volume: s.volume,
      channels: s.channels,
      enginePreference: s.enginePreference,
      debugEnabled: s.debugEnabled,
    });
  }

  private async ensureAssetLoaded(color: NoiseColor, channels: ChannelMode): Promise<GeneratedNoiseAsset | null> {
    const key = `${color}:${channels}:${this.engine.kind}`;
    const seq = ++this.loadSequence;

    if (this.loadedAssetKey === key) {
      return null;
    }

    const prevStatus = this.store.getState().status;
    if (prevStatus !== "playing" && prevStatus !== "fading") {
      this.store.patch({ status: "generating", errorMessage: null });
    }

    const asset = await this.workerClient.getOrGenerate({
      color,
      channels,
      fadeDurationSec: DEFAULT_FADE_OUT_SEC,
    });

    if (seq !== this.loadSequence) {
      return null; // Superseded by a newer user selection
    }

    await this.engine.loadAsset(asset);
    this.loadedAssetKey = key;
    this.store.patch({
      generatedCacheKeys: this.workerClient.getCacheKeys(),
    });
    return asset;
  }

  async play(): Promise<void> {
    const state = this.store.getState();
    this.telemetry.record("ui", "intent.play", { color: state.color, engine: this.engine.kind });

    try {
      await this.ensureAssetLoaded(state.color, state.channels);
      this.engine.setVolume(this.store.getState().volume);
      await this.engine.play();

      this.telemetry.increment("playCount");
      this.mediaSession.updateMetadata(state.color);
      this.mediaSession.setPlaybackState("playing");

      // Resume paused timer if one was active
      if (this.timer.getSnapshot().phase === "paused") {
        const resumed = this.timer.resume();
        this.telemetry.record("timer", "timer.resume", { remainingMs: resumed.remainingMs });
        if (resumed.phase === "fading") {
          void this.engine.startFadeOut(resumed.remainingMs);
        }
        this.startUiTick();
      } else if (this.timer.getSnapshot().phase === "running" || this.timer.getSnapshot().phase === "fading") {
        this.startUiTick();
      }

      const timerSnap = this.timer.getSnapshot();
      this.store.patch({
        status: timerSnap.phase === "fading" ? "fading" : "playing",
        timer: timerSnap,
        errorMessage: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.telemetry.record("error", "play.failed", { message: msg });
      this.store.patch({ status: "error", errorMessage: msg });
    }
  }

  pause(): void {
    const state = this.store.getState();
    if (state.status !== "playing" && state.status !== "fading") {
      return;
    }
    this.telemetry.record("ui", "intent.pause");
    this.engine.pause();
    this.mediaSession.setPlaybackState("paused");

    // Lock-screen sync invariant: pausing audio MUST also pause the sleep timer
    const snap = this.timer.pause();
    if (snap.phase === "paused") {
      this.telemetry.record("timer", "timer.pause", { remainingMs: snap.remainingMs });
    }
    this.stopUiTick();

    this.store.patch({
      status: "paused",
      timer: snap,
    });
  }

  stop(): void {
    this.telemetry.record("ui", "intent.stop");
    this.engine.stop();
    this.mediaSession.setPlaybackState("paused");
    const snap = this.timer.clear();
    this.stopUiTick();
    this.store.patch({
      status: "idle",
      timer: snap,
    });
  }

  async togglePlay(): Promise<void> {
    const status = this.store.getState().status;
    if (status === "playing" || status === "fading") {
      this.pause();
    } else {
      await this.play();
    }
  }

  async selectColor(color: NoiseColor): Promise<void> {
    const prev = this.store.getState();
    if (prev.color === color) return;

    this.telemetry.increment("colorSwitches");
    this.telemetry.record("ui", "intent.select_color", { from: prev.color, to: color });

    const wasPlaying = prev.status === "playing" || prev.status === "fading";
    this.store.patch({ color, errorMessage: null });
    this.persist();

    if (wasPlaying) {
      try {
        await this.ensureAssetLoaded(color, prev.channels);
        this.mediaSession.updateMetadata(color);
        const timerSnap = this.timer.getSnapshot();
        if (timerSnap.phase === "fading") {
          await this.engine.startFadeOut(timerSnap.remainingMs);
        }
        this.store.patch({
          status: timerSnap.phase === "fading" ? "fading" : "playing",
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.telemetry.record("error", "color_switch.failed", { message: msg });
        this.store.patch({ status: "error", errorMessage: msg });
      }
    } else {
      // Invalidate loaded key so next play generates/loads the new color
      this.loadedAssetKey = null;
    }
  }

  setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, Number(volume.toFixed(3))));
    this.engine.setVolume(clamped);
    this.store.patch({ volume: clamped });
    this.persist();
  }

  setSleepTimer(durationMs: number, fadeOutMs = DEFAULT_FADE_OUT_SEC * 1000): void {
    if (durationMs <= 0) {
      this.clearSleepTimer();
      return;
    }
    const snap = this.timer.start(durationMs, fadeOutMs);
    this.telemetry.record("timer", "timer.start", {
      durationMs: snap.durationMs,
      fadeOutMs: snap.fadeOutMs,
      phase: snap.phase,
    });

    const isPlaying =
      this.store.getState().status === "playing" || this.store.getState().status === "fading";

    if (!isPlaying) {
      // Keep timer paused until playback starts, or let user press play
      const pausedSnap = this.timer.pause();
      this.store.patch({ timer: pausedSnap });
      return;
    }

    this.startUiTick();
    if (snap.phase === "fading") {
      this.telemetry.increment("fadeTriggers");
      void this.engine.startFadeOut(snap.remainingMs);
      this.store.patch({ status: "fading", timer: snap });
    } else {
      this.store.patch({ timer: snap });
    }
  }

  clearSleepTimer(): void {
    const prevPhase = this.timer.getSnapshot().phase;
    const snap = this.timer.clear();
    this.stopUiTick();
    this.telemetry.record("timer", "timer.clear", { prevPhase });

    const st = this.store.getState();
    if (st.status === "fading") {
      // Restore loop playback cleanly if user cancels timer mid-fade
      this.loadedAssetKey = null;
      void this.play();
    } else {
      this.store.patch({ timer: snap });
    }
  }

  async setEnginePreference(pref: EnginePreference): Promise<void> {
    const resolved = resolveEngineKind(pref, this.deviceProfile);
    const prevState = this.store.getState();
    const wasPlaying = prevState.status === "playing" || prevState.status === "fading";

    this.telemetry.record("audio", "engine.switch", {
      preference: pref,
      from: this.engine.kind,
      to: resolved,
      wasPlaying,
    });

    if (resolved !== this.engine.kind) {
      this.engine.dispose();
      this.engine = createAudioEngine(resolved, this.buildEngineCallbacks(), this.telemetry);
      this.engine.setVolume(prevState.volume);
      this.loadedAssetKey = null;
    }

    this.store.patch({
      enginePreference: pref,
      activeEngine: resolved,
    });
    this.persist();

    if (wasPlaying) {
      await this.play();
    }
  }

  async setChannels(channels: ChannelMode): Promise<void> {
    const prev = this.store.getState();
    if (prev.channels === channels) return;

    const wasPlaying = prev.status === "playing" || prev.status === "fading";
    this.telemetry.record("dsp", "channels.change", { from: prev.channels, to: channels });
    this.loadedAssetKey = null;
    this.store.patch({ channels });
    this.persist();

    if (wasPlaying) {
      await this.play();
    }
  }

  toggleDebug(force?: boolean): void {
    const next = force !== undefined ? force : !this.store.getState().debugEnabled;
    this.telemetry.record("ui", "debug.toggle", { enabled: next });
    this.store.patch({ debugEnabled: next });
    this.persist();
  }

  private evaluateTimer(source: "heartbeat" | "interval" | "visibility"): void {
    const phase = this.timer.getSnapshot().phase;
    if (phase !== "running" && phase !== "fading") {
      return;
    }

    const expectedCadence = source === "heartbeat" ? 300 : 1000;
    const result = this.timer.evaluate(undefined, expectedCadence);

    if (result.snapshot.lastDriftMs > 1500) {
      this.telemetry.record("timer", "timer.drift_detected", {
        source,
        driftMs: result.snapshot.lastDriftMs,
        remainingMs: result.snapshot.remainingMs,
      });
    }

    if (result.enteredFading) {
      this.telemetry.increment("fadeTriggers");
      this.telemetry.record("timer", "timer.enter_fading", {
        source,
        remainingMs: result.snapshot.remainingMs,
      });
      void this.engine.startFadeOut(result.snapshot.remainingMs);
      this.store.patch({
        status: "fading",
        timer: result.snapshot,
      });
      return;
    }

    if (result.completed) {
      this.telemetry.record("timer", "timer.completed", { source });
      this.engine.stop();
      this.stopUiTick();
      this.mediaSession.setPlaybackState("paused");
      this.store.patch({
        status: "idle",
        timer: result.snapshot,
      });
      return;
    }

    // Update UI state only when visible or when displayed seconds changed
    const prevSec = Math.ceil(this.store.getState().timer.remainingMs / 1000);
    const nextSec = Math.ceil(result.snapshot.remainingMs / 1000);
    if (prevSec !== nextSec || this.store.getState().debugEnabled) {
      this.store.patch({ timer: result.snapshot });
    }
  }

  private startUiTick(): void {
    this.stopUiTick();
    this.uiTickInterval = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        this.evaluateTimer("interval");
      }
    }, 1000);
  }

  private stopUiTick(): void {
    if (this.uiTickInterval !== null) {
      window.clearInterval(this.uiTickInterval);
      this.uiTickInterval = null;
    }
  }

  getPlatformDiagnostics(): PlatformDiagnostics {
    const nav = navigator as Navigator & { deviceMemory?: number };
    const isStandalone =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone);

    return {
      isSecureContext: window.isSecureContext,
      visibilityState: document.visibilityState,
      online: navigator.onLine,
      isStandalonePwa: isStandalone,
      isIOS: this.deviceProfile.isIOS,
      isAndroid: this.deviceProfile.isAndroid,
      audioSessionSupported: this.audioSessionInfo.supported,
      audioSessionType: this.audioSessionInfo.type,
      mediaSessionSupported: this.mediaSession.supported,
      serviceWorkerStatus: this.serviceWorkerStatus,
      hardwareConcurrency: navigator.hardwareConcurrency || 0,
      deviceMemoryGb: typeof nav.deviceMemory === "number" ? nav.deviceMemory : null,
    };
  }

  getDebugSnapshot(): DebugSnapshot {
    return this.telemetry.buildSnapshot({
      appVersion: APP_VERSION,
      userAgent: navigator.userAgent,
      state: this.store.getState(),
      workerSupported: this.workerClient.isWorkerActive(),
      audio: this.engine.getDiagnostics(),
      platform: this.getPlatformDiagnostics(),
      performance: this.perfMonitor.getDiagnostics(),
    });
  }

  getState(): AppState {
    return this.store.getState();
  }

  dispose(): void {
    this.stopUiTick();
    this.visibility.dispose();
    this.perfMonitor.dispose();
    this.engine.dispose();
    this.workerClient.dispose();
  }
}
