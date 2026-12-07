import {
  createAudioEngine,
  detectDeviceProfile,
  resolveEngineKind,
  type DeviceProfile,
} from "./audio/AudioEngineFactory.ts";
import type { AudioEnginePort, EngineCallbacks } from "./audio/AudioEnginePort.ts";
import { FocusRunner } from "./controller/FocusRunner.ts";
import { ManualRunner } from "./controller/ManualRunner.ts";
import type { ModeContext, NoiseGeneratorClientPort, SoundShape, TickSource } from "./controller/ports.ts";
import { SleepProgramRunner } from "./controller/SleepProgramRunner.ts";
import {
  COLOR_TILT_DB_PER_OCT,
  DEFAULT_FADE_OUT_SEC,
  NEUTRAL_TONE,
  sanitizeLayer,
  sanitizeTone,
  shapeKey,
} from "./core/dsp/presets.ts";
import { FOCUS_EXTEND_MS } from "./core/focus/focusSession.ts";
import {
  createIdleSleepProgramSnapshot,
  DEFAULT_SLEEP_PROGRAM_MIN,
} from "./core/sleep/sleepProgram.ts";
import { LAUNCH_PARAM_KEYS, parseLaunchParams, type LaunchIntent } from "./core/state/launchParams.ts";
import { AppStore, createInitialState } from "./core/state/store.ts";
import { TelemetryCollector } from "./core/telemetry/collector.ts";
import { SessionHistory } from "./core/telemetry/sessionHistory.ts";
import {
  addSessionToTotals,
  buildTotalsFromRecords,
  createEmptySessionTotals,
} from "./core/telemetry/sessionStats.ts";
import { SYSTEM_CLOCK, type Clock } from "./core/timer/sleepTimer.ts";
import type {
  ActiveEngineKind,
  AppState,
  ChannelMode,
  DebugSnapshot,
  EnginePreference,
  FocusPresetId,
  FocusSoundOption,
  GeneratedNoiseAsset,
  Locale,
  NoiseColor,
  SessionTotals,
  SoundSource,
  PlatformDiagnostics,
  PlaybackMode,
  SessionRecord,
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
  loadSessionTotals,
  savePreferences,
  saveSessionHistory,
  saveSessionTotals,
  type PersistedPreferences,
} from "./platform/storage.ts";
import { VisibilityAdapter } from "./platform/visibility.ts";
import { mediaTitle } from "./ui/i18n.ts";
import { APP_VERSION } from "./version.ts";
import { NoiseWorkerClient } from "./workers/noiseWorkerClient.ts";

export { APP_VERSION };
export type { NoiseGeneratorClientPort };

export interface BrumaControllerDeps {
  readonly clock?: Clock;
  readonly deviceProfile?: DeviceProfile;
  readonly initialPrefs?: PersistedPreferences;
  /** Query string to read a launch intent from (default: `window.location.search`). */
  readonly launchSearch?: string;
  readonly engineFactory?: (
    kind: ActiveEngineKind,
    callbacks: EngineCallbacks,
    telemetry: TelemetryCollector
  ) => AudioEnginePort;
  readonly workerClient?: NoiseGeneratorClientPort;
  readonly skipBrowserPlatform?: boolean;
}

function detectLocale(): Locale {
  if (typeof navigator === "undefined") return "pt";
  return (navigator.language || "pt").toLowerCase().startsWith("pt") ? "pt" : "en";
}

