import type {
  AppState,
  DebugSnapshot,
  DspBufferStats,
  EngineDiagnostics,
  PerformanceDiagnostics,
  PlatformDiagnostics,
  SessionRecord,
  TelemetryCategory,
  TelemetryCounters,
  TelemetryEvent,
} from "../types.ts";

export type TelemetryListener = (event: TelemetryEvent) => void;

/**
 * Fixed-capacity ring-buffer telemetry collector (pure TypeScript).
 * Designed to give both human developers and AI agents rich, zero-bloat diagnostics.
 */
export class TelemetryCollector {
  private readonly capacity: number;
  private readonly events: TelemetryEvent[] = [];
  private readonly startedAtMs: number;
  private nextEventId = 1;
  private lastGeneration: DspBufferStats | null = null;
  private readonly listeners = new Set<TelemetryListener>();
  private counters: {
    playCount: number;
    colorSwitches: number;
    fadeTriggers: number;
    sleepPhaseTransitions: number;
    focusBlocksCompleted: number;
    visibilityHiddenCount: number;
    audioErrors: number;
    workerGenerations: number;
    cacheHits: number;
  } = {
    playCount: 0,
    colorSwitches: 0,
    fadeTriggers: 0,
    sleepPhaseTransitions: 0,
    focusBlocksCompleted: 0,
    visibilityHiddenCount: 0,
    audioErrors: 0,
    workerGenerations: 0,
    cacheHits: 0,
  };

  constructor(capacity = 250, nowMs: number = Date.now()) {
    this.capacity = Math.max(10, capacity);
    this.startedAtMs = nowMs;
  }

  record(category: TelemetryCategory, name: string, data?: Record<string, unknown>): TelemetryEvent {
    const now = Date.now();
    const event: TelemetryEvent = {
      id: this.nextEventId++,
      ts: new Date(now).toISOString(),
      monoMs: Math.max(0, now - this.startedAtMs),
      category,
      name,
      ...(data ? { data } : {}),
    };

    if (this.events.length >= this.capacity) {
      this.events.shift();
    }
    this.events.push(event);

    for (const listener of this.listeners) {
      listener(event);
    }

    return event;
  }

  increment(counter: keyof TelemetryCounters, by = 1): void {
    this.counters[counter] += by;
  }

  setLastGeneration(stats: DspBufferStats): void {
    this.lastGeneration = stats;
  }

  getLastGeneration(): DspBufferStats | null {
    return this.lastGeneration;
  }

  getCounters(): TelemetryCounters {
    return { ...this.counters };
  }

  getEvents(limit?: number): readonly TelemetryEvent[] {
    if (limit === undefined || limit >= this.events.length) {
      return [...this.events];
    }
    return this.events.slice(-Math.max(0, limit));
  }

  clearEvents(): void {
    this.events.length = 0;
  }

  subscribe(listener: TelemetryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  buildSnapshot(params: {
    appVersion: string;
    userAgent: string;
    state: AppState;
    workerSupported: boolean;
    audio: EngineDiagnostics;
    sessionHistory: readonly SessionRecord[];
    platform: PlatformDiagnostics;
    performance: PerformanceDiagnostics;
  }): DebugSnapshot {
    const now = Date.now();
    return {
      meta: {
        appVersion: params.appVersion,
        capturedAtIso: new Date(now).toISOString(),
        uptimeMs: Math.max(0, now - this.startedAtMs),
        userAgent: params.userAgent,
      },
      state: params.state,
      dsp: {
        lastGeneration: this.lastGeneration,
        workerSupported: params.workerSupported,
        workerGenerations: this.counters.workerGenerations,
        cacheHits: this.counters.cacheHits,
      },
      audio: params.audio,
      timer: params.state.timer,
      sleepProgram: params.state.sleepProgram,
      focusSession: params.state.focusSession,
      sessionHistory: params.sessionHistory,
      platform: params.platform,
      performance: params.performance,
      counters: this.getCounters(),
      recentEvents: this.getEvents(40),
    };
  }
}
