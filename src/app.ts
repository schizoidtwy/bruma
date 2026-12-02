import {
  createAudioEngine,
  detectDeviceProfile,
  resolveEngineKind,
  type DeviceProfile,
} from "./audio/AudioEngineFactory.ts";
import type { AudioEnginePort, EngineCallbacks } from "./audio/AudioEnginePort.ts";
import { DEFAULT_FADE_OUT_SEC } from "./core/dsp/generateAsset.ts";
import {
  FOCUS_EXTEND_MS,
  FOCUS_FADE_OUT_MS,
  FocusSession,
} from "./core/focus/focusSession.ts";
import {
  buildSleepProgramSchedule,
  createIdleSleepProgramSnapshot,
  DEFAULT_SLEEP_PROGRAM_MIN,
  evaluateSleepProgram,
} from "./core/sleep/sleepProgram.ts";
import { AppStore, createInitialState } from "./core/state/store.ts";
import { TelemetryCollector } from "./core/telemetry/collector.ts";
import { SessionHistory } from "./core/telemetry/sessionHistory.ts";
import { SleepTimer, SYSTEM_CLOCK, type Clock } from "./core/timer/sleepTimer.ts";
import type {
  ActiveEngineKind,
  AppState,
  ChannelMode,
  DebugSnapshot,
  EnginePreference,
  FocusPresetId,
  FocusSoundOption,
  GenerateAssetOptions,
  GeneratedNoiseAsset,
  NoiseColor,
  PlatformDiagnostics,
  PlaybackMode,
  SessionRecord,
  SleepProgramPhase,
  SleepProgramSchedule,
  SpectralProfile,
} from "./core/types.ts";
import { attachDebugBridge } from "./debug/debugBridge.ts";
import { configureAudioSession, type AudioSessionInfo } from "./platform/audioSession.ts";
import { requestBreakAlertPermission, triggerBreakFinishedAlert } from "./platform/breakAlert.ts";
import { MediaSessionAdapter } from "./platform/mediaSession.ts";
import { PerformanceMonitor } from "./platform/performanceMonitor.ts";
import { registerServiceWorker, type ServiceWorkerHandle } from "./platform/serviceWorker.ts";
import {
  loadPreferences,
  loadSessionHistory,
  savePreferences,
  saveSessionHistory,
  type PersistedPreferences,
} from "./platform/storage.ts";
import { VisibilityAdapter } from "./platform/visibility.ts";
import { NoiseWorkerClient } from "./workers/noiseWorkerClient.ts";
import type { CrossfadeBridgeOptions } from "./core/dsp/generateAsset.ts";

export const APP_VERSION = "1.0.0-beta.1";

export interface NoiseGeneratorClientPort {
  isWorkerActive(): boolean;
  getCacheKeys(): readonly string[];
  getOrGenerate(options: GenerateAssetOptions): Promise<GeneratedNoiseAsset>;
  generateCrossfadeBridge(options: CrossfadeBridgeOptions): Promise<ArrayBuffer>;
  dispose(): void;
}

export interface BrumaControllerDeps {
  readonly clock?: Clock;
  readonly deviceProfile?: DeviceProfile;
  readonly initialPrefs?: PersistedPreferences;
  readonly engineFactory?: (
    kind: ActiveEngineKind,
    callbacks: EngineCallbacks,
    telemetry: TelemetryCollector
  ) => AudioEnginePort;
  readonly workerClient?: NoiseGeneratorClientPort;
  readonly skipBrowserPlatform?: boolean;
}

