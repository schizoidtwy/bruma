import type { BrumaController } from "../app.ts";
import { COLOR_TILT_DB_PER_OCT } from "../core/dsp/presets.ts";
import { FOCUS_PRESETS } from "../core/focus/focusSession.ts";
import { SLEEP_PROGRAM_PRESETS_MIN } from "../core/sleep/sleepProgram.ts";
import { completionRate } from "../core/telemetry/sessionStats.ts";
import type {
  AppState,
  FocusPresetId,
  FocusSoundOption,
  Locale,
  NoiseColor,
  SoundSource,
} from "../core/types.ts";
import {
  focusPhaseLabel,
  focusSoundLabel,
  formatDuration,
  sleepPhaseLabel,
  soundLabel,
  t,
  type MsgKey,
} from "./i18n.ts";

const SOURCES: readonly SoundSource[] = ["white", "pink", "brown", "waves", "rain"];
const SLEEP_START_COLORS: readonly NoiseColor[] = ["pink", "brown", "white"];
const TIMER_PRESETS_MIN = [15, 30, 45, 60, 480] as const;
const FOCUS_PRESET_IDS: readonly FocusPresetId[] = ["25-5", "50-10", "continuous"];
const FOCUS_SOUNDS: readonly FocusSoundOption[] = ["speech-mask", "pink", "brown", "white"];

