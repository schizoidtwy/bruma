import type {
  FocusPhase,
  FocusSoundOption,
  Locale,
  SleepProgramPhase,
  SoundSource,
} from "../core/types.ts";

/**
 * Tiny zero-dependency UI dictionary (pt-BR default, en). Core keeps its pt labels for
 * telemetry only; the UI always translates from ids (phase, sound, preset) through here.
 * Wording rule (AGENTS.md invariant #5) applies to BOTH languages: no brainwave/delta claims.
 */
const pt = {
  appTitle: "Bruma · Ruído Ambiente",
  oledTitle: "Modo quarto escuro (OLED)",
  langTitle: "Switch to English",
  langBtn: "EN",
  updateAvailable: "Nova versão disponível",
  update: "Atualizar",
  controls: "Controles de reprodução",
  modeGroup: "Modo de uso",
  modeSleep: "Sono",
  modeFocus: "Foco",
  modeManual: "Manual",
  play: "Reproduzir ruído",
  pause: "Pausar ruído",
  sleepProgram: "Programa de sono",
  sleepSteps: "Etapas do modo sono",
  step1: "1 · Mascarar",
  step2: "2 · Suavizar (3m)",
  step3: "3 · Fade final",
  sleepDuration: "Duração do modo sono",
  startSound: "Som inicial",
  sleepHint:
    "Transição gradual de 3 min para Marrom (−4 dB) e silêncio nos últimos 10 min. Se prefere dormir direto no grave, escolha Marrom ou 8h.",
  sleepTitle: "Modo Sono · {d}",
  sleepSubBrown: "Marrom contínuo → Fade-out gradual nos últimos 10 min",
  sleepSub: "{s} → Transição 3m → Marrom (−4 dB) → Silêncio",
  done: "Concluído",
  paused: "pausado",
  focusSession: "Sessão de foco",
  focusInterval: "Intervalo de foco",
  focusBlocksLabel: "Blocos concluídos",
  focusSoundGroup: "Som de foco",
  extend: "+5 min",
  skipBreak: "Pular pausa",
  breakAlertOn: "Aviso pausa: On",
  breakAlertOff: "Aviso pausa: Off",
  focusHint:
    "Efeito pequeno (g ≈ 0,25) em ambientes com vozes ou dificuldade de atenção; se foca melhor no silêncio, compare. Pausas ajudam em fadiga e humor; Marrom no foco é preferência pessoal (sem RCTs).",
  focusTitle: "Foco · {s}",
  focusSubSpeech: "Inspirado em mascaramento acústico de escritório (110 Hz–5 kHz)",
  focusSub: "Som estável durante o bloco · {p}",
  continuous: "Contínuo",
  tapPlay: "Toque em Play",
  blocks1: "1 bloco",
  blocksN: "{n} blocos",
  soundGroup: "Tipo de som",
  restTimer: "Timer de descanso",
  timerOff: "Desligado",
  timerDone: "Finalizado",
  off: "Off",
  volume: "Volume",
  phoneButtons: "Botões do celular",
  volHintFocus:
    "Use o menor volume em que vozes próximas fiquem difíceis de acompanhar — volume alto aumenta o estresse.",
  volHint:
    "Atenuação relativa ao volume do sistema · ajuste principal pelos botões físicos (~40–45 dBA no travesseiro).",
  volHintIos:
    "No iOS o volume é controlado direto pelos botões físicos do aparelho (~40–45 dBA no travesseiro).",
  textureHint:
    "Texturas são questão de gosto. Para mascarar ruídos súbitos no sono, Rosa ou Marrom são mais estáveis.",
  noiseTitle: "Ruído {s}",
  pureSuffix: "(puro)",
  toneTitle: "Ajustar som",
  toneColor: "Cor",
  toneBass: "Graves",
  toneTreble: "Agudos",
  toneLayer: "Segunda camada",
  toneLayerNone: "Nenhuma",
  toneMix: "Mistura",
  toneReset: "Restaurar",
  toneSlope: "−{v} dB/oitava",
  toneCustom: "personalizado",
  toneSub: "Inclinação de {v} dB/oitava",
  toneHint:
    "0 = branco, 3 = rosa, 6 = marrom. Cada ajuste gera um novo loop em 1–2 s. Só no modo Manual.",
  science: "Ciência",
  history: "Histórico",
  close: "Fechar",
  stPreparing: "Preparando áudio…",
  stError: "Erro",
  stPaused: "Pausado",
  stPlaying: "Reproduzindo",
  stSoftening: "Suavizando…",
  stIdle: "Em espera",
  footer: "100% local · {e} · {p} · {c}",
  profSleep: "sono",
  profPure: "puro",
  profSpeech: "foco-fala",
  stereo: "estéreo",
  mono: "mono",
  // Sounds
  "src.white": "Branco",
  "src.pink": "Rosa",
  "src.brown": "Marrom",
  "src.waves": "Ondas",
  "src.rain": "Chuva",
  "srcSleep.white": "Branco (suave)",
  "sub.white": "Espectro plano · LPF 8 kHz p/ suavizar agudos",
  "sub.pink": "−3 dB/oitava · melhor mascaramento em 63 Hz–2 kHz",
  "sub.brown": "−6 dB/oitava · grave acolhedor · HPF 40 Hz",
  "sub.waves": "Marrom com ondulação lenta e aleatória · loop de 2 min",
  "sub.rain": "Rosa suave + gotas aleatórias · loop de 2 min",
  "focus.speech-mask": "Mascarar fala",
  // Phases
  "sp.idle": "Pronto",
  "sp.masking": "1/3 · Mascarar ruídos",
  "sp.crossfade": "2/3 · Transição sutil (3m)",
  "sp.settle": "2/3 · Reduzir estímulo",
  "sp.settleBrown": "Marrom contínuo",
  "sp.fadeout": "3/3 · Silêncio gradual",
  "sp.completed": "Concluído em silêncio",
  "fp.idle": "Pronto para focar",
  "fp.focus": "Em foco",
  "fp.focusContinuous": "Foco contínuo",
  "fp.fading": "Encerrando bloco…",
  "fp.break": "Pausa silenciosa",
  "fp.awaiting-resume": "Pausa encerrada · toque p/ continuar",
  // History
  historyTitle: "Seu histórico (só neste aparelho)",
  historyEmpty: "Nenhuma sessão registrada ainda.",
  historySince: "Desde {d}",
  historySleep: "{c} de {n} noites terminaram em silêncio ({p}%)",
  historyFocus: "{c} de {n} blocos de foco concluídos ({p}%)",
  historyManual: "{n} sessões",
  historyManual1: "1 sessão",
  historyTime: "{t} no total",
  historyNote:
    "Nada sai do aparelho. Sessões com menos de 1 min que não chegaram ao fim não contam.",
  historyClear: "Limpar histórico",
  historyConfirm: "Apagar todo o histórico local de sessões?",
  hours: "{h} h {m} min",
  minutes: "{m} min",
  underMinute: "< 1 min",
  // Science dialog (HTML)
  scienceTitle: "Ciência &amp; Uso Seguro",
  scienceBody: `<h4>Modo Sono</h4>
<p>A evidência mais consistente para ruído contínuo no sono é o <strong>mascaramento acústico</strong> de picos súbitos (Riedy et al., 2021; Ebben et al., 2021). Como um estudo recente (Basner et al., 2026, <em>SLEEP</em>) indicou que ruído rosa contínuo a noite toda a 50 dBA pode reduzir o sono REM, o padrão de 45 min encerra em silêncio antes do 1º ciclo REM (~70–100 min). Em ambientes muito ruidosos a noite inteira, use 8h ou Manual em volume baixo.</p>
<h4>Modo Foco</h4>
<p>A meta-análise de Nigg et al. (2024, <em>JAACAP</em>) encontrou benefício pequeno (<em>g</em> ≈ 0,25) de ruído branco/rosa em atenção para perfis com desatenção/TDAH; para quem já foca bem no silêncio, ruído pode não ajudar (Sikström &amp; Söderlund, 2007). O espectro <em>Mascarar fala</em> (110 Hz–5 kHz) é inspirado em mascaramento acústico de escritório; pausas programadas ajudam na fadiga e humor (Biwer et al., 2023).</p>
<h4>Ondas e Chuva</h4>
<p>São texturas sintetizadas a partir de ruído filtrado, com loops de 2 min e variações aleatórias para o ouvido não perceber repetição (Agus et al., 2010). Não há evidência de que sejam melhores que ruído contínuo: são preferência pessoal.</p>
<h4>Volume Seguro</h4>
<ul>
<li>No sono: mantenha o menor volume que mascare ruídos (~40–45 dBA no travesseiro; Hugh et al., 2014).</li>
<li>No foco: use o menor volume em que vozes próximas fiquem difíceis de acompanhar — volume alto eleva o estresse (Awada et al., 2022).</li>
</ul>
<p>Todo o áudio é sintetizado 100% localmente no seu aparelho, sem rastreamento nem envio de dados.</p>`,
};

