import { DEFAULT_FADE_OUT_SEC } from "../core/dsp/presets.ts";
import { buildSleepProgramSchedule, evaluateSleepProgram } from "../core/sleep/sleepProgram.ts";
import type {
  AppState,
  SleepProgramPhase,
  SleepProgramSchedule,
  SleepProgramSnapshot,
} from "../core/types.ts";
import { errorMessage, type ModeContext, type TickSource } from "./ports.ts";

const HTML_STAGED_SAMPLE_RATE = 16_000;

/**
 * Modo Sono: wall-clock driven masking -> crossfade -> settle -> fadeout program.
 * Owns the schedule and its elapsed-time bookkeeping; the engine renders the gain curve.
 */
export class SleepProgramRunner {
  private schedule: SleepProgramSchedule | null = null;
  private startedAtMs: number | null = null;
  private pausedElapsedMs = 0;
  private lastPhase: SleepProgramPhase = "idle";

  constructor(private readonly ctx: ModeContext) {}

  /** Forgets any running/paused program (stop, preset or start-color change). */
  reset(): void {
    this.schedule = null;
    this.startedAtMs = null;
    this.pausedElapsedMs = 0;
    this.lastPhase = "idle";
  }

  private snapshot(
    ev: ReturnType<typeof evaluateSleepProgram>,
    schedule: SleepProgramSchedule,
    active: boolean,
    paused: boolean
  ): SleepProgramSnapshot {
    return {
      ...this.ctx.store.getState().sleepProgram,
      active,
      paused,
      ...ev,
      totalMs: schedule.totalMs,
      schedule,
    };
  }

  private colorFor(phase: SleepProgramPhase, schedule: SleepProgramSchedule): AppState["color"] {
    return phase === "settle" || phase === "fadeout" ? "brown" : schedule.startColor;
  }

  async play(customTotalMs?: number): Promise<void> {
    const { ctx } = this;
    const state = ctx.store.getState();
    const sp = state.sleepProgram;
    const isResuming =
      customTotalMs === undefined && sp.paused && this.schedule !== null && this.pausedElapsedMs > 0;

    const schedule =
      isResuming && this.schedule
        ? this.schedule
        : buildSleepProgramSchedule(customTotalMs ?? sp.presetMinutes * 60_000, sp.startColor);
    const elapsedMs = isResuming ? this.pausedElapsedMs : 0;
    const engine = ctx.engine();

    ctx.telemetry.record("sleep", isResuming ? "program.resume" : "program.start", {
      totalMs: schedule.totalMs,
      startColor: schedule.startColor,
      elapsedMs,
      engine: engine.kind,
      spectralProfile: state.spectralProfile,
    });

    const seq = ctx.nextLoadSequence();
    ctx.store.patch({ status: "generating", errorMessage: null });

    try {
      // iOS / HTMLAudio tier: bake -4 dB settle gain and a compact 16 kHz mono fade tail into the WAVs.
      const htmlStaged = engine.kind === "html-audio";
      const relay = engine.relayFadeSec ? { relayFadeSec: engine.relayFadeSec } : {};
      const [primaryAsset, secondaryAsset] = await Promise.all([
        ctx.workerClient.getOrGenerate({
          color: schedule.startColor,
          spectralProfile: state.spectralProfile,
          channels: state.channels,
          fadeDurationSec: DEFAULT_FADE_OUT_SEC,
          ...relay,
        }),
        ctx.workerClient.getOrGenerate({
          color: schedule.targetColor,
          spectralProfile: state.spectralProfile,
          channels: state.channels,
          loopGainDb: htmlStaged ? schedule.settleGainDb : undefined,
          fadeDurationSec: htmlStaged
            ? Math.max(2, Math.round(schedule.fadeOutMs / 1000))
            : DEFAULT_FADE_OUT_SEC,
          fadeSampleRate: htmlStaged ? HTML_STAGED_SAMPLE_RATE : undefined,
          fadeMono: htmlStaged,
          fadeGainDb: htmlStaged ? schedule.settleGainDb : undefined,
          ...relay,
        }),
      ]);
      if (!ctx.isLatestLoad(seq)) return;

      let crossfadeBridgeWav: ArrayBuffer | null = null;
      const crossfadeMs = schedule.crossfadeEndMs - schedule.maskingEndMs;
      if (htmlStaged && crossfadeMs > 0) {
        crossfadeBridgeWav = await ctx.workerClient.generateCrossfadeBridge({
          primaryPcm: primaryAsset.loopPcm,
          secondaryPcm: secondaryAsset.loopPcm,
          sourceSampleRate: primaryAsset.sampleRate,
          channels: state.channels,
          durationSec: crossfadeMs / 1000,
          targetSampleRate: HTML_STAGED_SAMPLE_RATE,
        });
        if (!ctx.isLatestLoad(seq)) return;
      }

      this.schedule = schedule;
      this.startedAtMs = ctx.clock.now() - elapsedMs;
      this.pausedElapsedMs = elapsedMs;
      ctx.invalidateLoadedAsset();

      ctx.engine().setVolume(ctx.store.getState().volume);
      await ctx.engine().startSleepProgram(
        primaryAsset,
        secondaryAsset,
        schedule,
        elapsedMs,
        crossfadeBridgeWav
      );

      ctx.beginActiveSession();
      ctx.telemetry.increment("playCount");
      ctx.mediaSession?.updateMetadata(schedule.startColor);
      ctx.mediaSession?.setPlaybackState("playing");

      const ev = evaluateSleepProgram(schedule, elapsedMs);
      this.lastPhase = ev.phase;
      ctx.startUiTick();

      ctx.store.patch({
        color: this.colorFor(ev.phase, schedule),
        status: ev.phase === "fadeout" ? "fading" : "playing",
        errorMessage: null,
        generatedCacheKeys: ctx.workerClient.getCacheKeys(),
        sleepProgram: this.snapshot(ev, schedule, true, false),
      });
    } catch (err) {
      const msg = errorMessage(err);
      ctx.telemetry.record("error", "auto_sleep.failed", { message: msg });
      ctx.store.patch({ status: "error", errorMessage: msg });
    }
  }