function presetLabel(locale: Locale, id: FocusPresetId): string {
  return id === "continuous" ? t(locale, "continuous") : FOCUS_PRESETS[id].label;
}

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
  const L = state.locale;
  if (state.status === "generating") return t(L, "stPreparing");
  if (state.status === "error") return t(L, "stError");
  if (state.mode === "focus") {
    const fs = state.focusSession;
    if (fs.paused) return t(L, "stPaused");
    return focusPhaseLabel(L, fs.phase, fs.focusDurationMs === 0);
  }
  const sp = state.sleepProgram;
  switch (state.status) {
    case "playing":
      return state.mode === "auto-sleep"
        ? sleepPhaseLabel(L, sp.phase, sp.startColor === "brown")
        : t(L, "stPlaying");
    case "fading":
      return state.mode === "auto-sleep" ? t(L, "sp.fadeout") : t(L, "stSoftening");
    case "paused":
      return t(L, "stPaused");
    default:
      return t(L, "stIdle");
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
  private locale: Locale;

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
  private langToggleBtn!: HTMLButtonElement;
  private updateBannerEl!: HTMLElement;
  private updateApplyBtn!: HTMLButtonElement;
  private scienceOpenBtn!: HTMLButtonElement;
  private scienceDialogEl!: HTMLDialogElement;
  private historyOpenBtn!: HTMLButtonElement;
  private historyDialogEl!: HTMLDialogElement;
  private historyBodyEl!: HTMLElement;
  private historyClearBtn!: HTMLButtonElement;
  private colorBtns = new Map<SoundSource, HTMLButtonElement>();
  private textureHintEl!: HTMLElement;
  private toneInputs!: Record<"tilt" | "bass" | "treble" | "mix", HTMLInputElement>;
  private toneVals!: Record<"tilt" | "bass" | "treble" | "mix", HTMLElement>;
  private toneLayerSel!: HTMLSelectElement;
  private toneMixRow!: HTMLElement;
  private toneResetBtn!: HTMLButtonElement;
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
    this.locale = controller.getState().locale;
    this.mount();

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

  private tr(key: MsgKey, vars?: Record<string, string | number>): string {
    return t(this.locale, key, vars);
  }

  /** (Re)builds the static DOM in the current locale; called again on language change. */
  private mount(): void {
    for (const m of [
      this.sleepPresetBtns,
      this.sleepStartBtns,
      this.focusPresetBtns,
      this.focusSoundBtns,
      this.colorBtns,
      this.timerBtns,
    ]) {
      m.clear();
    }
    this.buildDom();
    this.bindEvents();
    document.documentElement.lang = this.locale === "pt" ? "pt-BR" : "en";
    document.title = this.tr("appTitle");
  }

  private buildDom(): void {
    const L = this.locale;
    this.root.innerHTML = `
      <main class="shell">
        <header class="header">
          <h1 class="brand">Bruma</h1>
          <div class="header-actions">
            <span class="status-pill" data-ref="status"></span>
            <button type="button" class="dbg-toggle" data-ref="lang-toggle" title="${this.tr("langTitle")}">${this.tr("langBtn")}</button>
            <button type="button" class="dbg-toggle" data-ref="oled-toggle" aria-pressed="false" title="${this.tr("oledTitle")}">OLED</button>
          </div>
        </header>

        <div class="update-banner" data-ref="update-banner" hidden>
          <span>${this.tr("updateAvailable")}</span>
          <button type="button" class="debug-btn" data-ref="update-apply">${this.tr("update")}</button>
        </div>

        <section class="stage" aria-label="${this.tr("controls")}">
          <div class="segmented mode-switcher" role="group" aria-label="${this.tr("modeGroup")}">
            <button type="button" class="seg-btn" data-ref="mode-auto" aria-pressed="true">${this.tr("modeSleep")}</button>
            <button type="button" class="seg-btn" data-ref="mode-focus" aria-pressed="false">${this.tr("modeFocus")}</button>
            <button type="button" class="seg-btn" data-ref="mode-manual" aria-pressed="false">${this.tr("modeManual")}</button>
          </div>

          <div class="hero-col">
            <button type="button" class="play-orb" data-ref="play" aria-label="${this.tr("play")}"></button>

            <div class="preset-meta">
              <h2 class="preset-title" data-ref="preset-title"></h2>
              <p class="preset-sub" data-ref="preset-sub"></p>
            </div>
          </div>

          <div class="controls-col">
            <div class="card" data-ref="auto-section">
            <div class="row">
              <span class="label">${this.tr("sleepProgram")}</span>
              <span class="value" data-ref="sleep-remaining">45:00</span>
            </div>
            <div class="sleep-steps" aria-label="${this.tr("sleepSteps")}">
              <div class="sleep-step" data-ref="sleep-step-1">${this.tr("step1")}</div>
              <div class="sleep-step" data-ref="sleep-step-2">${this.tr("step2")}</div>
              <div class="sleep-step" data-ref="sleep-step-3">${this.tr("step3")}</div>
            </div>
            <div class="sleep-presets" role="group" aria-label="${this.tr("sleepDuration")}">
              ${SLEEP_PROGRAM_PRESETS_MIN.map(
                (m) =>
                  `<button type="button" class="chip" data-sleep-min="${m}">${formatPresetChip(m)}</button>`
              ).join("")}
            </div>
            <div class="row">
              <span class="label">${this.tr("startSound")}</span>
              <div class="debug-controls">
                ${SLEEP_START_COLORS.map(
                  (c) => `<button type="button" class="debug-btn" data-sleep-start="${c}">${soundLabel(L, c)}</button>`
                ).join("")}
              </div>
            </div>
            <p class="hint-note">${this.tr("sleepHint")}</p>
          </div>

          <div class="card" data-ref="focus-section" hidden>
            <div class="row">
              <span class="label">${this.tr("focusSession")}</span>
              <span class="value" data-ref="focus-remaining">25:00</span>
            </div>
            <div class="sleep-steps" role="group" aria-label="${this.tr("focusInterval")}">
              ${FOCUS_PRESET_IDS.map(
                (id) => `<button type="button" class="chip" data-focus-preset="${id}">${presetLabel(L, id)}</button>`
              ).join("")}
            </div>
            <div class="row">
              <span class="label">${this.tr("focusBlocksLabel")}</span>
              <span class="value" data-ref="focus-blocks"></span>
            </div>
            <div class="debug-controls" role="group" aria-label="${this.tr("focusSoundGroup")}">
              ${FOCUS_SOUNDS.map(
                (id) => `<button type="button" class="debug-btn" data-focus-sound="${id}">${focusSoundLabel(L, id)}</button>`
              ).join("")}
            </div>
            <div class="debug-controls">
              <button type="button" class="debug-btn" data-ref="focus-extend" hidden>${this.tr("extend")}</button>
              <button type="button" class="debug-btn" data-ref="focus-skip-break" hidden>${this.tr("skipBreak")}</button>
              <button type="button" class="debug-btn" data-ref="focus-alert" aria-pressed="false"></button>
            </div>
            <p class="hint-note">${this.tr("focusHint")}</p>
          </div>

          <div data-ref="manual-section" style="width:100%; display:flex; flex-direction:column; gap:16px;" hidden>
            <div class="segmented segmented-5" role="group" aria-label="${this.tr("soundGroup")}">
              ${SOURCES.map(
                (c) =>
                  `<button type="button" class="seg-btn" data-color-btn="${c}" aria-pressed="false">${soundLabel(L, c)}</button>`
              ).join("")}
            </div>
            <p class="hint-note" data-ref="texture-hint" hidden>${this.tr("textureHint")}</p>

            <details class="card tone-card" data-ref="tone-card">
              <summary class="label">${this.tr("toneTitle")}</summary>
              <div class="row">
                <label class="label" for="tone-tilt">${this.tr("toneColor")}</label>
                <span class="value" data-ref="tone-tilt-val"></span>
              </div>
              <input id="tone-tilt" class="slider" type="range" min="0" max="6" step="0.5" data-tone="tilt" />
              <div class="row">
                <label class="label" for="tone-bass">${this.tr("toneBass")}</label>
                <span class="value" data-ref="tone-bass-val"></span>
              </div>
              <input id="tone-bass" class="slider" type="range" min="-6" max="6" step="1" data-tone="bass" />
              <div class="row">
                <label class="label" for="tone-treble">${this.tr("toneTreble")}</label>
                <span class="value" data-ref="tone-treble-val"></span>
              </div>
              <input id="tone-treble" class="slider" type="range" min="-6" max="6" step="1" data-tone="treble" />
              <div class="row">
                <label class="label" for="tone-layer">${this.tr("toneLayer")}</label>
                <select id="tone-layer" class="tone-select" data-ref="tone-layer">
                  <option value="">${this.tr("toneLayerNone")}</option>
                  ${SOURCES.map((c) => `<option value="${c}">${soundLabel(L, c)}</option>`).join("")}
                </select>
              </div>
              <div class="row" data-ref="tone-mix-row">
                <label class="label" for="tone-mix">${this.tr("toneMix")}</label>
                <span class="value" data-ref="tone-mix-val"></span>
              </div>
              <input id="tone-mix" class="slider" type="range" min="0.05" max="0.95" step="0.05" data-tone="mix" />
              <div class="row">
                <p class="hint-note">${this.tr("toneHint")}</p>
                <button type="button" class="chip tone-reset" data-ref="tone-reset">${this.tr("toneReset")}</button>
              </div>
            </details>

            <div class="card">
              <div class="row">
                <span class="label">${this.tr("restTimer")}</span>
                <span class="value" data-ref="timer-val"></span>
              </div>
              <div class="timer-presets" role="group" aria-label="${this.tr("restTimer")}">
                <button type="button" class="chip" data-timer-min="0">${this.tr("off")}</button>
                ${TIMER_PRESETS_MIN.map(
                  (m) =>
                    `<button type="button" class="chip" data-timer-min="${m}">${formatPresetChip(m)}</button>`
                ).join("")}
              </div>
            </div>
          </div>

          <div class="card">
            <div class="row">
              <label class="label" for="volume-slider">${this.tr("volume")}</label>
              <span class="value" data-ref="volume-val"></span>
            </div>
            <input id="volume-slider" class="slider" type="range" min="0" max="1" step="0.01" data-ref="volume" />
            <p class="hint-note" data-ref="volume-hint"></p>
          </div>

            <div class="error-banner" data-ref="error" hidden></div>
          </div>

          <section class="debug-panel" data-ref="debug-panel" aria-label="Debug telemetry" hidden>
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
            <button type="button" class="dbg-toggle" data-ref="history-open">${this.tr("history")}</button>
            <button type="button" class="dbg-toggle" data-ref="science-open">${this.tr("science")}</button>
            <button type="button" class="dbg-toggle" data-ref="dbg-toggle" aria-pressed="false" title="Ctrl+Shift+D">DBG</button>
          </div>
        </footer>

        <dialog class="science-dialog" data-ref="science-dialog" aria-label="${this.tr("science")}">
          <div class="row">
            <h3>${this.tr("scienceTitle")}</h3>
            <button type="button" class="debug-btn" data-close-dialog>${this.tr("close")}</button>
          </div>
          ${this.tr("scienceBody")}
        </dialog>

        <dialog class="science-dialog" data-ref="history-dialog" aria-label="${this.tr("history")}">
          <div class="row">
            <h3>${this.tr("historyTitle")}</h3>
            <button type="button" class="debug-btn" data-close-dialog>${this.tr("close")}</button>
          </div>
          <div data-ref="history-body"></div>
          <p>${this.tr("historyNote")}</p>
          <button type="button" class="debug-btn" data-ref="history-clear">${this.tr("historyClear")}</button>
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
    this.langToggleBtn = this.q("[data-ref='lang-toggle']");
    this.updateBannerEl = this.q("[data-ref='update-banner']");
    this.updateApplyBtn = this.q("[data-ref='update-apply']");
    this.scienceOpenBtn = this.q("[data-ref='science-open']");
    this.scienceDialogEl = this.q("[data-ref='science-dialog']");
    this.historyOpenBtn = this.q("[data-ref='history-open']");
    this.historyDialogEl = this.q("[data-ref='history-dialog']");
    this.historyBodyEl = this.q("[data-ref='history-body']");
    this.historyClearBtn = this.q("[data-ref='history-clear']");
    this.textureHintEl = this.q("[data-ref='texture-hint']");
    const toneKeys = ["tilt", "bass", "treble", "mix"] as const;
    this.toneInputs = Object.fromEntries(
      toneKeys.map((k) => [k, this.q<HTMLInputElement>(`[data-tone='${k}']`)])
    ) as AppView["toneInputs"];
    this.toneVals = Object.fromEntries(
      toneKeys.map((k) => [k, this.q(`[data-ref='tone-${k}-val']`)])
    ) as AppView["toneVals"];
    this.toneLayerSel = this.q("[data-ref='tone-layer']");
    this.toneMixRow = this.q("[data-ref='tone-mix-row']");
    this.toneResetBtn = this.q("[data-ref='tone-reset']");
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

    for (const c of SOURCES) {
      this.colorBtns.set(c, this.q(`[data-color-btn='${c}']`));
    }
    for (const c of SLEEP_START_COLORS) {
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
    for (const id of FOCUS_SOUNDS) {
      this.focusSoundBtns.set(id, this.q(`[data-focus-sound='${id}']`));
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

    // Sliders preview their value while dragging and regenerate only on release ("change").
    for (const [key, input] of Object.entries(this.toneInputs)) {
      input.addEventListener("input", () => {
        this.toneVals[key as keyof AppView["toneVals"]].textContent = this.formatTone(
          key,
          Number(input.value)
        );
      });
      input.addEventListener("change", () => {
        const v = Number(input.value);
        if (key === "tilt") void this.controller.setTilt(v);
        else if (key === "mix") void this.controller.setLayer(this.toneLayerSel.value as SoundSource, v);
        else void this.controller.setShelf(key as "bass" | "treble", v);
      });
    }
    this.toneLayerSel.addEventListener("change", () => {
      const v = this.toneLayerSel.value;
      void this.controller.setLayer(v ? (v as SoundSource) : null);
    });
    this.toneResetBtn.addEventListener("click", () => {
      void this.controller.resetTone();
    });

    this.oledToggleBtn.addEventListener("click", () => {
      this.controller.toggleOled();
    });

    this.langToggleBtn.addEventListener("click", () => {
      this.controller.setLocale(this.locale === "pt" ? "en" : "pt");
    });

    this.updateApplyBtn.addEventListener("click", () => {
      this.controller.applyAppUpdate();
    });

    this.scienceOpenBtn.addEventListener("click", () => {
      this.scienceDialogEl.showModal();
    });

    this.historyOpenBtn.addEventListener("click", () => {
      this.renderHistory(this.controller.getState());
      this.historyDialogEl.showModal();
    });

    this.historyClearBtn.addEventListener("click", () => {
      if (window.confirm(this.tr("historyConfirm"))) {
        this.controller.clearSessionHistory();
      }
    });

    for (const dialog of [this.scienceDialogEl, this.historyDialogEl]) {
      dialog.addEventListener("click", (e) => {
        const target = e.target as HTMLElement;
        if (target === dialog || target.hasAttribute("data-close-dialog")) {
          dialog.close();
        }
      });
    }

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
    if (state.locale !== this.locale) {
      this.locale = state.locale;
      this.mount();
    }
    const L = this.locale;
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
    this.playBtn.setAttribute("aria-label", this.tr(isPlaying ? "pause" : "play"));

    this.modeAutoBtn.setAttribute("aria-pressed", String(isAuto));
    this.modeFocusBtn.setAttribute("aria-pressed", String(isFocus));
    this.modeManualBtn.setAttribute("aria-pressed", String(isManual));
    this.autoSectionEl.hidden = !isAuto;
    this.focusSectionEl.hidden = !isFocus;
    this.manualSectionEl.hidden = !isManual;

    const pausedSuffix = (ms: number) => `${formatClock(ms)} · ${this.tr("paused")}`;

    if (isAuto) {
      this.presetTitleEl.textContent =
        sp.active || sp.paused
          ? sleepPhaseLabel(L, sp.phase, sp.startColor === "brown")
          : this.tr("sleepTitle", { d: formatPresetChip(sp.presetMinutes) });

      this.presetSubEl.textContent =
        sp.startColor === "brown"
          ? this.tr("sleepSubBrown")
          : this.tr("sleepSub", {
              s: sp.startColor === "pink" ? soundLabel(L, "pink") : this.tr("srcSleep.white"),
            });

      this.sleepRemainingEl.textContent =
        sp.phase === "completed"
          ? this.tr("done")
          : sp.paused
            ? pausedSuffix(sp.remainingMs)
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
      this.presetTitleEl.textContent =
        fs.phase === "idle"
          ? this.tr("focusTitle", { s: focusSoundLabel(L, fs.sound) })
          : focusPhaseLabel(L, fs.phase, fs.focusDurationMs === 0);
      this.presetSubEl.textContent =
        fs.sound === "speech-mask"
          ? this.tr("focusSubSpeech")
          : this.tr("focusSub", { p: presetLabel(L, fs.presetId) });

      this.focusRemainingEl.textContent =
        fs.focusDurationMs === 0
          ? this.tr("continuous")
          : fs.phase === "awaiting-resume"
            ? this.tr("tapPlay")
            : fs.paused
              ? pausedSuffix(fs.remainingMs)
              : formatClock(fs.remainingMs);

      this.focusBlocksEl.textContent =
        fs.completedBlocks === 1 ? this.tr("blocks1") : this.tr("blocksN", { n: fs.completedBlocks });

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
      this.focusAlertBtn.textContent = this.tr(state.focusBreakAlert ? "breakAlertOn" : "breakAlertOff");
    } else {
      const label =
        state.color === "white" && state.spectralProfile === "sleep"
          ? this.tr("srcSleep.white")
          : soundLabel(L, state.color);
      const isTextureSource = state.color === "waves" || state.color === "rain";
      const tilt = state.tone.tiltDbPerOct;
      let title = isTextureSource
        ? label
        : this.tr("noiseTitle", { s: tilt !== null ? this.tr("toneCustom") : label });
      if (state.layer) {
        title += ` + ${soundLabel(L, state.layer.source)} ${Math.round(state.layer.share * 100)}%`;
      }
      this.presetTitleEl.textContent =
        state.spectralProfile === "sleep" ? title : `${title} ${this.tr("pureSuffix")}`;
      this.presetSubEl.textContent =
        tilt !== null ? this.tr("toneSub", { v: this.num(tilt) }) : this.tr(`sub.${state.color}`);
      this.textureHintEl.hidden = !isTextureSource;
      this.renderTone(state);
    }

    for (const [c, btn] of this.colorBtns) {
      btn.setAttribute("aria-pressed", String(c === state.color && state.tone.tiltDbPerOct === null));
    }

    const volCtrl = this.controller.getDebugSnapshot().audio.volumeControllable;
    this.volumeInput.disabled = !volCtrl;
    this.volumeInput.value = String(state.volume);
    this.volumeValueEl.textContent = volCtrl
      ? `${Math.round(state.volume * 100)}%`
      : this.tr("phoneButtons");
    this.volumeHintEl.textContent = this.tr(isFocus ? "volHintFocus" : volCtrl ? "volHint" : "volHintIos");

    const tm = state.timer;
    if (tm.phase === "idle" || tm.phase === "completed") {
      this.timerValueEl.textContent = this.tr(tm.phase === "completed" ? "timerDone" : "timerOff");
    } else if (tm.phase === "fading") {
      this.timerValueEl.textContent = `${formatClock(tm.remainingMs)} · fade`;
    } else if (tm.phase === "paused") {
      this.timerValueEl.textContent = pausedSuffix(tm.remainingMs);
    } else {
      this.timerValueEl.textContent = formatClock(tm.remainingMs);
    }

    const activeMin =
      tm.phase === "idle" || tm.phase === "completed" ? 0 : Math.round(tm.durationMs / 60_000);
    for (const [m, btn] of this.timerBtns) {
      btn.dataset.active = String(m === activeMin);
    }

    if (state.errorMessage) {
      this.errorEl.textContent = state.errorMessage;
      this.errorEl.hidden = false;
    } else {
      this.errorEl.hidden = true;
    }

    const profileKey: MsgKey =
      isFocus && fs.sound === "speech-mask"
        ? "profSpeech"
        : state.spectralProfile === "sleep"
          ? "profSleep"
          : "profPure";
    this.footerEngineEl.textContent = this.tr("footer", {
      e: state.activeEngine,
      p: this.tr(profileKey),
      c: this.tr(state.channels === 2 ? "stereo" : "mono"),
    });
    this.debugToggleBtn.setAttribute("aria-pressed", String(state.debugEnabled));
    this.debugPanelEl.hidden = !state.debugEnabled;

    if (this.historyDialogEl.open) {
      this.renderHistory(state);
    }

    if (state.debugEnabled) {
      this.renderDebug();
      this.startDebugRefresh();
    } else {
      this.stopDebugRefresh();
    }
  }

  /** Local-only lifetime summary built from `state.sessionTotals` (no network, no tracking). */
  private num(v: number): string {
    return v.toLocaleString(this.locale === "pt" ? "pt-BR" : "en");
  }

  private formatTone(key: string, v: number): string {
    if (key === "tilt") return this.tr("toneSlope", { v: this.num(v) }).replace("−0 ", "0 ");
    if (key === "mix") return `${Math.round(v * 100)}%`;
    return `${v > 0 ? "+" : ""}${this.num(v)} dB`;
  }

  private renderTone(state: AppState): void {
    const { tone, layer, color } = state;
    const isTextureSource = color === "waves" || color === "rain";
    const tilt =
      tone.tiltDbPerOct ?? (isTextureSource ? null : COLOR_TILT_DB_PER_OCT[color as NoiseColor]);
    const values = { tilt: tilt ?? 3, bass: tone.bassDb, treble: tone.trebleDb, mix: layer?.share ?? 0.3 };
    for (const [key, input] of Object.entries(this.toneInputs)) {
      const v = values[key as keyof typeof values];
      // Don't fight the user's thumb while a slider is focused and being dragged.
      if (document.activeElement !== input) input.value = String(v);
      this.toneVals[key as keyof typeof values].textContent =
        key === "tilt" && tilt === null ? "—" : this.formatTone(key, v);
    }
    this.toneInputs.tilt.disabled = isTextureSource;
    this.toneLayerSel.value = layer?.source ?? "";
    for (const opt of this.toneLayerSel.options) {
      opt.disabled = opt.value === color && tone.tiltDbPerOct === null;
    }
    this.toneMixRow.hidden = !layer;
    this.toneInputs.mix.hidden = !layer;
    this.toneResetBtn.disabled = tone.tiltDbPerOct === null && !tone.bassDb && !tone.trebleDb && !layer;
  }

  private renderHistory(state: AppState): void {
    const totals = state.sessionTotals;
    const { "auto-sleep": sleep, focus, manual } = totals.byMode;
    const pct = (m: typeof sleep) => Math.round((completionRate(m) ?? 0) * 100);
    const rows: Array<[MsgKey, string, string]> = [];
    if (sleep.sessions > 0) {
      rows.push([
        "modeSleep",
        this.tr("historySleep", { c: sleep.completed, n: sleep.sessions, p: pct(sleep) }),
        this.tr("historyTime", { t: formatDuration(this.locale, sleep.totalSec) }),
      ]);
    }
    if (focus.sessions > 0) {
      rows.push([
        "modeFocus",
        this.tr("historyFocus", { c: focus.completed, n: focus.sessions, p: pct(focus) }),
        this.tr("historyTime", { t: formatDuration(this.locale, focus.totalSec) }),
      ]);
    }
    if (manual.sessions > 0) {
      rows.push([
        "modeManual",
        manual.sessions === 1 ? this.tr("historyManual1") : this.tr("historyManual", { n: manual.sessions }),
        this.tr("historyTime", { t: formatDuration(this.locale, manual.totalSec) }),
      ]);
    }

    if (rows.length === 0) {
      this.historyBodyEl.innerHTML = `<p>${this.tr("historyEmpty")}</p>`;
      this.historyClearBtn.hidden = true;
      return;
    }
    this.historyClearBtn.hidden = false;
    const since = totals.sinceIso
      ? `<p>${this.tr("historySince", {
          d: new Date(totals.sinceIso).toLocaleDateString(this.locale === "pt" ? "pt-BR" : "en"),
        })}</p>`
      : "";
    this.historyBodyEl.innerHTML =
      since +
      rows.map(([mode, main, time]) => `<h4>${this.tr(mode)}</h4><p>${main} · ${time}</p>`).join("");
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