/** Reads `?mode=…` (PWA shortcuts / deep links) and strips those keys from the address bar. */
function consumeLaunchIntent(): LaunchIntent | null {
  try {
    if (typeof window === "undefined") return null;
    const intent = parseLaunchParams(window.location.search);
    if (intent) {
      const url = new URL(window.location.href);
      for (const k of LAUNCH_PARAM_KEYS) url.searchParams.delete(k);
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    }
    return intent;
  } catch {
    return null;
  }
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

  // Mode runners (src/controller/): all mode-specific state and transitions.
  private readonly manualRunner: ManualRunner;
  private readonly focusRunner: FocusRunner;
  private readonly sleepRunner: SleepProgramRunner;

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
    const launch =
      deps.launchSearch !== undefined
        ? parseLaunchParams(deps.launchSearch)
        : this.skipBrowserPlatform
          ? null
          : consumeLaunchIntent();
    const focusPresetId: FocusPresetId = launch?.focusPreset ?? prefs.focusPresetId ?? "25-5";
    const focusSound: FocusSoundOption = prefs.focusSound ?? "speech-mask";

    const storedHistory = this.skipBrowserPlatform ? [] : loadSessionHistory();
    this.sessionHistory = new SessionHistory(storedHistory);
    // First run after upgrade: seed lifetime totals from the existing ring buffer.
    const sessionTotals = this.skipBrowserPlatform
      ? createEmptySessionTotals()
      : (loadSessionTotals() ?? buildTotalsFromRecords(storedHistory));

    this.store = new AppStore(
      createInitialState({
        mode: launch?.mode ?? prefs.mode ?? "auto-sleep",
        color: launch?.sound ?? prefs.color ?? "pink",
        // A shortcut asking for a specific sound gets it plain (no leftover tilt / layer).
        tone: launch?.sound ? undefined : prefs.tone,
        layer: launch?.sound ? null : prefs.layer,
        spectralProfile: prefs.spectralProfile ?? "sleep",
        volume: prefs.volume ?? 0.45,
        channels: prefs.channels ?? 2,
        enginePreference,
        activeEngine,
        sleepPresetMinutes:
          launch?.sleepMinutes ?? prefs.sleepPresetMinutes ?? DEFAULT_SLEEP_PROGRAM_MIN,
        sleepStartColor: prefs.sleepStartColor ?? "pink",
        focusPresetId,
        focusSound,
        oledMode: prefs.oledMode ?? false,
        focusBreakAlert: prefs.focusBreakAlert ?? false,
        debugEnabled: debugFromUrl || (prefs.debugEnabled ?? false),
        locale: prefs.locale ?? (this.skipBrowserPlatform ? "pt" : detectLocale()),
        sessionTotals,
      })
    );

    this.workerClient = deps.workerClient ?? new NoiseWorkerClient(this.telemetry);
    this.perfMonitor = this.skipBrowserPlatform ? null : new PerformanceMonitor();
    this.audioSessionInfo = this.skipBrowserPlatform
      ? { supported: false, type: null }
      : configureAudioSession(this.telemetry);

    this.engine = this.engineFactory(activeEngine, this.buildEngineCallbacks(), this.telemetry);
    this.engine.setVolume(this.store.getState().volume);

    const modeContext = this.buildModeContext();
    this.manualRunner = new ManualRunner(modeContext);
    this.focusRunner = new FocusRunner(modeContext, focusPresetId, focusSound);
    this.sleepRunner = new SleepProgramRunner(modeContext);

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

    if (this.mediaSession) {
      this.mediaSession.titleFor = (source) => mediaTitle(this.store.getState().locale, source);
    }

    this.visibility = this.skipBrowserPlatform
      ? null
      : new VisibilityAdapter(() => {
          this.evaluateActiveTimers("visibility");
        }, this.telemetry);

    this.registerDebugBridge();
    if (launch) {
      this.telemetry.record("ui", "launch.intent", { ...launch });
      this.persist();
    }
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
          this.focusRunner.evaluate("heartbeat");
          return;
        }

        this.finishActiveSession(true, "completed");
        const timer = this.manualRunner.reset();
        this.stopUiTick();
        this.mediaSession?.setPlaybackState("paused");

        if (!this.sleepRunner.completeFromEngineEnd({ status: "idle", timer })) {
          this.store.patch({ status: "idle", timer });
        }
      },
      onError: (message: string) => {
        this.finishActiveSession(false, "error");
        this.stopUiTick();
        this.mediaSession?.setPlaybackState("paused");
        this.store.patch({ status: "error", errorMessage: message });
      },
    };
  }

  /**
   * Pauses the active mode runner. `external` = OS interruption (Bluetooth disconnect,
   * phone call, alarm): the engine already stopped itself, so only UI/timers are synced.
   */
  private pauseActiveMode(external: boolean): void {
    const mode = this.store.getState().mode;
    this.mediaSession?.setPlaybackState("paused");
    this.stopUiTick();

    if (mode === "focus") {
      this.focusRunner.pause(external);
      return;
    }
    if (mode === "auto-sleep" && this.sleepRunner.pause(external)) {
      return;
    }
    this.manualRunner.pause(external);
  }

  /**
   * Synchronizes OS-level external audio interruptions (Bluetooth disconnect, phone call, alarm)
   * back to AppStore + SleepTimer / AutoSleep / FocusSession so UI and timers never drift.
   */
  private handleExternalPause(): void {
    const state = this.store.getState();
    if (state.status !== "playing" && state.status !== "fading") return;
    this.telemetry.record("audio", "audio.external_pause_sync", { mode: state.mode });
    this.pauseActiveMode(true);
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

    const sessionTotals = addSessionToTotals(state.sessionTotals, record);
    this.store.patch({ sessionTotals });
    if (!this.skipBrowserPlatform) {
      saveSessionHistory(this.sessionHistory.list());
      saveSessionTotals(sessionTotals);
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
      tone: s.tone,
      layer: s.layer,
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
      locale: s.locale,
      debugEnabled: s.debugEnabled,
    });
  }

  private async ensureSingleAssetLoaded(
    color: SoundSource,
    channels: ChannelMode,
    spectralProfile: SpectralProfile,
    fadeDurationSec = DEFAULT_FADE_OUT_SEC,
    shape?: SoundShape
  ): Promise<GeneratedNoiseAsset | null> {
    const shapePart = shapeKey(shape?.tone, shape?.layer);
    const key = `${color}:${spectralProfile}:${channels}:${fadeDurationSec}:${this.engine.kind}${shapePart}`;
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
      ...(shapePart ? { tone: shape!.tone, layer: shape!.layer } : {}),
      ...(this.engine.relayFadeSec ? { relayFadeSec: this.engine.relayFadeSec } : {}),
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

  private buildModeContext(): ModeContext {
    // Getters keep the context live: engine/workerClient can be swapped after construction.
    const controller = this;
    return {
      get store() {
        return controller.store;
      },
      get telemetry() {
        return controller.telemetry;
      },
      get clock() {
        return controller.clock;
      },
      get workerClient() {
        return controller.workerClient;
      },
      get mediaSession() {
        return controller.mediaSession;
      },
      engine: () => this.engine,
      ensureSingleAssetLoaded: (color, channels, profile, fadeSec, shape) =>
        this.ensureSingleAssetLoaded(color, channels, profile, fadeSec, shape),
      invalidateLoadedAsset: () => {
        this.loadedAssetKey = null;
      },
      nextLoadSequence: () => ++this.loadSequence,
      isLatestLoad: (seq) => seq === this.loadSequence,
      beginActiveSession: () => this.beginActiveSessionIfNeeded(),
      finishActiveSession: (completed, reason) => this.finishActiveSession(completed, reason),
      startUiTick: () => this.startUiTick(),
      stopUiTick: () => this.stopUiTick(),
      persist: () => this.persist(),
      notifyBreakFinished: () => {
        if (this.store.getState().focusBreakAlert && !this.skipBrowserPlatform) {
          triggerBreakFinishedAlert(this.telemetry);
        }
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Public intents (UI, MediaSession, debug bridge). Mode logic lives in
  // src/controller/{Manual,Focus,SleepProgram}Runner.ts.
  // ---------------------------------------------------------------------------

  async play(): Promise<void> {
    // Synchronously, while the tap's user activation is still valid (iOS relay players).
    this.engine.prime?.();
    const mode = this.store.getState().mode;
    if (mode === "auto-sleep") return this.sleepRunner.play();
    if (mode === "focus") return this.focusRunner.play();
    return this.manualRunner.play();
  }

  pause(): void {
    const state = this.store.getState();
    if (state.status !== "playing" && state.status !== "fading") return;
    this.telemetry.record("ui", "intent.pause", { mode: state.mode });
    this.engine.pause();
    this.pauseActiveMode(false);
  }

  stop(reason: SessionRecord["endReason"] = "stopped"): void {
    this.telemetry.record("ui", "intent.stop", { reason });
    this.finishActiveSession(false, reason);
    this.engine.stop();
    this.mediaSession?.setPlaybackState("paused");
    const timer = this.manualRunner.reset();
    const focusSession = this.focusRunner.reset();
    this.stopUiTick();
    this.sleepRunner.reset();

    const cur = this.store.getState().sleepProgram;
    this.store.patch({
      status: "idle",
      timer,
      focusSession,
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

  // --- Focus ---------------------------------------------------------------

  async startCustomFocusTest(focusMs: number, breakMs: number): Promise<void> {
    this.stop();
    this.store.patch({ mode: "focus" });
    await this.focusRunner.play(focusMs, breakMs);
  }

  setFocusPreset(presetId: FocusPresetId): Promise<void> {
    return this.focusRunner.setPreset(presetId);
  }

  setFocusSound(sound: FocusSoundOption): Promise<void> {
    return this.focusRunner.setSound(sound);
  }

  extendFocus(extraMs = FOCUS_EXTEND_MS): Promise<void> {
    return this.focusRunner.extend(extraMs);
  }

  skipFocusBreak(): Promise<void> {
    return this.focusRunner.skipBreak();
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

  // --- Modo Sono -----------------------------------------------------------

  async startCustomAutoSleep(totalMs: number, startColor?: NoiseColor): Promise<void> {
    const cur = this.store.getState().sleepProgram;
    this.sleepRunner.reset();
    this.store.patch({
      mode: "auto-sleep",
      sleepProgram: {
        ...cur,
        startColor: startColor ?? cur.startColor,
        paused: false,
      },
    });
    await this.sleepRunner.play(totalMs);
  }

  async setSleepPresetMinutes(minutes: number): Promise<void> {
    const prev = this.store.getState();
    const wasPlaying =
      prev.mode === "auto-sleep" && (prev.status === "playing" || prev.status === "fading");

    this.sleepRunner.reset();
    this.store.patch({
      sleepProgram: createIdleSleepProgramSnapshot(minutes, prev.sleepProgram.startColor),
    });
    this.persist();

    if (wasPlaying) {
      await this.sleepRunner.play();
    }
  }

  async setSleepStartColor(startColor: NoiseColor): Promise<void> {
    const prev = this.store.getState();
    if (prev.sleepProgram.startColor === startColor) return;

    const wasPlaying =
      prev.mode === "auto-sleep" && (prev.status === "playing" || prev.status === "fading");

    this.sleepRunner.reset();
    this.store.patch({
      color: startColor,
      sleepProgram: createIdleSleepProgramSnapshot(prev.sleepProgram.presetMinutes, startColor),
    });
    this.persist();

    if (wasPlaying) {
      await this.sleepRunner.play();
    }
  }

  // --- Manual --------------------------------------------------------------

  /** Picks a sound. Basic colors reset any custom tilt (the slider snaps back to the color). */
  async selectColor(color: SoundSource): Promise<void> {
    const prev = this.store.getState();
    const tone =
      prev.tone.tiltDbPerOct !== null ? { ...prev.tone, tiltDbPerOct: null } : prev.tone;
    if (prev.color === color && tone === prev.tone && prev.mode === "manual") return;

    this.telemetry.increment("colorSwitches");
    this.telemetry.record("ui", "intent.select_color", { from: prev.color, to: color });
    // A second layer identical to the new primary is meaningless: drop it.
    const layer = prev.layer?.source === color ? null : prev.layer;
    await this.applyManualSound({ color, tone, layer, errorMessage: null });
  }

  /**
   * Continuous color: 0 (white) .. 6 (brown) dB/octave. Exact anchors (0/3/6) map back to the
   * preset colors so their tuned generators and caches are reused.
   */
  async setTilt(dbPerOct: number): Promise<void> {
    const prev = this.store.getState();
    const t = sanitizeTone({ ...prev.tone, tiltDbPerOct: dbPerOct })!;
    const tilt = t.tiltDbPerOct!;
    const anchor = (Object.keys(COLOR_TILT_DB_PER_OCT) as NoiseColor[]).find(
      (c) => COLOR_TILT_DB_PER_OCT[c] === tilt
    );
    const color: SoundSource =
      anchor ?? (tilt < 1.5 ? "white" : tilt < 4.5 ? "pink" : "brown");
    const tone = { ...prev.tone, tiltDbPerOct: anchor ? null : tilt };
    if (prev.color === color && prev.tone.tiltDbPerOct === tone.tiltDbPerOct) return;
    this.telemetry.record("dsp", "tone.tilt", { dbPerOct: tilt });
    const layer = prev.layer?.source === color && !tone.tiltDbPerOct ? null : prev.layer;
    await this.applyManualSound({ color, tone, layer });
  }

  async setShelf(band: "bass" | "treble", gainDb: number): Promise<void> {
    const prev = this.store.getState();
    const tone = sanitizeTone({ ...prev.tone, [band === "bass" ? "bassDb" : "trebleDb"]: gainDb })!;
    if (tone.bassDb === prev.tone.bassDb && tone.trebleDb === prev.tone.trebleDb) return;
    this.telemetry.record("dsp", "tone.shelf", { band, gainDb });
    await this.applyManualSound({ tone: { ...tone, tiltDbPerOct: prev.tone.tiltDbPerOct } });
  }

  /** Second layer (null = off). `share` = power share of the layer, 0.05..0.95. */
  async setLayer(source: SoundSource | null, share?: number): Promise<void> {
    const prev = this.store.getState();
    const layer =
      source === null
        ? null
        : sanitizeLayer({ source, share: share ?? prev.layer?.share ?? 0.3 });
    if (shapeKey(prev.tone, layer) === shapeKey(prev.tone, prev.layer)) return;
    this.telemetry.record("dsp", "layer.change", { source, share: layer?.share ?? 0 });
    await this.applyManualSound({ layer });
  }

  /** Restores the plain preset sound (no tilt, flat shelves, single layer). */
  async resetTone(): Promise<void> {
    const prev = this.store.getState();
    if (shapeKey(prev.tone, prev.layer) === "") return;
    await this.applyManualSound({ tone: NEUTRAL_TONE, layer: null });
  }

  private async applyManualSound(patch: Partial<AppState>): Promise<void> {
    const prev = this.store.getState();
    const wasPlaying = prev.status === "playing" || prev.status === "fading";
    this.store.patch(patch);
    this.persist();

    if (wasPlaying && prev.mode === "manual") {
      await this.manualRunner.reloadWhilePlaying();
    } else {
      this.loadedAssetKey = null;
    }
  }

  setSleepTimer(durationMs: number, fadeOutMs = DEFAULT_FADE_OUT_SEC * 1000): void {
    this.manualRunner.setTimer(durationMs, fadeOutMs);
  }

  clearSleepTimer(): void {
    this.manualRunner.clearTimer();
  }

  // --- Shared settings -----------------------------------------------------

  setVolume(volume: number): void {
    const clamped = Math.max(0, Math.min(1, Number(volume.toFixed(3))));
    this.engine.setVolume(clamped);
    this.store.patch({ volume: clamped });
    this.persist();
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

  setLocale(locale: Locale): void {
    if (this.store.getState().locale === locale) return;
    this.telemetry.record("ui", "locale.change", { locale });
    this.store.patch({ locale });
    this.persist();
  }

  /** Wipes the local session ring buffer and lifetime totals (privacy control). */
  clearSessionHistory(): void {
    this.sessionHistory.clear();
    const sessionTotals: SessionTotals = createEmptySessionTotals();
    this.store.patch({ sessionTotals });
    this.telemetry.record("lifecycle", "session.history_cleared");
    if (!this.skipBrowserPlatform) {
      saveSessionHistory([]);
      saveSessionTotals(sessionTotals);
    }
  }

  toggleDebug(force?: boolean): void {
    const next = force !== undefined ? force : !this.store.getState().debugEnabled;
    this.telemetry.record("ui", "debug.toggle", { enabled: next });
    this.store.patch({ debugEnabled: next });
    this.persist();
  }

  /** Exposed for deterministic integration testing and manual tick checks. */
  evaluateActiveTimers(source: TickSource): void {
    const mode = this.store.getState().mode;
    if (mode === "auto-sleep") {
      this.sleepRunner.evaluate(source);
    } else if (mode === "focus") {
      this.focusRunner.evaluate(source);
    } else {
      this.manualRunner.evaluate(source);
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