export type MsgKey = keyof typeof pt;

const en: Record<MsgKey, string> = {
  appTitle: "Bruma · Ambient Noise",
  oledTitle: "Dark-room mode (OLED)",
  langTitle: "Mudar para português",
  langBtn: "PT",
  updateAvailable: "New version available",
  update: "Update",
  controls: "Playback controls",
  modeGroup: "Mode",
  modeSleep: "Sleep",
  modeFocus: "Focus",
  modeManual: "Manual",
  play: "Play noise",
  pause: "Pause noise",
  sleepProgram: "Sleep program",
  sleepSteps: "Sleep mode stages",
  step1: "1 · Mask",
  step2: "2 · Soften (3m)",
  step3: "3 · Final fade",
  sleepDuration: "Sleep mode length",
  startSound: "Starting sound",
  sleepHint:
    "Gradual 3 min transition to Brown (−4 dB) and silence over the last 10 min. If you prefer falling asleep to the low rumble, pick Brown or 8h.",
  sleepTitle: "Sleep Mode · {d}",
  sleepSubBrown: "Continuous Brown → gradual fade-out over the last 10 min",
  sleepSub: "{s} → 3m transition → Brown (−4 dB) → Silence",
  done: "Done",
  paused: "paused",
  focusSession: "Focus session",
  focusInterval: "Focus interval",
  focusBlocksLabel: "Completed blocks",
  focusSoundGroup: "Focus sound",
  extend: "+5 min",
  skipBreak: "Skip break",
  breakAlertOn: "Break alert: On",
  breakAlertOff: "Break alert: Off",
  focusHint:
    "Small effect (g ≈ 0.25) around voices or for attention difficulties; if you focus better in silence, compare. Breaks help with fatigue and mood; Brown for focus is personal preference (no RCTs).",
  focusTitle: "Focus · {s}",
  focusSubSpeech: "Inspired by open-office acoustic masking (110 Hz–5 kHz)",
  focusSub: "Steady sound during the block · {p}",
  continuous: "Continuous",
  tapPlay: "Tap Play",
  blocks1: "1 block",
  blocksN: "{n} blocks",
  soundGroup: "Sound type",
  restTimer: "Rest timer",
  timerOff: "Off",
  timerDone: "Finished",
  off: "Off",
  volume: "Volume",
  phoneButtons: "Phone buttons",
  volHintFocus:
    "Use the lowest volume at which nearby voices become hard to follow — loud volume raises stress.",
  volHint:
    "Attenuation relative to system volume · set the main level with the hardware buttons (~40–45 dBA at the pillow).",
  volHintIos: "On iOS, volume is controlled by the device's hardware buttons (~40–45 dBA at the pillow).",
  textureHint:
    "Textures are a matter of taste. To mask sudden noises during sleep, Pink or Brown are steadier.",
  noiseTitle: "{s} noise",
  pureSuffix: "(pure)",
  toneTitle: "Shape the sound",
  toneColor: "Color",
  toneBass: "Bass",
  toneTreble: "Treble",
  toneLayer: "Second layer",
  toneLayerNone: "None",
  toneMix: "Mix",
  toneReset: "Reset",
  toneSlope: "−{v} dB/octave",
  toneCustom: "Custom",
  toneSub: "Slope of {v} dB/octave",
  toneHint:
    "0 = white, 3 = pink, 6 = brown. Each change renders a new loop in 1–2 s. Manual mode only.",
  science: "Science",
  history: "History",
  close: "Close",
  stPreparing: "Preparing audio…",
  stError: "Error",
  stPaused: "Paused",
  stPlaying: "Playing",
  stSoftening: "Softening…",
  stIdle: "Standby",
  footer: "100% local · {e} · {p} · {c}",
  profSleep: "sleep",
  profPure: "pure",
  profSpeech: "focus-speech",
  stereo: "stereo",
  mono: "mono",
  "src.white": "White",
  "src.pink": "Pink",
  "src.brown": "Brown",
  "src.waves": "Waves",
  "src.rain": "Rain",
  "srcSleep.white": "White (soft)",
  "sub.white": "Flat spectrum · 8 kHz LPF to soften highs",
  "sub.pink": "−3 dB/octave · best masking at 63 Hz–2 kHz",
  "sub.brown": "−6 dB/octave · warm low end · 40 Hz HPF",
  "sub.waves": "Brown with slow, random swells · 2 min loop",
  "sub.rain": "Soft pink + random drops · 2 min loop",
  "focus.speech-mask": "Mask speech",
  "sp.idle": "Ready",
  "sp.masking": "1/3 · Masking noises",
  "sp.crossfade": "2/3 · Subtle transition (3m)",
  "sp.settle": "2/3 · Lowering stimulus",
  "sp.settleBrown": "Continuous Brown",
  "sp.fadeout": "3/3 · Gradual silence",
  "sp.completed": "Ended in silence",
  "fp.idle": "Ready to focus",
  "fp.focus": "Focusing",
  "fp.focusContinuous": "Continuous focus",
  "fp.fading": "Ending block…",
  "fp.break": "Silent break",
  "fp.awaiting-resume": "Break over · tap to continue",
  historyTitle: "Your history (this device only)",
  historyEmpty: "No sessions recorded yet.",
  historySince: "Since {d}",
  historySleep: "{c} of {n} nights ended in silence ({p}%)",
  historyFocus: "{c} of {n} focus blocks completed ({p}%)",
  historyManual: "{n} sessions",
  historyManual1: "1 session",
  historyTime: "{t} total",
  historyNote: "Nothing leaves the device. Sessions under 1 min that did not finish are not counted.",
  historyClear: "Clear history",
  historyConfirm: "Delete all local session history?",
  hours: "{h} h {m} min",
  minutes: "{m} min",
  underMinute: "< 1 min",
  scienceTitle: "Science &amp; Safe Use",
  scienceBody: `<h4>Sleep Mode</h4>
<p>The most consistent evidence for continuous noise during sleep is <strong>acoustic masking</strong> of sudden peaks (Riedy et al., 2021; Ebben et al., 2021). Because a recent study (Basner et al., 2026, <em>SLEEP</em>) found that all-night continuous pink noise at 50 dBA can reduce REM sleep, the 45 min default ends in silence before the first REM cycle (~70–100 min). In very noisy rooms all night, use 8h or Manual at low volume.</p>
<h4>Focus Mode</h4>
<p>The meta-analysis by Nigg et al. (2024, <em>JAACAP</em>) found a small benefit (<em>g</em> ≈ 0.25) of white/pink noise on attention for inattentive/ADHD profiles; if you already focus well in silence, noise may not help (Sikström &amp; Söderlund, 2007). The <em>Mask speech</em> spectrum (110 Hz–5 kHz) is inspired by open-office acoustic masking; scheduled breaks help with fatigue and mood (Biwer et al., 2023).</p>
<h4>Waves and Rain</h4>
<p>These textures are synthesized from filtered noise, with 2 min loops and random variation so the ear does not pick up repetition (Agus et al., 2010). There is no evidence they beat continuous noise: they are personal preference.</p>
<h4>Safe Volume</h4>
<ul>
<li>Sleep: keep the lowest volume that masks noises (~40–45 dBA at the pillow; Hugh et al., 2014).</li>
<li>Focus: use the lowest volume at which nearby voices become hard to follow — loud volume raises stress (Awada et al., 2022).</li>
</ul>
<p>All audio is synthesized 100% locally on your device, with no tracking or data upload.</p>`,
};