  /**
   * Freezes elapsed time. Returns false when no program is running
   * (caller then falls back to the manual timer pause, as before the split).
   */
  pause(external: boolean): boolean {
    const { ctx } = this;
    if (!this.schedule || this.startedAtMs === null) return false;

    this.pausedElapsedMs = Math.max(0, ctx.clock.now() - this.startedAtMs);
    this.startedAtMs = null;
    const ev = evaluateSleepProgram(this.schedule, this.pausedElapsedMs);
    if (!external) {
      ctx.telemetry.record("sleep", "program.pause", {
        elapsedMs: this.pausedElapsedMs,
        remainingMs: ev.remainingMs,
      });
    }
    ctx.store.patch({
      status: "paused",
      sleepProgram: this.snapshot(ev, this.schedule, false, true),
    });
    return true;
  }

  /**
   * Engine reported natural end (e.g. WebAudio `source.stop(endAt)`).
   * Returns false when no program was active.
   */
  completeFromEngineEnd(extra: Partial<AppState>): boolean {
    const schedule = this.schedule;
    if (!schedule) return false;
    const done = evaluateSleepProgram(schedule, schedule.totalMs);
    this.reset();
    this.lastPhase = "completed";
    this.ctx.store.patch({
      ...extra,
      sleepProgram: this.snapshot(done, schedule, false, false),
    });
    return true;
  }

  evaluate(source: TickSource): void {
    const { ctx } = this;
    const schedule = this.schedule;
    if (!schedule || this.startedAtMs === null) return;

    const elapsedMs = Math.max(0, ctx.clock.now() - this.startedAtMs);
    const ev = evaluateSleepProgram(schedule, elapsedMs);
    ctx.engine().syncSleepProgram(schedule, elapsedMs);

    if (ev.phase !== this.lastPhase) {
      const from = this.lastPhase;
      this.lastPhase = ev.phase;
      ctx.telemetry.increment("sleepPhaseTransitions");
      if (ev.phase === "fadeout") ctx.telemetry.increment("fadeTriggers");
      ctx.telemetry.record("sleep", "program.phase_transition", {
        source,
        from,
        to: ev.phase,
        elapsedMs,
        remainingMs: ev.remainingMs,
      });
      if (ev.phase === "settle") ctx.mediaSession?.updateMetadata("brown");
    }

    if (ev.phase === "completed") {
      ctx.finishActiveSession(true, "completed");
      ctx.engine().stop();
      ctx.stopUiTick();
      ctx.mediaSession?.setPlaybackState("paused");
      this.schedule = null;
      this.startedAtMs = null;
      this.pausedElapsedMs = 0;
      ctx.store.patch({
        status: "idle",
        sleepProgram: this.snapshot(ev, schedule, false, false),
      });
      return;
    }

    const cur = ctx.store.getState().sleepProgram;
    const prevSec = Math.ceil(cur.remainingMs / 1000);
    const nextSec = Math.ceil(ev.remainingMs / 1000);
    if (prevSec !== nextSec || cur.phase !== ev.phase || ctx.store.getState().debugEnabled) {
      ctx.store.patch({
        color: this.colorFor(ev.phase, schedule),
        status: ev.phase === "fadeout" ? "fading" : "playing",
        sleepProgram: this.snapshot(ev, schedule, true, false),
      });
    }
  }
}
