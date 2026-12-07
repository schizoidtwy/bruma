import { FOCUS_EXTEND_MS, FOCUS_FADE_OUT_MS, FocusSession } from "../core/focus/focusSession.ts";
import type {
  FocusPresetId,
  FocusSessionSnapshot,
  FocusSoundOption,
  NoiseColor,
  SpectralProfile,
} from "../core/types.ts";
import { errorMessage, type ModeContext, type TickSource } from "./ports.ts";

/** Modo Foco: focus blocks with soft fade -> silent break -> wait-for-tap resume. */
export class FocusRunner {
  readonly session: FocusSession;

  constructor(
    private readonly ctx: ModeContext,
    presetId: FocusPresetId,
    sound: FocusSoundOption
  ) {
    this.session = new FocusSession(presetId, sound, ctx.clock);
  }

  private resolveDspTarget(sound: FocusSoundOption): {
    readonly color: NoiseColor;
    readonly spectralProfile: SpectralProfile;
  } {
    if (sound === "speech-mask") {
      return { color: "pink", spectralProfile: "focus-speech" };
    }
    return { color: sound, spectralProfile: this.ctx.store.getState().spectralProfile };
  }

  private isPlayingFocus(): boolean {
    const s = this.ctx.store.getState();
    return s.mode === "focus" && (s.status === "playing" || s.status === "fading");
  }

  async play(customFocusMs?: number, customBreakMs?: number): Promise<void> {
    const { ctx } = this;
    const state = ctx.store.getState();
    const fs = this.session.getSnapshot();
    const target = this.resolveDspTarget(fs.sound);

    ctx.telemetry.record("focus", fs.paused ? "focus.resume" : "focus.start", {
      presetId: fs.presetId,
      sound: fs.sound,
      dspColor: target.color,
      dspProfile: target.spectralProfile,
      engine: ctx.engine().kind,
    });

    try {
      await ctx.ensureSingleAssetLoaded(
        target.color,
        state.channels,
        target.spectralProfile,
        Math.round(FOCUS_FADE_OUT_MS / 1000)
      );
      ctx.engine().setVolume(ctx.store.getState().volume);
      await ctx.engine().play();

      let nextSnap: FocusSessionSnapshot;
      if (customFocusMs !== undefined) {
        nextSnap = this.session.start(customFocusMs, customBreakMs ?? 4_000);
      } else if (fs.paused && fs.phase !== "break") {
        nextSnap = this.session.resume();
      } else if (fs.phase === "idle" || fs.phase === "break" || fs.phase === "awaiting-resume") {
        nextSnap = this.session.start();
      } else {
        nextSnap = this.session.getSnapshot();
      }

      ctx.beginActiveSession();
      ctx.telemetry.increment("playCount");
      ctx.mediaSession?.updateMetadata(target.color);
      ctx.mediaSession?.setPlaybackState("playing");
      ctx.startUiTick();

      ctx.store.patch({
        status: nextSnap.phase === "fading" ? "fading" : "playing",
        focusSession: nextSnap,
        errorMessage: null,
      });
    } catch (err) {
      const msg = errorMessage(err);
      ctx.telemetry.record("error", "focus.play_failed", { message: msg });
      ctx.store.patch({ status: "error", errorMessage: msg });
    }
  }

  /** Freezes the block countdown. `external` = OS interruption (no intent telemetry). */
  pause(external: boolean): void {
    const snap = this.session.pause();
    if (!external) {
      this.ctx.telemetry.record("focus", "focus.pause", { remainingMs: snap.remainingMs });
    }
    this.ctx.store.patch({ status: "paused", focusSession: snap });
  }

  reset(): FocusSessionSnapshot {
    return this.session.reset();
  }

  async setPreset(presetId: FocusPresetId): Promise<void> {
    const { ctx } = this;
    const wasPlaying = this.isPlayingFocus();
    if (wasPlaying) {
      ctx.engine().stop();
      ctx.stopUiTick();
    }
    const snap = this.session.configure(presetId);
    ctx.telemetry.record("focus", "focus.preset_change", { presetId });
    ctx.store.patch({ status: "idle", focusSession: snap });
    ctx.persist();

    if (wasPlaying) await this.play();
  }

  async setSound(sound: FocusSoundOption): Promise<void> {
    const { ctx } = this;
    if (ctx.store.getState().focusSession.sound === sound) return;

    const wasPlaying = this.isPlayingFocus();
    const snap = this.session.setSound(sound);
    ctx.invalidateLoadedAsset();
    ctx.telemetry.record("focus", "focus.sound_change", { sound });
    ctx.store.patch({ focusSession: snap });
    ctx.persist();

    if (wasPlaying) await this.play();
  }

  async extend(extraMs = FOCUS_EXTEND_MS): Promise<void> {
    const { ctx } = this;
    const prevPhase = this.session.getSnapshot().phase;
    const snap = this.session.extend(extraMs);
    ctx.telemetry.record("focus", "focus.extend", {
      extraMs,
      prevPhase,
      remainingMs: snap.remainingMs,
    });

    if (prevPhase === "fading" || prevPhase === "break" || prevPhase === "awaiting-resume") {
      // The loop was faded/stopped: reload it at full volume.
      ctx.invalidateLoadedAsset();
      await this.play();
      return;
    }
    ctx.store.patch({ focusSession: snap });
  }

  async skipBreak(): Promise<void> {
    this.session.skipBreak();
    this.ctx.telemetry.record("focus", "focus.skip_break");
    this.ctx.invalidateLoadedAsset();
    await this.play();
  }

  evaluate(source: TickSource): void {
    const { ctx } = this;
    const res = this.session.evaluate();
    const snap = res.snapshot;

    if (res.enteredFading) {
      ctx.telemetry.increment("fadeTriggers");
      ctx.telemetry.record("focus", "focus.enter_fading", { source, remainingMs: snap.remainingMs });
      void ctx.engine().startFadeOut(snap.remainingMs);
      ctx.store.patch({ status: "fading", focusSession: snap });
      return;
    }

    if (res.enteredBreak) {
      ctx.finishActiveSession(true, "completed");
      ctx.telemetry.increment("focusBlocksCompleted");
      ctx.telemetry.record("focus", "focus.enter_break", {
        source,
        completedBlocks: snap.completedBlocks,
        breakMs: snap.breakDurationMs,
      });
      ctx.engine().stop();
      ctx.mediaSession?.setPlaybackState("paused");
      if (snap.phase === "awaiting-resume") ctx.stopUiTick();
      ctx.store.patch({ status: "idle", focusSession: snap });
      return;
    }

    if (res.breakFinished) {
      ctx.telemetry.record("focus", "focus.break_finished", { source });
      ctx.stopUiTick();
      ctx.notifyBreakFinished();
      ctx.store.patch({ status: "idle", focusSession: snap });
      return;
    }

    const cur = ctx.store.getState().focusSession;
    const prevSec = Math.ceil(cur.remainingMs / 1000);
    const nextSec = Math.ceil(snap.remainingMs / 1000);
    if (prevSec !== nextSec || cur.phase !== snap.phase || ctx.store.getState().debugEnabled) {
      ctx.store.patch({ focusSession: snap });
    }
  }
}
