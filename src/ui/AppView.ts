import type { BrumaController } from "../app.ts";
import { NOISE_PRESETS } from "../core/dsp/noiseGenerator.ts";
import { SLEEP_PROGRAM_PRESETS_MIN } from "../core/sleep/sleepProgram.ts";
import type { AppState, NoiseColor } from "../core/types.ts";

const COLORS: readonly NoiseColor[] = ["white", "pink", "brown"];
const TIMER_PRESETS_MIN = [15, 30, 45, 60] as const;

const PLAY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>`;
const PAUSE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>`;

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function statusLabel(state: AppState): string {
  switch (state.status) {
    case "generating":
      return "Preparando áudio…";
    case "playing":
      return state.mode === "auto-sleep" ? state.sleepProgram.phaseLabel : "Reproduzindo";
    case "fading":
      return state.mode === "auto-sleep" ? "3/3 · Silêncio p/ REM" : "Suavizando…";
    case "paused":
      return "Pausado";
    case "error":
      return "Erro";
    default:
      return "Em espera";
  }
}

export class AppView {
  private readonly root: HTMLElement;
  private readonly controller: BrumaController;
  private debugRefreshTimer: number | null = null;
  private readonly unsubscribeStore: () => void;
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  private statusEl!: HTMLElement;
  private playBtn!: HTMLButtonElement;
  private presetTitleEl!: HTMLElement;
  private presetSubEl!: HTMLElement;
  private modeAutoBtn!: HTMLButtonElement;
  private modeManualBtn!: HTMLButtonElement;
  private autoSectionEl!: HTMLElement;
  private manualSectionEl!: HTMLElement;
  private sleepRemainingEl!: HTMLElement;
  private sleepStep1El!: HTMLElement;
  private sleepStep2El!: HTMLElement;
  private sleepStep3El!: HTMLElement;
  private sleepPresetBtns = new Map<number, HTMLButtonElement>();
  private sleepStartPinkBtn!: HTMLButtonElement;
  private sleepStartWhiteBtn!: HTMLButtonElement;
  private colorBtns = new Map<NoiseColor, HTMLButtonElement>();
  private volumeInput!: HTMLInputElement;
  private volumeValueEl!: HTMLElement;
  private timerValueEl!: HTMLElement;
  private timerBtns = new Map<number, HTMLButtonElement>();
  private errorEl!: HTMLElement;
  private footerEngineEl!: HTMLElement;
  private debugToggleBtn!: HTMLButtonElement;
  private debugPanelEl!: HTMLElement;
  private debugMetricsEl!: HTMLElement;
  private debugLogEl!: HTMLElement;
  private copyStatusEl!: HTMLElement;

