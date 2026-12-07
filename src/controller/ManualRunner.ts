import { DEFAULT_FADE_OUT_SEC } from "../core/dsp/presets.ts";
import { SleepTimer } from "../core/timer/sleepTimer.ts";
import type { TimerSnapshot } from "../core/types.ts";
import { errorMessage, type ModeContext, type TickSource } from "./ports.ts";

/** Manual mode: continuous loop of one color + optional wall-clock sleep timer with fade-out. */
export class ManualRunner {
  readonly timer: SleepTimer;

  constructor(private readonly ctx: ModeContext) {
    this.timer = new SleepTimer(ctx.clock);
  }

  async play(): Promise<void> {
    const { ctx } = this;
    const state = ctx.store.getState();
    ctx.telemetry.record("ui", "intent.play_manual", {
      color: state.color,
      profile: state.spectralProfile,
      engine: ctx.engine().kind,
    });

    try {
      await ctx.ensureSingleAssetLoaded(
        state.color,
        state.channels,
        state.spectralProfile,
        undefined,
        { tone: state.tone, layer: state.layer }
      );
      ctx.engine().setVolume(ctx.store.getState().volume);
      await ctx.engine().play();

      ctx.beginActiveSession();
      ctx.telemetry.increment("playCount");
      ctx.mediaSession?.updateMetadata(state.color);
      ctx.mediaSession?.setPlaybackState("playing");

      const phase = this.timer.getSnapshot().phase;
      if (phase === "paused") {
        const resumed = this.timer.resume();
        ctx.telemetry.record("timer", "timer.resume", { remainingMs: resumed.remainingMs });
        if (resumed.phase === "fading") {
          void ctx.engine().startFadeOut(resumed.remainingMs);
        }
        ctx.startUiTick();
      } else if (phase === "running" || phase === "fading") {
        ctx.startUiTick();
      }

      const timerSnap = this.timer.getSnapshot();
      ctx.store.patch({
        status: timerSnap.phase === "fading" ? "fading" : "playing",
        timer: timerSnap,
        errorMessage: null,
      });
    } catch (err) {
      const msg = errorMessage(err);
      ctx.telemetry.record("error", "play.failed", { message: msg });
      ctx.store.patch({ status: "error", errorMessage: msg });
    }
  }

  /** Freezes the timer. `external` = OS interruption (no intent telemetry). */
  pause(external: boolean): void {
    const snap = this.timer.pause();
    if (!external && snap.phase === "paused") {
      this.ctx.telemetry.record("timer", "timer.pause", { remainingMs: snap.remainingMs });
    }
    this.ctx.store.patch({ status: "paused", timer: snap });
  }

  reset(): TimerSnapshot {
    return this.timer.clear();
  }

  setTimer(durationMs: number, fadeOutMs = DEFAULT_FADE_OUT_SEC * 1000): void {
    const { ctx } = this;
    if (durationMs <= 0) {
      this.clearTimer();
      return;
    }
    const snap = this.timer.start(durationMs, fadeOutMs);
    ctx.telemetry.record("timer", "timer.start", {
      durationMs: snap.durationMs,
      fadeOutMs: snap.fadeOutMs,
      phase: snap.phase,
    });

    const status = ctx.store.getState().status;
    if (status !== "playing" && status !== "fading") {
      ctx.store.patch({ timer: this.timer.pause() });
      return;
    }

    ctx.startUiTick();
    if (snap.phase === "fading") {
      ctx.telemetry.increment("fadeTriggers");
      void ctx.engine().startFadeOut(snap.remainingMs);
      ctx.store.patch({ status: "fading", timer: snap });
    } else {
      ctx.store.patch({ timer: snap });
    }
  }

  clearTimer(): void {
    const { ctx } = this;
    const prevPhase = this.timer.getSnapshot().phase;
    const snap = this.timer.clear();
    ctx.stopUiTick();
    ctx.telemetry.record("timer", "timer.clear", { prevPhase });

    const st = ctx.store.getState();
    if (st.mode === "manual" && st.status === "fading") {
      // Cancel an in-progress fade by reloading the full-volume loop.
      ctx.invalidateLoadedAsset();
      void this.play();
    } else {
      ctx.store.patch({ timer: snap });
    }
  }

  /** Hot-swaps the playing loop to the current sound (color, tone, layer), keeping any active fade. */
  async reloadWhilePlaying(): Promise<void> {
    const { ctx } = this;
    const state = ctx.store.getState();
    try {
      await ctx.ensureSingleAssetLoaded(state.color, state.channels, state.spectralProfile, undefined, {
        tone: state.tone,
        layer: state.layer,
      });
      ctx.mediaSession?.updateMetadata(state.color);
      const timerSnap = this.timer.getSnapshot();
      if (timerSnap.phase === "fading") {
        await ctx.engine().startFadeOut(timerSnap.remainingMs);
      }
      ctx.store.patch({ status: timerSnap.phase === "fading" ? "fading" : "playing" });
    } catch (err) {
      const msg = errorMessage(err);
      ctx.telemetry.record("error", "color_switch.failed", { message: msg });
      ctx.store.patch({ status: "error", errorMessage: msg });
    }
  }

  evaluate(source: TickSource): void {
    const { ctx } = this;
    const phase = this.timer.getSnapshot().phase;
    if (phase !== "running" && phase !== "fading") return;

    const expectedCadence = source === "heartbeat" ? 300 : 1000;
    const result = this.timer.evaluate(undefined, expectedCadence);

    if (result.snapshot.lastDriftMs > 1500) {
      ctx.telemetry.record("timer", "timer.drift_detected", {
        source,
        driftMs: result.snapshot.lastDriftMs,
        remainingMs: result.snapshot.remainingMs,
      });
    }

    if (result.enteredFading) {
      ctx.telemetry.increment("fadeTriggers");
      ctx.telemetry.record("timer", "timer.enter_fading", {
        source,
        remainingMs: result.snapshot.remainingMs,
      });
      void ctx.engine().startFadeOut(result.snapshot.remainingMs);
      ctx.store.patch({ status: "fading", timer: result.snapshot });
      return;
    }

    if (result.completed) {
      ctx.finishActiveSession(true, "completed");
      ctx.telemetry.record("timer", "timer.completed", { source });
      ctx.engine().stop();
      ctx.stopUiTick();
      ctx.mediaSession?.setPlaybackState("paused");
      ctx.store.patch({ status: "idle", timer: result.snapshot });
      return;
    }

    const prevSec = Math.ceil(ctx.store.getState().timer.remainingMs / 1000);
    const nextSec = Math.ceil(result.snapshot.remainingMs / 1000);
    if (prevSec !== nextSec || ctx.store.getState().debugEnabled) {
      ctx.store.patch({ timer: result.snapshot });
    }
  }
}
