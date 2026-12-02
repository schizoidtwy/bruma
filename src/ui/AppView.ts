import type { BrumaController } from "../app.ts";
import { NOISE_PRESETS } from "../core/dsp/noiseGenerator.ts";
import { FOCUS_PRESETS } from "../core/focus/focusSession.ts";
import { SLEEP_PROGRAM_PRESETS_MIN } from "../core/sleep/sleepProgram.ts";
import type { AppState, FocusPresetId, FocusSoundOption, NoiseColor } from "../core/types.ts";

const COLORS: readonly NoiseColor[] = ["white", "pink", "brown"];
const TIMER_PRESETS_MIN = [15, 30, 45, 60, 480] as const;
const FOCUS_PRESET_IDS: readonly FocusPresetId[] = ["25-5", "50-10", "continuous"];
const FOCUS_SOUNDS: ReadonlyArray<{ readonly id: FocusSoundOption; readonly label: string }> = [
  { id: "speech-mask", label: "Mascarar fala" },
  { id: "pink", label: "Rosa" },
  { id: "brown", label: "Marrom" },
  { id: "white", label: "Branco" },
];

const PLAY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.14v14l11-7-11-7z"/></svg>`;
const PAUSE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>`;

function formatPresetChip(mins: number): string {
  return mins >= 60 && mins % 60 === 0 ? `${mins / 60}h` : `${mins}m`;
}

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function statusLabel(state: AppState): string {
  if (state.mode === "focus") {
    if (state.status === "generating") return "Preparando áudio…";
    if (state.status === "error") return "Erro";
    if (state.focusSession.paused) return "Pausado";
    return state.focusSession.phaseLabel;
  }

  switch (state.status) {
    case "generating":
      return "Preparando áudio…";
    case "playing":
      return state.mode === "auto-sleep" ? state.sleepProgram.phaseLabel : "Reproduzindo";
    case "fading":
      return state.mode === "auto-sleep" ? "3/3 · Silêncio gradual" : "Suavizando…";
    case "paused":
      return "Pausado";
    case "error":
      return "Erro";
    default:
      return "Em espera";
  }
}

async function copyTextReliable(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand
    }
  }

  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.opacity = "0";
    ta.style.fontSize = "16px";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function downloadJsonFile(json: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `bruma-telemetry-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  private modeFocusBtn!: HTMLButtonElement;
  private modeManualBtn!: HTMLButtonElement;
  private autoSectionEl!: HTMLElement;
  private focusSectionEl!: HTMLElement;
  private manualSectionEl!: HTMLElement;
  private sleepRemainingEl!: HTMLElement;
  private sleepStep1El!: HTMLElement;
  private sleepStep2El!: HTMLElement;
  private sleepStep3El!: HTMLElement;
  private sleepPresetBtns = new Map<number, HTMLButtonElement>();
  private sleepStartBtns = new Map<NoiseColor, HTMLButtonElement>();
  private focusRemainingEl!: HTMLElement;
  private focusBlocksEl!: HTMLElement;
  private focusPresetBtns = new Map<FocusPresetId, HTMLButtonElement>();
  private focusSoundBtns = new Map<FocusSoundOption, HTMLButtonElement>();
  private focusExtendBtn!: HTMLButtonElement;
  private focusSkipBreakBtn!: HTMLButtonElement;
  private focusAlertBtn!: HTMLButtonElement;
  private oledToggleBtn!: HTMLButtonElement;
  private updateBannerEl!: HTMLElement;
  private updateApplyBtn!: HTMLButtonElement;
  private scienceOpenBtn!: HTMLButtonElement;
  private scienceDialogEl!: HTMLDialogElement;
  private scienceCloseBtn!: HTMLButtonElement;
  private colorBtns = new Map<NoiseColor, HTMLButtonElement>();
  private volumeInput!: HTMLInputElement;
  private volumeValueEl!: HTMLElement;
  private volumeHintEl!: HTMLElement;
  private timerValueEl!: HTMLElement;
  private timerBtns = new Map<number, HTMLButtonElement>();
  private errorEl!: HTMLElement;
  private footerEngineEl!: HTMLElement;
  private debugToggleBtn!: HTMLButtonElement;
  private debugPanelEl!: HTMLElement;
  private debugMetricsEl!: HTMLElement;
  private debugLogEl!: HTMLElement;
  private debugJsonBoxEl!: HTMLTextAreaElement;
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
          <div class="header-actions">
            <span class="status-pill" data-ref="status"></span>
            <button type="button" class="dbg-toggle" data-ref="oled-toggle" aria-pressed="false" title="Modo quarto escuro (OLED)">OLED</button>
          </div>
        </header>

        <div class="update-banner" data-ref="update-banner" hidden>
          <span>Nova versão disponível</span>
          <button type="button" class="debug-btn" data-ref="update-apply">Atualizar</button>
        </div>

        <section class="stage" aria-label="Controles de reprodução">
          <div class="segmented mode-switcher" role="group" aria-label="Modo de uso">
            <button type="button" class="seg-btn" data-ref="mode-auto" aria-pressed="true">Sono</button>
            <button type="button" class="seg-btn" data-ref="mode-focus" aria-pressed="false">Foco</button>
            <button type="button" class="seg-btn" data-ref="mode-manual" aria-pressed="false">Manual</button>
          </div>

          <div class="hero-col">
            <button type="button" class="play-orb" data-ref="play" aria-label="Reproduzir ou pausar"></button>

            <div class="preset-meta">
              <h2 class="preset-title" data-ref="preset-title"></h2>
              <p class="preset-sub" data-ref="preset-sub"></p>
            </div>
          </div>

          <div class="controls-col">
            <div class="card" data-ref="auto-section">
            <div class="row">
              <span class="label">Programa de sono</span>
              <span class="value" data-ref="sleep-remaining">45:00</span>
            </div>
            <div class="sleep-steps" aria-label="Etapas do modo sono">
              <div class="sleep-step" data-ref="sleep-step-1">1 · Mascarar</div>
              <div class="sleep-step" data-ref="sleep-step-2">2 · Suavizar (3m)</div>
              <div class="sleep-step" data-ref="sleep-step-3">3 · Fade final</div>
            </div>
            <div class="sleep-presets" role="group" aria-label="Duração do modo sono">
              ${SLEEP_PROGRAM_PRESETS_MIN.map(
                (m) =>
                  `<button type="button" class="chip" data-sleep-min="${m}">${formatPresetChip(m)}</button>`
              ).join("")}
            </div>
            <div class="row">
              <span class="label">Som inicial</span>
              <div class="debug-controls">
                <button type="button" class="debug-btn" data-sleep-start="pink">Rosa</button>
                <button type="button" class="debug-btn" data-sleep-start="brown">Marrom</button>
                <button type="button" class="debug-btn" data-sleep-start="white">Branco</button>
              </div>
            </div>
            <p class="hint-note">
              Transição gradual de 3 min para Marrom (−4 dB) e silêncio nos últimos 10 min. Se prefere dormir direto no grave, escolha Marrom ou 8h.
            </p>
          </div>

          <div class="card" data-ref="focus-section" hidden>
            <div class="row">
              <span class="label">Sessão de foco</span>
              <span class="value" data-ref="focus-remaining">25:00</span>
            </div>
            <div class="sleep-steps" role="group" aria-label="Intervalo de foco">
              ${FOCUS_PRESET_IDS.map(
                (id) =>
                  `<button type="button" class="chip" data-focus-preset="${id}">${FOCUS_PRESETS[id].label}</button>`
              ).join("")}
            </div>
            <div class="row">
              <span class="label">Espectro</span>
              <span class="value" data-ref="focus-blocks">0 blocos</span>
            </div>
            <div class="debug-controls" role="group" aria-label="Som de foco">
              ${FOCUS_SOUNDS.map(
                (s) =>
                  `<button type="button" class="debug-btn" data-focus-sound="${s.id}">${s.label}</button>`
              ).join("")}
            </div>
            <div class="debug-controls">
              <button type="button" class="debug-btn" data-ref="focus-extend" hidden>+5 min</button>
              <button type="button" class="debug-btn" data-ref="focus-skip-break" hidden>Pular pausa</button>
              <button type="button" class="debug-btn" data-ref="focus-alert" aria-pressed="false">Aviso pausa: Off</button>
            </div>
            <p class="hint-note">
              Efeito pequeno (g ≈ 0,25) em ambientes com vozes ou dificuldade de atenção; se foca melhor no silêncio, compare. Pausas ajudam em fadiga e humor; Marrom no foco é preferência pessoal (sem RCTs).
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
                  (m) =>
                    `<button type="button" class="chip" data-timer-min="${m}">${formatPresetChip(m)}</button>`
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
            <p class="hint-note" data-ref="volume-hint"></p>
          </div>

            <div class="error-banner" data-ref="error" hidden></div>
          </div>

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
              <button type="button" class="debug-btn" data-dbg-action="test-focus">Foco 10/4s</button>
              <button type="button" class="debug-btn" data-dbg-action="test-timer">Timer 10s</button>
              <button type="button" class="debug-btn" data-dbg-action="copy-json">Copiar JSON</button>
              <button type="button" class="debug-btn" data-dbg-action="download-json">Baixar .json</button>
              <button type="button" class="debug-btn" data-dbg-action="toggle-json">Ver JSON</button>
              <button type="button" class="debug-btn" data-dbg-action="clear-log">Limpar Log</button>
            </div>
            <textarea class="debug-json-box" data-ref="debug-json-box" readonly hidden></textarea>
            <div class="debug-grid" data-ref="debug-metrics"></div>
            <pre class="debug-log" data-ref="debug-log"></pre>
          </section>
        </section>

        <footer class="footer">
          <span data-ref="footer-engine"></span>
          <div class="footer-actions">
            <button type="button" class="dbg-toggle" data-ref="science-open">Ciência</button>
            <button type="button" class="dbg-toggle" data-ref="dbg-toggle" aria-pressed="false" title="Ctrl+Shift+D">DBG</button>
          </div>
        </footer>

        <dialog class="science-dialog" data-ref="science-dialog" aria-label="Base científica e uso seguro">
          <div class="row">
            <h3>Ciência &amp; Uso Seguro</h3>
            <button type="button" class="debug-btn" data-ref="science-close">Fechar</button>
          </div>
          <h4>Modo Sono</h4>
          <p>
            A evidência mais consistente para ruído contínuo no sono é o <strong>mascaramento acústico</strong> de picos súbitos (Riedy et al., 2021; Ebben et al., 2021). Como um estudo recente (Basner et al., 2026, <em>SLEEP</em>) indicou que ruído rosa contínuo a noite toda a 50 dBA pode reduzir o sono REM, o padrão de 45 min encerra em silêncio antes do 1º ciclo REM (~70–100 min). Em ambientes muito ruidosos a noite inteira, use 8h ou Manual em volume baixo.
          </p>
          <h4>Modo Foco</h4>
          <p>
            A meta-análise de Nigg et al. (2024, <em>JAACAP</em>) encontrou benefício pequeno (<em>g</em> ≈ 0,25) de ruído branco/rosa em atenção para perfis com desatenção/TDAH; para quem já foca bem no silêncio, ruído pode não ajudar (Sikström &amp; Söderlund, 2007). O espectro <em>Mascarar fala</em> (110 Hz–5 kHz) é inspirado em mascaramento acústico de escritório; pausas programadas ajudam na fadiga e humor (Biwer et al., 2023).
          </p>
          <h4>Volume Seguro</h4>
          <ul>
            <li>No sono: mantenha o menor volume que mascare ruídos (~40–45 dBA no travesseiro; Hugh et al., 2014).</li>
            <li>No foco: use o menor volume em que vozes próximas fiquem difíceis de acompanhar — volume alto eleva o estresse (Awada et al., 2022).</li>
          </ul>
          <p>Todo o áudio é sintetizado 100% localmente no seu aparelho, sem rastreamento nem envio de dados.</p>
        </dialog>
      </main>
    `;

    this.statusEl = this.q("[data-ref='status']");
    this.playBtn = this.q("[data-ref='play']");
    this.presetTitleEl = this.q("[data-ref='preset-title']");
    this.presetSubEl = this.q("[data-ref='preset-sub']");
    this.modeAutoBtn = this.q("[data-ref='mode-auto']");
    this.modeFocusBtn = this.q("[data-ref='mode-focus']");
    this.modeManualBtn = this.q("[data-ref='mode-manual']");
    this.autoSectionEl = this.q("[data-ref='auto-section']");
    this.focusSectionEl = this.q("[data-ref='focus-section']");
    this.manualSectionEl = this.q("[data-ref='manual-section']");
    this.sleepRemainingEl = this.q("[data-ref='sleep-remaining']");
    this.sleepStep1El = this.q("[data-ref='sleep-step-1']");
    this.sleepStep2El = this.q("[data-ref='sleep-step-2']");
    this.sleepStep3El = this.q("[data-ref='sleep-step-3']");
    this.focusRemainingEl = this.q("[data-ref='focus-remaining']");
    this.focusBlocksEl = this.q("[data-ref='focus-blocks']");
    this.focusExtendBtn = this.q("[data-ref='focus-extend']");
    this.focusSkipBreakBtn = this.q("[data-ref='focus-skip-break']");
    this.focusAlertBtn = this.q("[data-ref='focus-alert']");
    this.oledToggleBtn = this.q("[data-ref='oled-toggle']");
    this.updateBannerEl = this.q("[data-ref='update-banner']");
    this.updateApplyBtn = this.q("[data-ref='update-apply']");
    this.scienceOpenBtn = this.q("[data-ref='science-open']");
    this.scienceDialogEl = this.q("[data-ref='science-dialog']");
    this.scienceCloseBtn = this.q("[data-ref='science-close']");
    this.volumeInput = this.q("[data-ref='volume']");
    this.volumeValueEl = this.q("[data-ref='volume-val']");
    this.volumeHintEl = this.q("[data-ref='volume-hint']");
    this.timerValueEl = this.q("[data-ref='timer-val']");
    this.errorEl = this.q("[data-ref='error']");
    this.footerEngineEl = this.q("[data-ref='footer-engine']");
    this.debugToggleBtn = this.q("[data-ref='dbg-toggle']");
    this.debugPanelEl = this.q("[data-ref='debug-panel']");
    this.debugMetricsEl = this.q("[data-ref='debug-metrics']");
    this.debugLogEl = this.q("[data-ref='debug-log']");
    this.debugJsonBoxEl = this.q("[data-ref='debug-json-box']");
    this.copyStatusEl = this.q("[data-ref='copy-status']");

    for (const c of COLORS) {
      this.colorBtns.set(c, this.q(`[data-color-btn='${c}']`));
      this.sleepStartBtns.set(c, this.q(`[data-sleep-start='${c}']`));
    }
    for (const m of [0, ...TIMER_PRESETS_MIN]) {
      this.timerBtns.set(m, this.q(`[data-timer-min='${m}']`));
    }
    for (const m of SLEEP_PROGRAM_PRESETS_MIN) {
      this.sleepPresetBtns.set(m, this.q(`[data-sleep-min='${m}']`));
    }
    for (const id of FOCUS_PRESET_IDS) {
      this.focusPresetBtns.set(id, this.q(`[data-focus-preset='${id}']`));
    }
    for (const s of FOCUS_SOUNDS) {
      this.focusSoundBtns.set(s.id, this.q(`[data-focus-sound='${s.id}']`));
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

    this.modeFocusBtn.addEventListener("click", () => {
      void this.controller.setMode("focus");
    });

    this.modeManualBtn.addEventListener("click", () => {
      void this.controller.setMode("manual");
    });

    for (const [mins, btn] of this.sleepPresetBtns) {
      btn.addEventListener("click", () => {
        void this.controller.setSleepPresetMinutes(mins);
      });
    }

    for (const [color, btn] of this.sleepStartBtns) {
      btn.addEventListener("click", () => {
        void this.controller.setSleepStartColor(color);
      });
    }

    for (const [id, btn] of this.focusPresetBtns) {
      btn.addEventListener("click", () => {
        void this.controller.setFocusPreset(id);
      });
    }

    for (const [sound, btn] of this.focusSoundBtns) {
      btn.addEventListener("click", () => {
        void this.controller.setFocusSound(sound);
      });
    }

    this.focusExtendBtn.addEventListener("click", () => {
      void this.controller.extendFocus();
    });

    this.focusSkipBreakBtn.addEventListener("click", () => {
      void this.controller.skipFocusBreak();
    });

    this.focusAlertBtn.addEventListener("click", () => {
      void this.controller.toggleFocusBreakAlert();
    });

    this.oledToggleBtn.addEventListener("click", () => {
      this.controller.toggleOled();
    });

    this.updateApplyBtn.addEventListener("click", () => {
      this.controller.applyAppUpdate();
    });

    this.scienceOpenBtn.addEventListener("click", () => {
      this.scienceDialogEl.showModal();
    });

    this.scienceCloseBtn.addEventListener("click", () => {
      this.scienceDialogEl.close();
    });

    this.scienceDialogEl.addEventListener("click", (e) => {
      if (e.target === this.scienceDialogEl) {
        this.scienceDialogEl.close();
      }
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
      } else if (action === "test-focus") {
        void this.controller.startCustomFocusTest(10_000, 4_000);
      } else if (action === "test-timer") {
        void this.controller.setMode("manual").then(() => {
          this.controller.setSleepTimer(10_000, 4_000);
        });
      } else if (action === "clear-log") {
        this.controller.telemetry.clearEvents();
        this.renderDebug();
      } else if (action === "download-json") {
        const json = JSON.stringify(this.controller.getDebugSnapshot(), null, 2);
        downloadJsonFile(json);
        this.flashCopyStatus("JSON baixado!");
      } else if (action === "toggle-json") {
        const willShow = this.debugJsonBoxEl.hidden;
        this.debugJsonBoxEl.hidden = !willShow;
        if (willShow) {
          this.debugJsonBoxEl.value = JSON.stringify(this.controller.getDebugSnapshot(), null, 2);
          this.debugJsonBoxEl.focus();
          this.debugJsonBoxEl.select();
        }
      } else if (action === "copy-json") {
        const json = JSON.stringify(this.controller.getDebugSnapshot(), null, 2);
        void copyTextReliable(json).then((ok) => {
          if (ok) {
            this.flashCopyStatus("Snapshot copiado!");
          } else {
            this.debugJsonBoxEl.hidden = false;
            this.debugJsonBoxEl.value = json;
            this.debugJsonBoxEl.focus();
            this.debugJsonBoxEl.select();
            this.flashCopyStatus("Selecione e copie abaixo");
          }
        });
      }
    });
  }

  private flashCopyStatus(msg: string): void {
    this.copyStatusEl.textContent = msg;
    setTimeout(() => {
      this.copyStatusEl.textContent = "window.__BRUMA_DEBUG__";
    }, 2000);
  }

  private render(state: AppState): void {
    const sp = state.sleepProgram;
    const fs = state.focusSession;
    const isAuto = state.mode === "auto-sleep";
    const isFocus = state.mode === "focus";
    const isManual = state.mode === "manual";

    document.body.dataset.oled = String(state.oledMode);
    this.oledToggleBtn.setAttribute("aria-pressed", String(state.oledMode));
    this.updateBannerEl.hidden = !state.updateAvailable;

    if (isFocus) {
      document.body.dataset.color = "focus";
    } else if (isAuto) {
      document.body.dataset.color =
        sp.phase === "settle" || sp.phase === "fadeout" ? "brown" : sp.startColor;
    } else {
      document.body.dataset.color = state.color;
    }

    const isPlaying = state.status === "playing" || state.status === "fading";

    this.statusEl.textContent = statusLabel(state);
    this.playBtn.dataset.playing = String(isPlaying);
    this.playBtn.innerHTML = isPlaying ? PAUSE_ICON : PLAY_ICON;
    this.playBtn.setAttribute("aria-label", isPlaying ? "Pausar ruído" : "Reproduzir ruído");

    this.modeAutoBtn.setAttribute("aria-pressed", String(isAuto));
    this.modeFocusBtn.setAttribute("aria-pressed", String(isFocus));
    this.modeManualBtn.setAttribute("aria-pressed", String(isManual));
    this.autoSectionEl.hidden = !isAuto;
    this.focusSectionEl.hidden = !isFocus;
    this.manualSectionEl.hidden = !isManual;

    if (isAuto) {
      const durLabel = formatPresetChip(sp.presetMinutes);
      this.presetTitleEl.textContent =
        sp.active || sp.paused ? sp.phaseLabel : `Modo Sono · ${durLabel}`;

      if (sp.startColor === "brown") {
        this.presetSubEl.textContent = "Marrom contínuo → Fade-out gradual nos últimos 10 min";
      } else {
        const startLabel = sp.startColor === "pink" ? "Rosa" : "Branco suave";
        this.presetSubEl.textContent = `${startLabel} → Transição 3m → Marrom (−4 dB) → Silêncio`;
      }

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
      for (const [c, btn] of this.sleepStartBtns) {
        btn.dataset.active = String(c === sp.startColor);
      }
    } else if (isFocus) {
      const soundSpec = FOCUS_SOUNDS.find((s) => s.id === fs.sound);
      this.presetTitleEl.textContent =
        fs.phase === "idle" ? `Foco · ${soundSpec?.label ?? "Mascarar fala"}` : fs.phaseLabel;
      this.presetSubEl.textContent =
        fs.sound === "speech-mask"
          ? "Inspirado em mascaramento acústico de escritório (110 Hz–5 kHz)"
          : `Som estável durante o bloco · ${FOCUS_PRESETS[fs.presetId].label}`;

      this.focusRemainingEl.textContent =
        fs.focusDurationMs === 0
          ? "Contínuo"
          : fs.phase === "awaiting-resume"
            ? "Toque em Play"
            : fs.paused
              ? `${formatClock(fs.remainingMs)} · pausado`
              : formatClock(fs.remainingMs);

      this.focusBlocksEl.textContent =
        fs.completedBlocks === 1 ? "1 bloco" : `${fs.completedBlocks} blocos`;

      for (const [id, btn] of this.focusPresetBtns) {
        btn.dataset.active = String(id === fs.presetId);
      }
      for (const [s, btn] of this.focusSoundBtns) {
        btn.dataset.active = String(s === fs.sound);
      }

      const showExtend = fs.focusDurationMs > 0 && fs.phase !== "idle";
      this.focusExtendBtn.hidden = !showExtend;
      this.focusSkipBreakBtn.hidden = fs.phase !== "break";
      this.focusAlertBtn.setAttribute("aria-pressed", String(state.focusBreakAlert));
      this.focusAlertBtn.dataset.active = String(state.focusBreakAlert);
      this.focusAlertBtn.textContent = state.focusBreakAlert ? "Aviso pausa: On" : "Aviso pausa: Off";
    } else {
      const preset = NOISE_PRESETS[state.color];
      const displayLabel =
        state.spectralProfile === "sleep" ? preset.sleepLabel : `${preset.label} (puro)`;
      this.presetTitleEl.textContent = `Ruído ${displayLabel}`;
      this.presetSubEl.textContent = preset.subtitle;
    }

    for (const [c, btn] of this.colorBtns) {
      btn.setAttribute("aria-pressed", String(c === state.color));
    }

    const volCtrl = this.controller.getDebugSnapshot().audio.volumeControllable;
    this.volumeInput.disabled = !volCtrl;
    this.volumeInput.value = String(state.volume);
    this.volumeValueEl.textContent = volCtrl
      ? `${Math.round(state.volume * 100)}%`
      : "Botões do celular";
    this.volumeHintEl.textContent = isFocus
      ? "Use o menor volume em que vozes próximas fiquem difíceis de acompanhar — volume alto aumenta o estresse."
      : volCtrl
        ? "Atenuação relativa ao volume do sistema · ajuste principal pelos botões físicos (~40–45 dBA no travesseiro)."
        : "No iOS o volume é controlado direto pelos botões físicos do aparelho (~40–45 dBA no travesseiro).";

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

    const profileTag = isFocus && fs.sound === "speech-mask" ? "foco-fala" : state.spectralProfile === "sleep" ? "sono" : "puro";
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
    const fs = snap.focusSession;
    const rows: Array<[string, string]> = [
      ["mode/prof", `${snap.state.mode} | ${snap.state.spectralProfile}`],
      ["engine", `${snap.audio.kind} (${snap.audio.autoSleepTier})`],
      ["audio.play", `${snap.audio.isPlaying} | fade:${snap.audio.isFading}`],
      ["audio.time", `${snap.audio.currentTimeSec}s / ${snap.audio.durationSec}s`],
      ["sleep.phase", `${sp.phase} (${formatClock(sp.remainingMs)})`],
      ["focus.phase", `${fs.phase} (${fs.presetId} | blk:${fs.completedBlocks})`],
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
      ["sessions", `${snap.sessionHistory.length}/5 (ver JSON)`],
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