  constructor(root: HTMLElement, controller: BrumaController) {
    this.root = root;
    this.controller = controller;
    this.buildDom();
    this.bindEvents();

    this.onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        this.controller.toggleDebug();
      }
    };
    window.addEventListener("keydown", this.onKeyDown);

    this.unsubscribeStore = this.controller.store.subscribe((state) => this.render(state));
    this.render(this.controller.getState());
  }

  private buildDom(): void {
    this.root.innerHTML = `
      <main class="shell">
        <header class="header">
          <h1 class="brand">Bruma</h1>
          <span class="status-pill" data-ref="status"></span>
        </header>

        <section class="stage" aria-label="Controles de reprodução">
          <div class="segmented segmented-2" role="group" aria-label="Modo de uso">
            <button type="button" class="seg-btn" data-ref="mode-auto" aria-pressed="true">Modo Sono</button>
            <button type="button" class="seg-btn" data-ref="mode-manual" aria-pressed="false">Manual</button>
          </div>

          <button type="button" class="play-orb" data-ref="play" aria-label="Reproduzir ou pausar"></button>

          <div class="preset-meta">
            <h2 class="preset-title" data-ref="preset-title"></h2>
            <p class="preset-sub" data-ref="preset-sub"></p>
          </div>

          <div class="card" data-ref="auto-section">
            <div class="row">
              <span class="label">Programa de sono</span>
              <span class="value" data-ref="sleep-remaining">45:00</span>
            </div>
            <div class="sleep-steps" aria-label="Etapas do modo sono">
              <div class="sleep-step" data-ref="sleep-step-1">1 · Mascarar</div>
              <div class="sleep-step" data-ref="sleep-step-2">2 · Suavizar −4dB</div>
              <div class="sleep-step" data-ref="sleep-step-3">3 · Silêncio REM</div>
            </div>
            <div class="sleep-presets" role="group" aria-label="Duração do modo sono">
              ${SLEEP_PROGRAM_PRESETS_MIN.map(
                (m) => `<button type="button" class="chip" data-sleep-min="${m}">${m}m</button>`
              ).join("")}
            </div>
            <div class="row">
              <span class="label">Início (mascaramento)</span>
              <div class="debug-controls">
                <button type="button" class="debug-btn" data-ref="sleep-start-pink">Rosa (padrão)</button>
                <button type="button" class="debug-btn" data-ref="sleep-start-white">Branco suave</button>
              </div>
            </div>
            <p class="hint-note">
              Encerra em silêncio antes do 1º ciclo REM (~70–100 min). Em ambientes muito barulhentos a noite toda, prefira o modo Manual em volume baixo.
            </p>
          </div>

          <div data-ref="manual-section" style="width:100%; display:flex; flex-direction:column; gap:16px;" hidden>
            <div class="segmented" role="group" aria-label="Tipo de ruído">
              ${COLORS.map(
                (c) =>
                  `<button type="button" class="seg-btn" data-color-btn="${c}" aria-pressed="false">${NOISE_PRESETS[c].label}</button>`
              ).join("")}
            </div>

            <div class="card">
              <div class="row">
                <span class="label">Timer de descanso</span>
                <span class="value" data-ref="timer-val">Desligado</span>
              </div>
              <div class="timer-presets" role="group" aria-label="Timer de descanso">
                <button type="button" class="chip" data-timer-min="0">Off</button>
                ${TIMER_PRESETS_MIN.map(
                  (m) => `<button type="button" class="chip" data-timer-min="${m}">${m}m</button>`
                ).join("")}
              </div>
            </div>
          </div>

          <div class="card">
            <div class="row">
              <label class="label" for="volume-slider">Volume</label>
              <span class="value" data-ref="volume-val"></span>
            </div>
            <input id="volume-slider" class="slider" type="range" min="0" max="1" step="0.01" data-ref="volume" />
            <p class="hint-note">Use o menor volume que ainda mascare ruídos (~40–45 dBA no travesseiro).</p>
          </div>

          <div class="error-banner" data-ref="error" hidden></div>

          <section class="debug-panel" data-ref="debug-panel" aria-label="Telemetria de Debug" hidden>
            <div class="row">
              <span class="label">Debug &amp; Telemetria</span>
              <span class="value" data-ref="copy-status">window.__BRUMA_DEBUG__</span>
            </div>
            <div class="debug-controls">
              <button type="button" class="debug-btn" data-dbg-engine="auto">Engine: Auto</button>
              <button type="button" class="debug-btn" data-dbg-engine="html-audio">HTMLAudio</button>
              <button type="button" class="debug-btn" data-dbg-engine="web-audio">WebAudio</button>
              <button type="button" class="debug-btn" data-dbg-profile="sleep">Perfil: Sono</button>
              <button type="button" class="debug-btn" data-dbg-profile="pure">Perfil: Puro</button>
              <button type="button" class="debug-btn" data-dbg-ch="1">Mono</button>
              <button type="button" class="debug-btn" data-dbg-ch="2">Stereo</button>
              <button type="button" class="debug-btn" data-dbg-action="test-auto">Auto 12s</button>
              <button type="button" class="debug-btn" data-dbg-action="test-timer">Timer 10s</button>
              <button type="button" class="debug-btn" data-dbg-action="copy-json">Copiar JSON</button>
              <button type="button" class="debug-btn" data-dbg-action="clear-log">Limpar Log</button>
            </div>
            <div class="debug-grid" data-ref="debug-metrics"></div>
            <pre class="debug-log" data-ref="debug-log"></pre>
          </section>
        </section>

        <footer class="footer">
          <span data-ref="footer-engine"></span>
          <button type="button" class="dbg-toggle" data-ref="dbg-toggle" aria-pressed="false" title="Ctrl+Shift+D">DBG</button>
        </footer>
      </main>
    `;

    this.statusEl = this.q("[data-ref='status']");
    this.playBtn = this.q("[data-ref='play']");
    this.presetTitleEl = this.q("[data-ref='preset-title']");
    this.presetSubEl = this.q("[data-ref='preset-sub']");
    this.modeAutoBtn = this.q("[data-ref='mode-auto']");
    this.modeManualBtn = this.q("[data-ref='mode-manual']");
    this.autoSectionEl = this.q("[data-ref='auto-section']");
    this.manualSectionEl = this.q("[data-ref='manual-section']");
    this.sleepRemainingEl = this.q("[data-ref='sleep-remaining']");
    this.sleepStep1El = this.q("[data-ref='sleep-step-1']");
    this.sleepStep2El = this.q("[data-ref='sleep-step-2']");
    this.sleepStep3El = this.q("[data-ref='sleep-step-3']");
    this.sleepStartPinkBtn = this.q("[data-ref='sleep-start-pink']");
    this.sleepStartWhiteBtn = this.q("[data-ref='sleep-start-white']");
    this.volumeInput = this.q("[data-ref='volume']");
    this.volumeValueEl = this.q("[data-ref='volume-val']");
    this.timerValueEl = this.q("[data-ref='timer-val']");
    this.errorEl = this.q("[data-ref='error']");
    this.footerEngineEl = this.q("[data-ref='footer-engine']");
    this.debugToggleBtn = this.q("[data-ref='dbg-toggle']");
    this.debugPanelEl = this.q("[data-ref='debug-panel']");
    this.debugMetricsEl = this.q("[data-ref='debug-metrics']");
    this.debugLogEl = this.q("[data-ref='debug-log']");
    this.copyStatusEl = this.q("[data-ref='copy-status']");

    for (const c of COLORS) {
      this.colorBtns.set(c, this.q(`[data-color-btn='${c}']`));
    }
    for (const m of [0, ...TIMER_PRESETS_MIN]) {
      this.timerBtns.set(m, this.q(`[data-timer-min='${m}']`));
    }
    for (const m of SLEEP_PROGRAM_PRESETS_MIN) {
      this.sleepPresetBtns.set(m, this.q(`[data-sleep-min='${m}']`));
    }
  }

  private q<T extends HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) throw new Error(`Missing required DOM element: ${selector}`);
    return el;
  }

  private bindEvents(): void {
    this.playBtn.addEventListener("click", () => {
      void this.controller.togglePlay();
    });

    this.modeAutoBtn.addEventListener("click", () => {
      void this.controller.setMode("auto-sleep");
    });

    this.modeManualBtn.addEventListener("click", () => {
      void this.controller.setMode("manual");
    });

    for (const [mins, btn] of this.sleepPresetBtns) {
      btn.addEventListener("click", () => {
        void this.controller.setSleepPresetMinutes(mins);
      });
    }

    this.sleepStartPinkBtn.addEventListener("click", () => {
      void this.controller.setSleepStartColor("pink");
    });

    this.sleepStartWhiteBtn.addEventListener("click", () => {
      void this.controller.setSleepStartColor("white");
    });

    for (const [color, btn] of this.colorBtns) {
      btn.addEventListener("click", () => {
        void this.controller.selectColor(color);
      });
    }

    this.volumeInput.addEventListener("input", () => {
      this.controller.setVolume(Number(this.volumeInput.value));
    });

    for (const [mins, btn] of this.timerBtns) {
      btn.addEventListener("click", () => {
        if (mins === 0) {
          this.controller.clearSleepTimer();
        } else {
          this.controller.setSleepTimer(mins * 60_000);
        }
      });
    }

    this.debugToggleBtn.addEventListener("click", () => {
      this.controller.toggleDebug();
    });

    this.debugPanelEl.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement).closest<HTMLButtonElement>("button");
      if (!target) return;

      const engine = target.dataset.dbgEngine;
      if (engine === "auto" || engine === "html-audio" || engine === "web-audio") {
        void this.controller.setEnginePreference(engine);
        return;
      }

      const profile = target.dataset.dbgProfile;
      if (profile === "sleep" || profile === "pure") {
        void this.controller.setSpectralProfile(profile);
        return;
      }

      const ch = target.dataset.dbgCh;
      if (ch === "1" || ch === "2") {
        void this.controller.setChannels(ch === "1" ? 1 : 2);
        return;
      }

      const action = target.dataset.dbgAction;
      if (action === "test-auto") {
        void this.controller.startCustomAutoSleep(12_000);
      } else if (action === "test-timer") {
        void this.controller.setMode("manual").then(() => {
          this.controller.setSleepTimer(10_000, 4_000);
        });
      } else if (action === "clear-log") {
        this.controller.telemetry.clearEvents();
        this.renderDebug();
      } else if (action === "copy-json") {
        const json = JSON.stringify(this.controller.getDebugSnapshot(), null, 2);
        navigator.clipboard?.writeText(json).then(
          () => {
            this.copyStatusEl.textContent = "Snapshot copiado!";
            setTimeout(() => {
              this.copyStatusEl.textContent = "window.__BRUMA_DEBUG__";
            }, 1500);
          },
          () => {
            this.copyStatusEl.textContent = "Use __BRUMA_DEBUG__.exportJson()";
          }
        );
      }
    });
  }

  private render(state: AppState): void {
    const sp = state.sleepProgram;
    const isAuto = state.mode === "auto-sleep";
    const visualColor: NoiseColor = isAuto
      ? sp.phase === "settle" || sp.phase === "fadeout"
        ? "brown"
        : sp.startColor
      : state.color;

    document.body.dataset.color = visualColor;

    const preset = NOISE_PRESETS[visualColor];
    const isPlaying = state.status === "playing" || state.status === "fading";

    this.statusEl.textContent = statusLabel(state);
    this.playBtn.dataset.playing = String(isPlaying);
    this.playBtn.innerHTML = isPlaying ? PAUSE_ICON : PLAY_ICON;
    this.playBtn.setAttribute("aria-label", isPlaying ? "Pausar ruído" : "Reproduzir ruído");

    this.modeAutoBtn.setAttribute("aria-pressed", String(isAuto));
    this.modeManualBtn.setAttribute("aria-pressed", String(!isAuto));
    this.autoSectionEl.hidden = !isAuto;
    this.manualSectionEl.hidden = isAuto;

    if (isAuto) {
      this.presetTitleEl.textContent =
        sp.active || sp.paused ? sp.phaseLabel : `Modo Sono · ${sp.presetMinutes} min`;
      const startLabel = sp.startColor === "pink" ? "Rosa" : "Branco suave";
      this.presetSubEl.textContent = `${startLabel} → Marrom (−4 dB) → Silêncio antes do REM`;
      this.sleepRemainingEl.textContent =
        sp.phase === "completed"
          ? "Concluído"
          : sp.paused
            ? `${formatClock(sp.remainingMs)} · pausado`
            : formatClock(sp.remainingMs);

      this.sleepStep1El.dataset.active = String(sp.phase === "masking");
      this.sleepStep2El.dataset.active = String(sp.phase === "crossfade" || sp.phase === "settle");
      this.sleepStep3El.dataset.active = String(sp.phase === "fadeout");

      for (const [m, btn] of this.sleepPresetBtns) {
        btn.dataset.active = String(m === sp.presetMinutes);
      }
      this.sleepStartPinkBtn.dataset.active = String(sp.startColor === "pink");
      this.sleepStartWhiteBtn.dataset.active = String(sp.startColor === "white");
    } else {
      const displayLabel =
        state.spectralProfile === "sleep" ? preset.sleepLabel : `${preset.label} (puro)`;
      this.presetTitleEl.textContent = `Ruído ${displayLabel}`;
      this.presetSubEl.textContent = preset.subtitle;
    }

    for (const [c, btn] of this.colorBtns) {
      btn.setAttribute("aria-pressed", String(c === state.color));
    }

    this.volumeInput.value = String(state.volume);
    this.volumeValueEl.textContent = `${Math.round(state.volume * 100)}%`;

    const t = state.timer;
    if (t.phase === "idle" || t.phase === "completed") {
      this.timerValueEl.textContent = t.phase === "completed" ? "Finalizado" : "Desligado";
    } else if (t.phase === "fading") {
      this.timerValueEl.textContent = `${formatClock(t.remainingMs)} · fade`;
    } else if (t.phase === "paused") {
      this.timerValueEl.textContent = `${formatClock(t.remainingMs)} · pausado`;
    } else {
      this.timerValueEl.textContent = formatClock(t.remainingMs);
    }

    const activeMin =
      t.phase === "idle" || t.phase === "completed" ? 0 : Math.round(t.durationMs / 60_000);
    for (const [m, btn] of this.timerBtns) {
      btn.dataset.active = String(m === activeMin);
    }

    if (state.errorMessage) {
      this.errorEl.textContent = state.errorMessage;
      this.errorEl.hidden = false;
    } else {
      this.errorEl.hidden = true;
    }

    const profileTag = state.spectralProfile === "sleep" ? "sono" : "puro";
    this.footerEngineEl.textContent = `100% local · ${state.activeEngine} · ${profileTag} · ${state.channels === 2 ? "estéreo" : "mono"}`;
    this.debugToggleBtn.setAttribute("aria-pressed", String(state.debugEnabled));
    this.debugPanelEl.hidden = !state.debugEnabled;

    if (state.debugEnabled) {
      this.renderDebug();
      this.startDebugRefresh();
    } else {
      this.stopDebugRefresh();
    }
  }

  private renderDebug(): void {
    const snap = this.controller.getDebugSnapshot();
    const dsp = snap.dsp.lastGeneration;
    const sp = snap.sleepProgram;
    const rows: Array<[string, string]> = [
      ["mode/prof", `${snap.state.mode} | ${snap.state.spectralProfile}`],
      ["engine", `${snap.audio.kind} (${snap.audio.autoSleepTier})`],
      ["audio.play", `${snap.audio.isPlaying} | fade:${snap.audio.isFading}`],
      ["audio.time", `${snap.audio.currentTimeSec}s / ${snap.audio.durationSec}s`],
      ["sleep.phase", `${sp.phase} (${formatClock(sp.remainingMs)})`],
      ["sleep.gains", `p:${sp.primaryGainDb}dB s:${sp.secondaryGainDb}dB`],
      ["dsp.genMs", dsp ? `${dsp.generationMs}ms (w:${snap.dsp.workerSupported})` : "none"],
      ["dsp.filters", dsp ? `HPF:${dsp.highPassHz ?? "-"} LPF:${dsp.lowPassHz ?? "-"}` : "n/a"],
      ["dsp.lufs", dsp ? `${dsp.kWeightedLufs} LUFS` : "n/a"],
      ["dsp.peak/dc", dsp ? `${dsp.peakDbfs}dBFS | dc:${dsp.dcOffset}` : "n/a"],
      ["dsp.seam", dsp ? `${dsp.seamDeltaMax} / p99:${dsp.internalDeltaP99}` : "n/a"],
      ["cache", `hits:${snap.dsp.cacheHits} gen:${snap.dsp.workerGenerations}`],
      ["timer.phase", `${snap.timer.phase} (${snap.timer.tickCount} ticks)`],
      ["timer.drift", `last:${snap.timer.lastDriftMs}ms max:${snap.timer.maxDriftMs}ms`],
      ["secure/sw", `${snap.platform.isSecureContext} | ${snap.platform.serviceWorkerStatus}`],
      ["mobile", `iOS:${snap.platform.isIOS} And:${snap.platform.isAndroid}`],
      ["mediaSess", `${snap.platform.mediaSessionSupported} | audSess:${snap.platform.audioSessionType ?? "n/a"}`],
      ["heap/tasks", `${snap.performance.jsHeapUsedMb ?? "n/a"}MB | lt:${snap.performance.longTaskCount}`],
    ];

    this.debugMetricsEl.innerHTML = rows
      .map(
        ([k, v]) =>
          `<div class="debug-kv"><span class="debug-k">${k}</span><span class="debug-v">${v}</span></div>`
      )
      .join("");

    for (const btn of this.debugPanelEl.querySelectorAll<HTMLButtonElement>("[data-dbg-engine]")) {
      btn.dataset.active = String(btn.dataset.dbgEngine === snap.state.enginePreference);
    }
    for (const btn of this.debugPanelEl.querySelectorAll<HTMLButtonElement>("[data-dbg-profile]")) {
      btn.dataset.active = String(btn.dataset.dbgProfile === snap.state.spectralProfile);
    }
    for (const btn of this.debugPanelEl.querySelectorAll<HTMLButtonElement>("[data-dbg-ch]")) {
      btn.dataset.active = String(Number(btn.dataset.dbgCh) === snap.state.channels);
    }

    const lines = snap.recentEvents
      .slice(-14)
      .reverse()
      .map((ev) => {
        const extra = ev.data ? ` ${JSON.stringify(ev.data)}` : "";
        return `+${String(ev.monoMs).padStart(6, " ")}ms [${ev.category}] ${ev.name}${extra}`;
      });
    this.debugLogEl.textContent = lines.join("\n") || "(no events yet)";
  }

  private startDebugRefresh(): void {
    if (this.debugRefreshTimer !== null) return;
    this.debugRefreshTimer = window.setInterval(() => {
      if (this.controller.getState().debugEnabled) {
        this.renderDebug();
      }
    }, 500);
  }

  private stopDebugRefresh(): void {
    if (this.debugRefreshTimer !== null) {
      window.clearInterval(this.debugRefreshTimer);
      this.debugRefreshTimer = null;
    }
  }

  dispose(): void {
    this.stopDebugRefresh();
    this.unsubscribeStore();
    window.removeEventListener("keydown", this.onKeyDown);
  }
}