/** Exported for consistency tests (same keys and placeholders in every locale). */
export const MESSAGES: Record<Locale, Record<MsgKey, string>> = { pt, en };

/** Translates a key, replacing `{name}` placeholders. */
export function t(locale: Locale, key: MsgKey, vars?: Record<string, string | number>): string {
  let s = MESSAGES[locale][key];
  if (vars) for (const k in vars) s = s.replace(`{${k}}`, String(vars[k]));
  return s;
}

export function soundLabel(locale: Locale, source: SoundSource): string {
  return t(locale, `src.${source}`);
}

export function focusSoundLabel(locale: Locale, sound: FocusSoundOption): string {
  return sound === "speech-mask" ? t(locale, "focus.speech-mask") : soundLabel(locale, sound);
}

export function sleepPhaseLabel(locale: Locale, phase: SleepProgramPhase, brownStart: boolean): string {
  return phase === "settle" && brownStart ? t(locale, "sp.settleBrown") : t(locale, `sp.${phase}`);
}

export function focusPhaseLabel(locale: Locale, phase: FocusPhase, continuous: boolean): string {
  if (phase === "focus") return t(locale, continuous ? "fp.focusContinuous" : "fp.focus");
  return t(locale, `fp.${phase}`);
}

/** Lock-screen title: "Ruído Rosa" / "Pink noise", but textures stand alone ("Chuva" / "Rain"). */
export function mediaTitle(locale: Locale, source: SoundSource): string {
  const label = soundLabel(locale, source);
  return source === "waves" || source === "rain" ? label : t(locale, "noiseTitle", { s: label });
}

export function formatDuration(locale: Locale, totalSec: number): string {
  if (totalSec > 0 && totalSec < 60) return t(locale, "underMinute");
  const mins = Math.round(totalSec / 60);
  return mins >= 60
    ? t(locale, "hours", { h: Math.floor(mins / 60), m: mins % 60 })
    : t(locale, "minutes", { m: mins });
}