function isDebugQueryActive(): boolean {
  try {
    if (typeof window === "undefined") return false;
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

  private readonly clock: Clock;
  private readonly timer: SleepTimer;
  private readonly focus: FocusSession;
  private readonly sessionHistory: SessionHistory;
  private readonly workerClient: NoiseGeneratorClientPort;
  private readonly mediaSession: MediaSessionAdapter | null;
  private readonly visibility: VisibilityAdapter | null;
  private readonly perfMonitor: PerformanceMonitor | null;
  private readonly deviceProfile: DeviceProfile;
  private readonly audioSessionInfo: AudioSessionInfo;
  private readonly engineFactory: (
    kind: ActiveEngineKind,
    callbacks: EngineCallbacks,
    telemetry: TelemetryCollector
  ) => AudioEnginePort;
  private readonly skipBrowserPlatform: boolean;

  private engine: AudioEnginePort;
  private swHandle: ServiceWorkerHandle | null = null;
  private loadedAssetKey: string | null = null;
  private loadSequence = 0;
  private uiTickInterval: number | null = null;
  private serviceWorkerStatus: PlatformDiagnostics["serviceWorkerStatus"] = "pending";

  // Active session audit tracking
  private activeSessionStartedAtMs: number | null = null;
  private activeSessionErrorBaseline = 0;

  // Wall-clock tracking for Auto Sleep Program
  private sleepSchedule: SleepProgramSchedule | null = null;
  private sleepStartedAtMs: number | null = null;
  private sleepPausedElapsedMs = 0;
  private lastSleepPhase: SleepProgramPhase = "idle";

  constructor(deps: BrumaControllerDeps = {}) {
    this.clock = deps.clock ?? SYSTEM_CLOCK;
    this.skipBrowserPlatform = Boolean(deps.skipBrowserPlatform || typeof window === "undefined");
    this.telemetry = new TelemetryCollector(250, this.clock.now());
    this.deviceProfile =
      deps.deviceProfile ??
      (this.skipBrowserPlatform
        ? { isIOS: false, isAndroid: false, isMobile: false }
        : detectDeviceProfile());
    this.engineFactory = deps.engineFactory ?? createAudioEngine;

    const prefs = deps.initialPrefs ?? (this.skipBrowserPlatform ? {} : loadPreferences());
    const debugFromUrl = isDebugQueryActive();
    const enginePreference: EnginePreference = prefs.enginePreference ?? "auto";
    const activeEngine = resolveEngineKind(enginePreference, this.deviceProfile);
    const focusPresetId: FocusPresetId = prefs.focusPresetId ?? "25-5";
    const focusSound: FocusSoundOption = prefs.focusSound ?? "speech-mask";

    this.timer = new SleepTimer(this.clock);
    this.focus = new FocusSession(focusPresetId, focusSound, this.clock);
    this.sessionHistory = new SessionHistory(
      this.skipBrowserPlatform ? [] : loadSessionHistory()
    );

    this.store = new AppStore(
      createInitialState({
        mode: prefs.mode ?? "auto-sleep",
        color: prefs.color ?? "pink",
        spectralProfile: prefs.spectralProfile ?? "sleep",
        volume: prefs.volume ?? 0.45,
        channels: prefs.channels ?? 2,
        enginePreference,
        activeEngine,
        sleepPresetMinutes: prefs.sleepPresetMinutes ?? DEFAULT_SLEEP_PROGRAM_MIN,
        sleepStartColor: prefs.sleepStartColor ?? "pink",
        focusPresetId,
        focusSound,
        oledMode: prefs.oledMode ?? false,
        focusBreakAlert: prefs.focusBreakAlert ?? false,
        debugEnabled: debugFromUrl || (prefs.debugEnabled ?? false),
      })
    );

    this.workerClient = deps.workerClient ?? new NoiseWorkerClient(this.telemetry);
    this.perfMonitor = this.skipBrowserPlatform ? null : new PerformanceMonitor();
    this.audioSessionInfo = this.skipBrowserPlatform
      ? { supported: false, type: null }
      : configureAudioSession(this.telemetry);

    this.engine = this.engineFactory(activeEngine, this.buildEngineCallbacks(), this.telemetry);
    this.engine.setVolume(this.store.getState().volume);

    this.mediaSession = this.skipBrowserPlatform
      ? null
      : new MediaSessionAdapter(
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

    this.visibility = this.skipBrowserPlatform
      ? null
      : new VisibilityAdapter(() => {
          this.evaluateActiveTimers("visibility");
        }, this.telemetry);

    this.registerDebugBridge();
    this.telemetry.record("lifecycle", "app.boot", {
      version: APP_VERSION,
      mode: this.store.getState().mode,
      spectralProfile: this.store.getState().spectralProfile,
      activeEngine,
      isIOS: this.deviceProfile.isIOS,
      isAndroid: this.deviceProfile.isAndroid,
      isSecureContext: typeof window !== "undefined" ? window.isSecureContext : false,
    });

    if (!this.skipBrowserPlatform) {
      void registerServiceWorker(this.telemetry, () => {
        this.store.patch({ updateAvailable: true });
      }).then((handle) => {
        this.swHandle = handle;
        this.serviceWorkerStatus = handle.status;
      });
    }
  }

  private buildEngineCallbacks(): EngineCallbacks {
    return {
      onHeartbeat: () => {
        this.evaluateActiveTimers("heartbeat");
      },
      onExternalPause: () => {
        this.handleExternalPause();
      },
      onExternalPlay: () => {
        this.telemetry.record("audio", "audio.external_play");
      },
      onEnded: () => {
        const mode = this.store.getState().mode;
        this.telemetry.record("audio", "engine.ended", { mode });

        if (mode === "focus") {
          this.evaluateFocus("heartbeat");
          return;
        }

        this.finishActiveSession(true, "completed");
        this.timer.clear();
        this.stopUiTick();
        this.mediaSession?.setPlaybackState("paused");

        if (this.sleepSchedule) {
          const completed = evaluateSleepProgram(this.sleepSchedule, this.sleepSchedule.totalMs);
          this.sleepStartedAtMs = null;
          this.sleepPausedElapsedMs = 0;
          this.lastSleepPhase = "completed";
          const cur = this.store.getState().sleepProgram;
          this.store.patch({
            status: "idle",
            timer: this.timer.getSnapshot(),
            sleepProgram: {
              ...cur,
              active: false,
              paused: false,
              ...completed,
              totalMs: this.sleepSchedule.totalMs,
              schedule: this.sleepSchedule,
            },
          });
          this.sleepSchedule = null;
          return;
        }

        this.store.patch({
          status: "idle",
          timer: this.timer.getSnapshot(),
        });
      },
      onError: (message: string) => {
        this.finishActiveSession(false, "error");
        this.stopUiTick();
        this.mediaSession?.setPlaybackState("paused");
        this.store.patch({
          status: "error",
          errorMessage: message,
        });
      },
    };
  }

  /**
   * Synchronizes OS-level external audio interruptions (Bluetooth disconnect, phone call, alarm)
   * back to AppStore + SleepTimer / AutoSleep / FocusSession so UI and timers never drift.
   */
  private handleExternalPause(): void {
    const state = this.store.getState();
    if (state.status !== "playing" && state.status !== "fading") {
      return;
    }
    this.telemetry.record("audio", "audio.external_pause_sync", { mode: state.mode });
    this.mediaSession?.setPlaybackState("paused");
    this.stopUiTick();

    if (state.mode === "focus") {
      const snap = this.focus.pause();
      this.store.patch({ status: "paused", focusSession: snap });
      return;
    }

    if (state.mode === "auto-sleep" && this.sleepSchedule && this.sleepStartedAtMs !== null) {
      this.sleepPausedElapsedMs = Math.max(0, this.clock.now() - this.sleepStartedAtMs);
      this.sleepStartedAtMs = null;
      const ev = evaluateSleepProgram(this.sleepSchedule, this.sleepPausedElapsedMs);
      this.store.patch({
        status: "paused",
        sleepProgram: {
          ...state.sleepProgram,
          active: false,
          paused: true,
          ...ev,
          totalMs: this.sleepSchedule.totalMs,
          schedule: this.sleepSchedule,
        },
      });
      return;
    }

    const snap = this.timer.pause();
    this.store.patch({ status: "paused", timer: snap });
  }

  private beginActiveSessionIfNeeded(): void {
    if (this.activeSessionStartedAtMs === null) {
      this.activeSessionStartedAtMs = this.clock.now();
      this.activeSessionErrorBaseline = this.telemetry.getCounters().audioErrors;
    }
  }

  private finishActiveSession(
    completed: boolean,
    endReason: SessionRecord["endReason"]
  ): void {
    if (this.activeSessionStartedAtMs === null) return;
    const endedAtMs = this.clock.now();
    const state = this.store.getState();
    const audioErrors = Math.max(
      0,
      this.telemetry.getCounters().audioErrors - this.activeSessionErrorBaseline
    );

    const record = this.sessionHistory.add({
      mode: state.mode,
      startedAtMs: this.activeSessionStartedAtMs,
      endedAtMs,
      engine: this.engine.kind,
      maxDriftMs: state.timer.maxDriftMs,
      audioErrors,
      completed,
      endReason,
    });
    this.activeSessionStartedAtMs = null;

    if (!this.skipBrowserPlatform) {
      saveSessionHistory(this.sessionHistory.list());
    }
    this.telemetry.record("lifecycle", "session.recorded", {
      mode: record.mode,
      durationSec: record.durationSec,
      completed: record.completed,
      endReason: record.endReason,
    });
  }

  private registerDebugBridge(): void {
    attachDebugBridge({
      getSnapshot: () => this.getDebugSnapshot(),
      exportJson: () => JSON.stringify(this.getDebugSnapshot(), null, 2),
      getEvents: (limit?: number) => this.telemetry.getEvents(limit),
      clearEvents: () => this.telemetry.clearEvents(),
      setEngine: (pref: EnginePreference) => this.setEnginePreference(pref),
      setChannels: (ch: ChannelMode) => this.setChannels(ch),
      setSpectralProfile: (profile: SpectralProfile) => this.setSpectralProfile(profile),
      setMode: (mode: PlaybackMode) => this.setMode(mode),
      triggerTimer: (durationSec: number, fadeOutSec?: number) => {
        const fade = fadeOutSec ?? Math.min(DEFAULT_FADE_OUT_SEC, Math.max(1, Math.floor(durationSec / 2)));
        this.setSleepTimer(durationSec * 1000, fade * 1000);
      },
      startAutoSleep: (totalSec: number, startColor?: NoiseColor) =>
        this.startCustomAutoSleep(totalSec * 1000, startColor),
      startFocusTest: (focusSec: number, breakSec: number) =>
        this.startCustomFocusTest(focusSec * 1000, breakSec * 1000),
      toggleOled: (force?: boolean) => this.toggleOled(force),
      togglePanel: (force?: boolean) => this.toggleDebug(force),
    });
  }

  private persist(): void {
    if (this.skipBrowserPlatform) return;
    const s = this.store.getState();
    savePreferences({
      mode: s.mode,
      color: s.color,
      spectralProfile: s.spectralProfile,
      volume: s.volume,
      channels: s.channels,
      enginePreference: s.enginePreference,
      sleepPresetMinutes: s.sleepProgram.presetMinutes,
      sleepStartColor: s.sleepProgram.startColor,
      focusPresetId: s.focusSession.presetId,
      focusSound: s.focusSession.sound,
      oledMode: s.oledMode,
      focusBreakAlert: s.focusBreakAlert,
      debugEnabled: s.debugEnabled,
    });
  }

  private async ensureSingleAssetLoaded(
    color: NoiseColor,
    channels: ChannelMode,
    spectralProfile: SpectralProfile,
    fadeDurationSec = DEFAULT_FADE_OUT_SEC
  ): Promise<GeneratedNoiseAsset | null> {
    const key = `${color}:${spectralProfile}:${channels}:${fadeDurationSec}:${this.engine.kind}`;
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
      spectralProfile,
      channels,
      fadeDurationSec,
    });

    if (seq !== this.loadSequence) {
      return null;
    }

    await this.engine.loadAsset(asset);
    this.loadedAssetKey = key;
    this.store.patch({
      generatedCacheKeys: this.workerClient.getCacheKeys(),
    });
    return asset;
  }

  private resolveFocusDspTarget(sound: FocusSoundOption): {
    readonly color: NoiseColor;
    readonly spectralProfile: SpectralProfile;
  } {
    if (sound === "speech-mask") {
      return { color: "pink", spectralProfile: "focus-speech" };
    }
    return { color: sound, spectralProfile: this.store.getState().spectralProfile };
  }

  async play(): Promise<void> {
    const state = this.store.getState();
    if (state.mode === "auto-sleep") {
      await this.playAutoSleep();
      return;
    }
    if (state.mode === "focus") {
      await this.playFocus();
      return;
    }

    this.telemetry.record("ui", "intent.play_manual", {
      color: state.color,
      profile: state.spectralProfile,
      engine: this.engine.kind,
    });

    try {
      await this.ensureSingleAssetLoaded(state.color, state.channels, state.spectralProfile);
      this.engine.setVolume(this.store.getState().volume);
      await this.engine.play();

      this.beginActiveSessionIfNeeded();
      this.telemetry.increment("playCount");
      this.mediaSession?.updateMetadata(state.color);
      this.mediaSession?.setPlaybackState("playing");

      if (this.timer.getSnapshot().phase === "paused") {
        const resumed = this.timer.resume();
        this.telemetry.record("timer", "timer.resume", { remainingMs: resumed.remainingMs });
        if (resumed.phase === "fading") {
          void this.engine.startFadeOut(resumed.remainingMs);
        }
        this.startUiTick();
      } else if (
        this.timer.getSnapshot().phase === "running" ||
        this.timer.getSnapshot().phase === "fading"
      ) {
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

  private async playFocus(customFocusMs?: number, customBreakMs?: number): Promise<void> {
    const state = this.store.getState();
    const fs = this.focus.getSnapshot();
    const target = this.resolveFocusDspTarget(fs.sound);

    this.telemetry.record("focus", fs.paused ? "focus.resume" : "focus.start", {
      presetId: fs.presetId,
      sound: fs.sound,
      dspColor: target.color,
      dspProfile: target.spectralProfile,
      engine: this.engine.kind,
    });

    try {
      const fadeSec = Math.round(FOCUS_FADE_OUT_MS / 1000);
      await this.ensureSingleAssetLoaded(
        target.color,
        state.channels,
        target.spectralProfile,
        fadeSec
      );
      this.engine.setVolume(this.store.getState().volume);
      await this.engine.play();

      let nextSnap;
      if (customFocusMs !== undefined) {
        nextSnap = this.focus.start(customFocusMs, customBreakMs ?? 4_000);
      } else if (fs.paused && fs.phase !== "break") {
        nextSnap = this.focus.resume();
      } else if (fs.phase === "idle" || fs.phase === "break" || fs.phase === "awaiting-resume") {
        nextSnap = this.focus.start();
      } else {
        nextSnap = this.focus.getSnapshot();
      }

      this.beginActiveSessionIfNeeded();
      this.telemetry.increment("playCount");
      this.mediaSession?.updateMetadata(target.color);
      this.mediaSession?.setPlaybackState("playing");
      this.startUiTick();

      this.store.patch({
        status: nextSnap.phase === "fading" ? "fading" : "playing",
        focusSession: nextSnap,
        errorMessage: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.telemetry.record("error", "focus.play_failed", { message: msg });
      this.store.patch({ status: "error", errorMessage: msg });
    }
  }

  async startCustomFocusTest(focusMs: number, breakMs: number): Promise<void> {
    this.stop();
    this.store.patch({ mode: "focus" });
    await this.playFocus(focusMs, breakMs);
  }

  async setFocusPreset(presetId: FocusPresetId): Promise<void> {
    const prev = this.store.getState();
    const wasPlaying =
      prev.mode === "focus" && (prev.status === "playing" || prev.status === "fading");

    if (wasPlaying) {
      this.engine.stop();
      this.stopUiTick();
    }
    const snap = this.focus.configure(presetId);
    this.telemetry.record("focus", "focus.preset_change", { presetId });
    this.store.patch({
      status: "idle",
      focusSession: snap,
    });
    this.persist();

    if (wasPlaying) {
      await this.playFocus();
    }
  }

  async setFocusSound(sound: FocusSoundOption): Promise<void> {
    const prev = this.store.getState();
    if (prev.focusSession.sound === sound) return;

    const wasPlaying =
      prev.mode === "focus" && (prev.status === "playing" || prev.status === "fading");
    const snap = this.focus.setSound(sound);
    this.loadedAssetKey = null;
    this.telemetry.record("focus", "focus.sound_change", { sound });
    this.store.patch({ focusSession: snap });
    this.persist();

    if (wasPlaying) {
      await this.playFocus();
    }
  }

  async extendFocus(extraMs = FOCUS_EXTEND_MS): Promise<void> {
    const prevPhase = this.focus.getSnapshot().phase;
    const snap = this.focus.extend(extraMs);
    this.telemetry.record("focus", "focus.extend", {
      extraMs,
      prevPhase,
      remainingMs: snap.remainingMs,
    });

    if (prevPhase === "fading" || prevPhase === "break" || prevPhase === "awaiting-resume") {
      this.loadedAssetKey = null;
      await this.playFocus();
      return;
    }

    this.store.patch({ focusSession: snap });
  }

  async skipFocusBreak(): Promise<void> {
    this.focus.skipBreak();
    this.telemetry.record("focus", "focus.skip_break");
    this.loadedAssetKey = null;
    await this.playFocus();
  }

  async toggleFocusBreakAlert(force?: boolean): Promise<void> {
    const next = force !== undefined ? force : !this.store.getState().focusBreakAlert;
    if (next && !this.skipBrowserPlatform) {
      await requestBreakAlertPermission(this.telemetry);
    }
    this.telemetry.record("focus", "focus.break_alert_toggle", { enabled: next });
    this.store.patch({ focusBreakAlert: next });
    this.persist();
  }

  private async playAutoSleep(customTotalMs?: number): Promise<void> {
    const state = this.store.getState();
    const sp = state.sleepProgram;
    const totalMs = customTotalMs ?? sp.presetMinutes * 60_000;
    const startColor = sp.startColor;
    const isResuming =
      customTotalMs === undefined && sp.paused && this.sleepSchedule !== null && this.sleepPausedElapsedMs > 0;

    const schedule = isResuming
      ? this.sleepSchedule!
      : buildSleepProgramSchedule(totalMs, startColor);
    const elapsedMs = isResuming ? this.sleepPausedElapsedMs : 0;

    this.telemetry.record("sleep", isResuming ? "program.resume" : "program.start", {
      totalMs: schedule.totalMs,
      startColor: schedule.startColor,
      elapsedMs,
      engine: this.engine.kind,
      spectralProfile: state.spectralProfile,
    });

    const seq = ++this.loadSequence;
    this.store.patch({ status: "generating", errorMessage: null });

    try {
      const useHtmlStaged = this.engine.kind === "html-audio";
      const [primaryAsset, secondaryAsset] = await Promise.all([
        this.workerClient.getOrGenerate({
          color: schedule.startColor,
          spectralProfile: state.spectralProfile,
          channels: state.channels,
          fadeDurationSec: DEFAULT_FADE_OUT_SEC,
        }),
        this.workerClient.getOrGenerate({
          color: schedule.targetColor,
          spectralProfile: state.spectralProfile,
          channels: state.channels,
          loopGainDb: useHtmlStaged ? schedule.settleGainDb : undefined,
          fadeDurationSec: useHtmlStaged
            ? Math.max(2, Math.round(schedule.fadeOutMs / 1000))
            : DEFAULT_FADE_OUT_SEC,
          fadeSampleRate: useHtmlStaged ? 16_000 : undefined,
          fadeMono: useHtmlStaged,
          fadeGainDb: useHtmlStaged ? schedule.settleGainDb : undefined,
        }),
      ]);

      if (seq !== this.loadSequence) return;

      let crossfadeBridgeWav: ArrayBuffer | null = null;
      const crossfadeMs = schedule.crossfadeEndMs - schedule.maskingEndMs;
      if (useHtmlStaged && crossfadeMs > 0) {
        crossfadeBridgeWav = await this.workerClient.generateCrossfadeBridge({
          primaryPcm: primaryAsset.loopPcm,
          secondaryPcm: secondaryAsset.loopPcm,
          sourceSampleRate: primaryAsset.sampleRate,
          channels: state.channels,
          durationSec: crossfadeMs / 1000,
          targetSampleRate: 16_000,
        });
        if (seq !== this.loadSequence) return;
      }

      this.sleepSchedule = schedule;
      this.sleepStartedAtMs = this.clock.now() - elapsedMs;
      this.sleepPausedElapsedMs = elapsedMs;
      this.loadedAssetKey = null;

      this.engine.setVolume(this.store.getState().volume);
      await this.engine.startSleepProgram(
        primaryAsset,
        secondaryAsset,
        schedule,
        elapsedMs,
        crossfadeBridgeWav
      );

      this.beginActiveSessionIfNeeded();
      this.telemetry.increment("playCount");
      this.mediaSession?.updateMetadata(schedule.startColor);
      this.mediaSession?.setPlaybackState("playing");

      const ev = evaluateSleepProgram(schedule, elapsedMs);
      this.lastSleepPhase = ev.phase;
      this.startUiTick();

      this.store.patch({
        color: ev.phase === "settle" || ev.phase === "fadeout" ? "brown" : schedule.startColor,
        status: ev.phase === "fadeout" ? "fading" : "playing",
        errorMessage: null,
        generatedCacheKeys: this.workerClient.getCacheKeys(),
        sleepProgram: {
          ...sp,
          active: true,
          paused: false,
          ...ev,
          totalMs: schedule.totalMs,
          schedule,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.telemetry.record("error", "auto_sleep.failed", { message: msg });
      this.store.patch({ status: "error", errorMessage: msg });
    }
  }

  async startCustomAutoSleep(totalMs: number, startColor?: NoiseColor): Promise<void> {
    const cur = this.store.getState().sleepProgram;
    this.sleepSchedule = null;
    this.sleepPausedElapsedMs = 0;
    this.store.patch({
      mode: "auto-sleep",
      sleepProgram: {
        ...cur,
        startColor: startColor ?? cur.startColor,
        paused: false,
      },
    });
    await this.playAutoSleep(totalMs);
  }

  pause(): void {
    const state = this.store.getState();
    if (state.status !== "playing" && state.status !== "fading") {
      return;
    }
    this.telemetry.record("ui", "intent.pause", { mode: state.mode });
    this.engine.pause();
    this.mediaSession?.setPlaybackState("paused");
    this.stopUiTick();

    if (state.mode === "focus") {
      const snap = this.focus.pause();
      this.telemetry.record("focus", "focus.pause", { remainingMs: snap.remainingMs });
      this.store.patch({
        status: "paused",
        focusSession: snap,
      });
      return;
    }

    if (state.mode === "auto-sleep" && this.sleepSchedule && this.sleepStartedAtMs !== null) {
      this.sleepPausedElapsedMs = Math.max(0, this.clock.now() - this.sleepStartedAtMs);
      this.sleepStartedAtMs = null;
      const ev = evaluateSleepProgram(this.sleepSchedule, this.sleepPausedElapsedMs);
      this.telemetry.record("sleep", "program.pause", {
        elapsedMs: this.sleepPausedElapsedMs,
        remainingMs: ev.remainingMs,
      });
      this.store.patch({
        status: "paused",
        sleepProgram: {
          ...state.sleepProgram,
          active: false,
          paused: true,
          ...ev,
          totalMs: this.sleepSchedule.totalMs,
          schedule: this.sleepSchedule,
        },
      });
      return;
    }

    const snap = this.timer.pause();
    if (snap.phase === "paused") {
      this.telemetry.record("timer", "timer.pause", { remainingMs: snap.remainingMs });
    }
    this.store.patch({
      status: "paused",
      timer: snap,
    });
  }

  stop(reason: SessionRecord["endReason"] = "stopped"): void {
    this.telemetry.record("ui", "intent.stop", { reason });
    this.finishActiveSession(false, reason);
    this.engine.stop();
    this.mediaSession?.setPlaybackState("paused");
    const snap = this.timer.clear();
    const focusSnap = this.focus.reset();
    this.stopUiTick();

    this.sleepSchedule = null;
    this.sleepStartedAtMs = null;
    this.sleepPausedElapsedMs = 0;
    this.lastSleepPhase = "idle";

    const cur = this.store.getState().sleepProgram;
    this.store.patch({
      status: "idle",
      timer: snap,
      focusSession: focusSnap,
      sleepProgram: createIdleSleepProgramSnapshot(cur.presetMinutes, cur.startColor),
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

  async setMode(mode: PlaybackMode): Promise<void> {
    const prev = this.store.getState();
    if (prev.mode === mode) return;

    const wasPlaying = prev.status === "playing" || prev.status === "fading";
    this.telemetry.record("ui", "intent.mode_change", { from: prev.mode, to: mode, wasPlaying });

    this.stop("mode-switch");
    this.loadedAssetKey = null;
    this.store.patch({ mode });
    this.persist();

    if (wasPlaying) {
      await this.play();
    }
  }

  async setSleepPresetMinutes(minutes: number): Promise<void> {
    const prev = this.store.getState();
    const wasPlaying =
      prev.mode === "auto-sleep" && (prev.status === "playing" || prev.status === "fading");

    this.sleepSchedule = null;
    this.sleepStartedAtMs = null;
    this.sleepPausedElapsedMs = 0;
    this.lastSleepPhase = "idle";

    this.store.patch({
      sleepProgram: createIdleSleepProgramSnapshot(minutes, prev.sleepProgram.startColor),
    });
    this.persist();

    if (wasPlaying) {
      await this.playAutoSleep();
    }
  }

  async setSleepStartColor(startColor: NoiseColor): Promise<void> {
    const prev = this.store.getState();
    if (prev.sleepProgram.startColor === startColor) return;

    const wasPlaying =
      prev.mode === "auto-sleep" && (prev.status === "playing" || prev.status === "fading");

    this.sleepSchedule = null;
    this.sleepStartedAtMs = null;
    this.sleepPausedElapsedMs = 0;
    this.lastSleepPhase = "idle";

    this.store.patch({
      color: startColor,
      sleepProgram: createIdleSleepProgramSnapshot(prev.sleepProgram.presetMinutes, startColor),
    });
    this.persist();

    if (wasPlaying) {
      await this.playAutoSleep();
    }
  }

  async selectColor(color: NoiseColor): Promise<void> {
    const prev = this.store.getState();
    if (prev.color === color && prev.mode === "manual") return;

    this.telemetry.increment("colorSwitches");
    this.telemetry.record("ui", "intent.select_color", { from: prev.color, to: color });

    const wasPlaying = prev.status === "playing" || prev.status === "fading";
    this.store.patch({ color, errorMessage: null });
    this.persist();

    if (wasPlaying && prev.mode === "manual") {
      try {
        await this.ensureSingleAssetLoaded(color, prev.channels, prev.spectralProfile);
        this.mediaSession?.updateMetadata(color);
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
    if (st.mode === "manual" && st.status === "fading") {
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
      this.engine = this.engineFactory(resolved, this.buildEngineCallbacks(), this.telemetry);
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

  async setSpectralProfile(spectralProfile: SpectralProfile): Promise<void> {
    const prev = this.store.getState();
    if (prev.spectralProfile === spectralProfile) return;

    const wasPlaying = prev.status === "playing" || prev.status === "fading";
    this.telemetry.record("dsp", "profile.change", { from: prev.spectralProfile, to: spectralProfile });
    this.loadedAssetKey = null;
    this.store.patch({ spectralProfile });
    this.persist();

    if (wasPlaying) {
      await this.play();
    }
  }

  toggleOled(force?: boolean): void {
    const next = force !== undefined ? force : !this.store.getState().oledMode;
    this.telemetry.record("ui", "oled.toggle", { enabled: next });
    this.store.patch({ oledMode: next });
    this.persist();
  }

  applyAppUpdate(): void {
    this.swHandle?.applyUpdate();
  }

  toggleDebug(force?: boolean): void {
    const next = force !== undefined ? force : !this.store.getState().debugEnabled;
    this.telemetry.record("ui", "debug.toggle", { enabled: next });
    this.store.patch({ debugEnabled: next });
    this.persist();
  }

  /** Exposed for deterministic integration testing and manual tick checks. */
  evaluateActiveTimers(source: "heartbeat" | "interval" | "visibility"): void {
    const mode = this.store.getState().mode;
    if (mode === "auto-sleep") {
      this.evaluateAutoSleep(source);
      return;
    }
    if (mode === "focus") {
      this.evaluateFocus(source);
      return;
    }
    this.evaluateManualTimer(source);
  }

  private evaluateFocus(source: "heartbeat" | "interval" | "visibility"): void {
    const res = this.focus.evaluate();
    const snap = res.snapshot;

    if (res.enteredFading) {
      this.telemetry.increment("fadeTriggers");
      this.telemetry.record("focus", "focus.enter_fading", {
        source,
        remainingMs: snap.remainingMs,
      });
      void this.engine.startFadeOut(snap.remainingMs);
      this.store.patch({
        status: "fading",
        focusSession: snap,
      });
      return;
    }

    if (res.enteredBreak) {
      this.finishActiveSession(true, "completed");
      this.telemetry.increment("focusBlocksCompleted");
      this.telemetry.record("focus", "focus.enter_break", {
        source,
        completedBlocks: snap.completedBlocks,
        breakMs: snap.breakDurationMs,
      });
      this.engine.stop();
      this.mediaSession?.setPlaybackState("paused");
      if (snap.phase === "awaiting-resume") {
        this.stopUiTick();
      }
      this.store.patch({
        status: "idle",
        focusSession: snap,
      });
      return;
    }

    if (res.breakFinished) {
      this.telemetry.record("focus", "focus.break_finished", { source });
      this.stopUiTick();
      if (this.store.getState().focusBreakAlert && !this.skipBrowserPlatform) {
        triggerBreakFinishedAlert(this.telemetry);
      }
      this.store.patch({
        status: "idle",
        focusSession: snap,
      });
      return;
    }

    const cur = this.store.getState().focusSession;
    const prevSec = Math.ceil(cur.remainingMs / 1000);
    const nextSec = Math.ceil(snap.remainingMs / 1000);
    if (prevSec !== nextSec || cur.phase !== snap.phase || this.store.getState().debugEnabled) {
      this.store.patch({ focusSession: snap });
    }
  }

  private evaluateAutoSleep(source: "heartbeat" | "interval" | "visibility"): void {
    if (!this.sleepSchedule || this.sleepStartedAtMs === null) {
      return;
    }

    const elapsedMs = Math.max(0, this.clock.now() - this.sleepStartedAtMs);
    const ev = evaluateSleepProgram(this.sleepSchedule, elapsedMs);
    this.engine.syncSleepProgram(this.sleepSchedule, elapsedMs);

    if (ev.phase !== this.lastSleepPhase) {
      const prevPhase = this.lastSleepPhase;
      this.lastSleepPhase = ev.phase;
      this.telemetry.increment("sleepPhaseTransitions");
      if (ev.phase === "fadeout") {
        this.telemetry.increment("fadeTriggers");
      }
      this.telemetry.record("sleep", "program.phase_transition", {
        source,
        from: prevPhase,
        to: ev.phase,
        elapsedMs,
        remainingMs: ev.remainingMs,
      });
      if (ev.phase === "settle") {
        this.mediaSession?.updateMetadata("brown");
      }
    }

    const cur = this.store.getState().sleepProgram;
    if (ev.phase === "completed") {
      this.finishActiveSession(true, "completed");
      this.engine.stop();
      this.stopUiTick();
      this.mediaSession?.setPlaybackState("paused");
      this.sleepStartedAtMs = null;
      this.sleepPausedElapsedMs = 0;
      const doneSchedule = this.sleepSchedule;
      this.sleepSchedule = null;

      this.store.patch({
        status: "idle",
        sleepProgram: {
          ...cur,
          active: false,
          paused: false,
          ...ev,
          totalMs: doneSchedule.totalMs,
          schedule: doneSchedule,
        },
      });
      return;
    }

    const prevSec = Math.ceil(cur.remainingMs / 1000);
    const nextSec = Math.ceil(ev.remainingMs / 1000);
    if (prevSec !== nextSec || cur.phase !== ev.phase || this.store.getState().debugEnabled) {
      this.store.patch({
        color: ev.phase === "settle" || ev.phase === "fadeout" ? "brown" : this.sleepSchedule.startColor,
        status: ev.phase === "fadeout" ? "fading" : "playing",
        sleepProgram: {
          ...cur,
          active: true,
          paused: false,
          ...ev,
          totalMs: this.sleepSchedule.totalMs,
          schedule: this.sleepSchedule,
        },
      });
    }
  }

  private evaluateManualTimer(source: "heartbeat" | "interval" | "visibility"): void {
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
      this.finishActiveSession(true, "completed");
      this.telemetry.record("timer", "timer.completed", { source });
      this.engine.stop();
      this.stopUiTick();
      this.mediaSession?.setPlaybackState("paused");
      this.store.patch({
        status: "idle",
        timer: result.snapshot,
      });
      return;
    }

    const prevSec = Math.ceil(this.store.getState().timer.remainingMs / 1000);
    const nextSec = Math.ceil(result.snapshot.remainingMs / 1000);
    if (prevSec !== nextSec || this.store.getState().debugEnabled) {
      this.store.patch({ timer: result.snapshot });
    }
  }

  private startUiTick(): void {
    if (this.skipBrowserPlatform) return;
    this.stopUiTick();
    this.uiTickInterval = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        this.evaluateActiveTimers("interval");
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
    if (this.skipBrowserPlatform) {
      return {
        isSecureContext: false,
        visibilityState: "visible",
        online: true,
        isStandalonePwa: false,
        isIOS: this.deviceProfile.isIOS,
        isAndroid: this.deviceProfile.isAndroid,
        audioSessionSupported: false,
        audioSessionType: null,
        mediaSessionSupported: false,
        serviceWorkerStatus: "unsupported",
        hardwareConcurrency: 0,
        deviceMemoryGb: null,
      };
    }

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
      mediaSessionSupported: this.mediaSession?.supported ?? false,
      serviceWorkerStatus: this.serviceWorkerStatus,
      hardwareConcurrency: navigator.hardwareConcurrency || 0,
      deviceMemoryGb: typeof nav.deviceMemory === "number" ? nav.deviceMemory : null,
    };
  }

  getDebugSnapshot(): DebugSnapshot {
    return this.telemetry.buildSnapshot({
      appVersion: APP_VERSION,
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "node-test",
      state: this.store.getState(),
      workerSupported: this.workerClient.isWorkerActive(),
      audio: this.engine.getDiagnostics(),
      sessionHistory: this.sessionHistory.list(),
      platform: this.getPlatformDiagnostics(),
      performance: this.perfMonitor?.getDiagnostics() ?? {
        jsHeapUsedMb: null,
        jsHeapTotalMb: null,
        jsHeapLimitMb: null,
        longTaskCount: 0,
        maxLongTaskMs: 0,
        fpsEstimate: null,
      },
    });
  }

  getState(): AppState {
    return this.store.getState();
  }

  dispose(): void {
    this.stopUiTick();
    this.visibility?.dispose();
    this.perfMonitor?.dispose();
    this.engine.dispose();
    this.workerClient.dispose();
  }
}
