# Project Map — File-by-File Inventory & Modification Recipes

> Every file in Bruma, its exact responsibility, public exports, contracts, and invariants. An AI agent can navigate, plan edits, and verify contracts using this map alone.

---

## 1. Root & Configuration Files

| Path | Responsibility |
| :--- | :--- |
| `package.json` | Zero runtime deps. Dev deps: `typescript`, `vite`, `vitest`. Scripts: `dev`, `build`, `preview`, `typecheck`, `test`, `size`. |
| `tsconfig.json` | Strict TypeScript (`strict`, `noUnusedLocals`, `noUnusedParameters`, `noUncheckedIndexedAccess`, `noEmit`). |
| `vite.config.ts` | LAN-bound dev (`:5173`) & preview (`:4173`), ES worker format, `esbuild` minification, zero chunk bloat, `define.__APP_VERSION__` + `bruma-sw-version` plugin. |
| `vitest.config.ts` | Node test environment (`tests/**/*.test.ts`), globals enabled, same `__APP_VERSION__` define. |
| `scripts/vite-plugin-bruma-version.mjs` | `readAppVersion()` (from `package.json`) and the build-only plugin that rewrites `dist/sw.js` placeholders `__BRUMA_BUILD_ID__` / `/*__BRUMA_ASSETS__*/`. |
| `index.html` | Minimalist semantic shell, PWA manifest link, theme-color, inline SVG favicon, `<div id="app">`. |
| `public/manifest.webmanifest` | PWA manifest (`display: standalone`, dark minimalist theme `#0d1015`, SVG/PNG icons). |
| `public/sw.js` | Lightweight offline-first cache Service Worker (network-first for HTML, cache-first for immutable assets, versioned cache cleanup). Cache name and hashed-asset precache list are injected at build time — never hand-edit a version here. Registered ONLY in secure contexts. |
| `public/icons/icon.svg` | Minimalist vector app icon used for favicon, PWA manifest, and Media Session artwork. |
| `scripts/check-bundle-size.mjs` | Computes raw and gzipped KB for every file in `dist/`. |
| `AGENTS.md` | Top-level AI agent operating manual & non-negotiable invariants. |

---

## 2. `src/core/` — Pure TypeScript Domain (Zero Browser/DOM Imports)

### `src/core/types.ts`
Canonical domain types shared across all layers:
- `NoiseColor = "white" | "pink" | "brown"`
- `EnginePreference = "auto" | "html-audio" | "web-audio"`
- `ActiveEngineKind = "html-audio" | "web-audio"`
- `PlaybackStatus = "idle" | "generating" | "playing" | "paused" | "fading" | "error"`
- `TimerPhase = "idle" | "running" | "paused" | "fading" | "completed"`
- `ChannelMode = 1 | 2` (mono vs decorrelated stereo)
- `NoisePresetSpec`: `{ color, label, subtitle, defaultDurationSec, seed, targetLufs }`
- `DspBufferStats`: `{ color, sampleRate, channels, durationSec, frameCount, generationMs, byteLength, dcOffset, rmsDb, peakDbfs, kWeightedLufs, appliedGainDb, seamDeltaMax, internalDeltaP99 }`
- `GeneratedNoiseAsset`: `{ color, sampleRate, channels, loopDurationSec, fadeDurationSec, loopWav: ArrayBuffer, fadeWav: ArrayBuffer, loopPcm: Int16Array, stats: DspBufferStats }`
- `TimerSnapshot`: `{ phase, durationMs, remainingMs, fadeOutMs, endAtMs, lastTickAtMs, tickCount, lastDriftMs, maxDriftMs }`
- `AppState`: `{ color, status, volume, channels, enginePreference, activeEngine, timer, debugEnabled, errorMessage, generatedCacheKeys }`
- `TelemetryEvent`: `{ id, ts, monoMs, category, name, data? }`
- `DebugSnapshot`: Full structured telemetry payload returned by `window.__BRUMA_DEBUG__.getSnapshot()`.

### `src/core/dsp/prng.ts`
- **Exports:** `createPrng(seed: number): () => number` (Mulberry32 / xoshiro128** deterministic uniform PRNG in `[-1, 1)`), `deriveChannelSeed(baseSeed: number, channelIndex: number): number`.
- **Invariant:** Identical seed produces bit-identical buffers across all platforms (enables golden unit tests).

### `src/core/dsp/kWeighting.ts`
- **Exports:**
  - `measureKWeightedLufs(channels: Float32Array[], sampleRate: number): number` — Two-stage ITU-R BS.1770-4 biquad filter (Stage 1 pre-filter high-shelf +4 dB @ ~1681 Hz; Stage 2 RLB high-pass @ ~38 Hz) computed dynamically for any `sampleRate` (44.1 kHz, 48 kHz, etc.) using bilinear transform coefficients.
  - `computePeakAndRms(channels: Float32Array[]): { peak: number; peakDbfs: number; rms: number; rmsDb: number; dcOffset: number }`
  - `computeSeamMetrics(channels: Float32Array[]): { seamDeltaMax: number; internalDeltaP99: number }` — Quantifies sample-to-sample jump across the loop wrap boundary (`buf[0] - buf[N-1]`) vs 99th-percentile internal sample deltas.
- **Invariant:** No clipping, pure floating-point math, exact BS.1770 K-weighting curves.

### `src/core/dsp/presets.ts`
- **Exports:** `NOISE_PRESETS: Record<SoundSource, NoisePresetSpec>` (White 30s, Pink 30s, Brown 60s @ 48 kHz; Waves/Rain 120s @ 32 kHz; all `-22 LUFS` + trims), `isTexture()`, `presetSampleRate()`, `DEFAULT_SAMPLE_RATE`, `DEFAULT_TARGET_LUFS`, `PEAK_CEILING_*`, `FOCUS_SPEECH_*`, `TEXTURE_LOOP_SEC`, `TEXTURE_SAMPLE_RATE`, `DEFAULT_FADE_OUT_SEC`; tone helpers `COLOR_TILT_DB_PER_OCT`, `NEUTRAL_TONE`, `isNeutralTone`, `shapeKey` (cache-key fragment, `""` when neutral), `sanitizeTone`, `sanitizeLayer`, shelf/loop constants.
- **Invariant:** NO DSP code here. It is the only DSP module the main thread imports statically (UI, cache keys, media session); `noiseGenerator.ts` / `generateAsset.ts` re-export these for compatibility.

### `src/core/dsp/filters.ts`
- **Exports:** `createButterworth2ndOrder`, `processBiquad`, `foldSeamlessLoop`, `removeDcOffset`, `filterCircular` (seam-safe filtering of a finished loop), `rms`, `createShelf` (RBJ low/high shelf), `createTiltCascade` / `processTilt` (continuous 0–6 dB/oct tilt).

### `src/core/dsp/textures.ts`
- **Exports:** `renderTextureChannel(kind, ctx)`, `buildWaveEnvelope`, `buildSwell`, `RAIN_TUNING`. See [DSP_AND_MOBILE_AUDIO.md §1.F](./DSP_AND_MOBILE_AUDIO.md).

### `src/core/dsp/noiseGenerator.ts`
- **Exports:**
  - Re-exports of `presets.ts` (`NOISE_PRESETS`, constants).
  - `generateNoiseChannels(options: GenerateNoiseOptions): { channels: Float32Array[]; stats: DspBufferStats }`
  - `generateFadeOutChannels(loopChannels: Float32Array[], fadeDurationSec: number, sampleRate: number): Float32Array[]`
  - `floatToInt16Interleaved(channels: Float32Array[]): Int16Array`
- **Pipeline:**
  1. Warm-up filter for `1.5s` (discarded) to eliminate start transients/DC ramp.
  2. Generate `N + F` frames (`F = 150 ms` crossfade overlap) per channel with decorrelated channel seeds.
     - **White:** Uniform PRNG in `[-1, 1)`.
     - **Pink:** Paul Kellet 7-stage economy/accurate IIR filter (`b0..b6`).
     - **Brown:** Leaky integrator (`y = (y + 0.02 * x) / 1.02`) followed by 1-pole DC-blocking HPF (`fc ≈ 15 Hz`, `R = exp(-2π·fc/fs)`).
  3. Apply equal-power (`cos`/`sin`) crossfade folding tail `[N .. N+F)` into head `[0 .. F)` -> output length `N`.
  4. Subtract per-channel DC mean (`|mean| < 1e-6`).
  5. Measure K-weighted integrated loudness (`LUFS`) and compute linear gain to hit `targetLufs` (`-22 LUFS`).
  6. Enforce peak ceiling `<= -1.0 dBFS` (`0.89125`) via pure linear attenuation if needed (never hard/soft-clip!).

### `src/core/dsp/wavEncoder.ts`
- **Exports:** `encodePcm16ToWav(pcmInterleaved: Int16Array, sampleRate: number, channels: number): ArrayBuffer`, `parseWavHeader(buffer: ArrayBuffer): WavHeaderInfo`.
- **Invariant:** Standard 44-byte RIFF/WAVE PCM16 little-endian header; exact byte length `44 + pcmInterleaved.byteLength`.

### `src/core/dsp/generateAsset.ts`
- **Exports:** `generateNoiseAsset(options: GenerateAssetOptions): GeneratedNoiseAsset` — Orchestrates `generateNoiseChannels` -> `generateFadeOutChannels` -> `floatToInt16Interleaved` -> `encodePcm16ToWav` for both loop and fade-tail WAVs, returning transferable `ArrayBuffer`s + full `DspBufferStats`.

### `src/core/sleep/sleepProgram.ts`
- **Exports:** `SLEEP_PROGRAM_PRESETS_MIN` (`[30, 45, 60, 90]`), `DEFAULT_SLEEP_PROGRAM_MIN` (`45`), `SETTLE_GAIN_DB` (`-4`), `FADE_FLOOR_DB` (`-50`), `buildSleepProgramSchedule(totalMs, startColor)`, `evaluateFadeOutEnvelope(progress, fadeDurationMs)`, `evaluateSleepProgram(schedule, elapsedMs)`, `createIdleSleepProgramSnapshot()`.
- **Invariant:** Phase 1 scales in absolute minutes (`15m` for `30m` preset, `20m` for `45m+`); Phase 2 uses a `120s` equal-power crossfade to Brown at `-4 dB`; Phase 3 fades linearly in dB (`0 -> -50 dB` + 10s linear tail to `0`) ending in silence before the first REM period.

### `src/core/focus/focusSession.ts`
- **Exports:** `FOCUS_PRESETS` (`25-5`, `50-10`, `continuous`), `FOCUS_FADE_OUT_MS` (`6000`), `FOCUS_EXTEND_MS` (`300000`), `FocusSession`, `createIdleFocusSessionSnapshot()`.
- **Invariant:** Wall-clock driven focus/break state machine (`idle -> focus -> fading -> break -> awaiting-resume`) with `+5 min` extension, wait-for-tap resumption, and steady spectrum throughout each block.

### `src/core/timer/sleepTimer.ts`
- **Exports:** `SleepTimer`, `Clock` interface (`{ now(): number }`).
- **Methods:** `start(durationMs, fadeOutMs)`, `pause()`, `resume()`, `clear()`, `evaluate(now?)`, `getSnapshot()`.
- **Invariant:** Wall-clock driven (`endAtMs = clock.now() + durationMs`). Tracks tick count, `lastDriftMs`, and `maxDriftMs` so background throttling is visible in telemetry.

### `src/core/state/store.ts`
- **Exports:** `AppStore`, `createInitialState()`.
- **Responsibility:** Tiny (~50 LOC) immutable-snapshot reactive store with `getState()`, `patch(partial)`, `subscribe(listener)`.

### `src/core/state/launchParams.ts`
- **Exports:** `parseLaunchParams(search)` → `LaunchIntent | null`, `LAUNCH_PARAM_KEYS`.
- **Responsibility:** PWA shortcuts / deep links (`?mode=sleep&min=45`, `?mode=focus&preset=25-5`, `?mode=manual&sound=rain`). Invalid options are dropped, unknown modes ignored. `app.ts` applies the intent at construction (preselect only, never autoplay) and strips the keys with `history.replaceState`. Shortcuts live in `public/manifest.webmanifest`.

### `src/core/telemetry/sessionStats.ts`
- **Exports:** `createEmptySessionTotals`, `addSessionToTotals` (pure, immutable), `buildTotalsFromRecords` (upgrade seeding), `sanitizeSessionTotals` (corrupt storage → zeros), `completionRate`, `MIN_COUNTED_SESSION_SEC` (`60`; shorter non-completed sessions are ignored).
- **Responsibility:** Lifetime per-mode totals (`sessions`, `completed`, `totalSec`) behind the local History dialog, independent of the 5-record debug ring buffer. Persisted in `localStorage["bruma.totals.v1"]`.

### `src/core/telemetry/collector.ts`
- **Exports:** `TelemetryCollector`.
- **Responsibility:** Fixed-capacity ring buffer (default `250` events) storing categorized timestamped events (`lifecycle`, `dsp`, `audio`, `timer`, `platform`, `ui`, `error`), counters (e.g., `loopSwaps`, `audioErrors`, `visibilityHiddenCount`, `workerGenerations`), and helper to assemble `DebugSnapshot`.

---

## 3. `src/workers/` — Off-Thread Synthesis

### `src/workers/noise.worker.ts`
- **Protocol:**
  - Incoming: `{ requestId: number; options: GenerateAssetOptions }`
  - Outgoing (success): `{ requestId: number; ok: true; asset: GeneratedNoiseAsset }` with Transferable list `[loopWav, fadeWav, loopPcm.buffer]` (zero-copy!).
  - Outgoing (error): `{ requestId: number; ok: false; error: string }`
- **Client wrapper:** `src/workers/noiseWorkerClient.ts` — Promise-based client with fallback to direct in-thread execution if `Worker` is unavailable, plus automatic LRU cache per `(color, channels, sampleRate, fadeDurationSec)`.

---

## 4. `src/audio/` — Playback Engine Adapters

### `src/audio/AudioEnginePort.ts`
- **Exports:** `AudioEnginePort` interface, `EngineDiagnostics` type, `EngineCallbacks` type.
- **Port methods:** `readonly kind: ActiveEngineKind`, `loadAsset(asset)`, `play()`, `pause()`, `stop()`, `setVolume(0..1)`, `startFadeOut(remainingMs)`, `getDiagnostics()`, `dispose()`.

### `src/audio/HtmlAudioEngine.ts`
- **Responsibility:** Mobile/iOS lock-screen-safe engine using a **pool of three long-lived `<audio>` elements** fed by `URL.createObjectURL(new Blob([loopWav], { type: "audio/wav" }))`. Loops are **relayed**, never `el.loop` (WebKit restarts a looping element with an audible gap): assets requested with `relayFadeSec` (`HTML_RELAY_FADE_SEC = 6`) carry equal-power fades in `loopWav`, and a pre-staged partner element starts that much before the lead ends. See [DSP_AND_MOBILE_AUDIO.md §2](./DSP_AND_MOBILE_AUDIO.md).
- **Critical invariants:**
  - NEVER touches `AudioContext.createMediaElementSource()`.
  - `prime()` must run synchronously inside the user's tap (`BrumaController.play()` does it before any await): it unlocks every pool element for later background `play()` on iOS.
  - A refused relay falls back to the native loop (gap, never silence) and logs `html_audio.relay_failed`.
  - Revokes previous Blob URLs cleanly on every asset swap (`URL.revokeObjectURL`) to prevent memory leaks.
  - Emits `onHeartbeat` on `<audio>` `timeupdate` (~4 Hz even with locked screen).
  - On `startFadeOut(remainingMs)`: sets `audio.loop = false`, swaps `src` to `fadeWav` Blob URL (seeking into the tail if `remainingMs < fadeDurationSec * 1000` so fade ends right on schedule!), and plays cleanly.
  - Detects read-only iOS volume (`audio.volume` ignored by iOS hardware volume) and reports `volumeControllable` in diagnostics.

### `src/audio/WebAudioEngine.ts`
- **Responsibility:** Desktop gapless engine using `AudioContext` + `AudioBufferSourceNode` (`loop = true`) + `GainNode`.
- **Capabilities:** Sample-accurate gapless loop, smooth 60 ms `GainNode` crossfade/anti-click ramp on start/stop/volume change, smooth `linearRampToValueAtTime` fade-out, exposes `audioContextState`, `sampleRate`, `baseLatency`, `outputLatency`, `currentTime` in diagnostics.

### `src/audio/AudioEngineFactory.ts`
- **Exports:** `detectPlatformAudioProfile()`, `resolveEngineKind(preference)`, `createAudioEngine(kind, callbacks, telemetry)`.
- **Auto rule:** `"auto"` selects `"html-audio"` on iOS & Android mobile browsers (lock-screen survival + OS media notification) and `"web-audio"` on desktop browsers (sample-accurate gapless + `GainNode` ramps). Overrideable anytime via Debug Mode or preference!

---

## 5. `src/platform/` — Browser Platform Adapters

| File | Exports & Purpose |
| :--- | :--- |
| `mediaSession.ts` | `MediaSessionAdapter` — Sets lock-screen metadata (`title`, `artist: "Bruma"`, SVG artwork), updates `playbackState`, wires `play`/`pause`/`stop` OS actions directly to `BrumaController`. |
| `audioSession.ts` | `configureAudioSession(telemetry)` — Feature-detects iOS 17+ `navigator.audioSession` and sets `type = "playback"` (plays reliably through mute switch). |
| `visibility.ts` | `VisibilityAdapter` — Subscribes to `document.visibilitychange` and `window.pagehide` to force immediate timer evaluation & log background transitions. |
| `serviceWorker.ts` | `registerServiceWorker(telemetry)` — Registers `/sw.js` **only** when `window.isSecureContext && "serviceWorker" in navigator`. Reports exact status (`registered`, `unsupported`, `insecure-context`, `error`) to telemetry. |
| `storage.ts` | `loadPreferences()`, `savePreferences()` — Safe `localStorage` persistence for color, volume, channels, engine preference, and debug toggle. |

---

## 6. `src/ui/`, `src/debug/`, `src/app.ts`

| File | Responsibility |
| :--- | :--- |
| `src/debug/debugBridge.ts` | Attaches `window.__BRUMA_DEBUG__` (`getSnapshot`, `exportJson`, `getEvents`, `clearEvents`, `setEngine`, `setChannels`, `triggerTimer`, `togglePanel`). |
| `src/ui/styles.css` | Ultra-minimalist dark calm theme, zero external fonts, fluid mobile touch targets (>= 48 px), safe-area insets (`env(safe-area-inset-*)`), crisp monospace Debug Drawer. |
| `src/ui/AppView.ts` | Single thin DOM renderer bound to `AppStore` (5 sound pills incl. Waves/Rain, Play/Pause orb, volume, timers, PT/EN toggle, Science + History dialogs, `DBG` panel). Rebuilds its static DOM when `state.locale` changes. All user-facing text comes from `i18n.ts` (debug panel stays untranslated). |
| `src/ui/i18n.ts` | `pt`/`en` dictionary (`MESSAGES`), `t(locale, key, vars)`, label helpers by id (`soundLabel`, `sleepPhaseLabel`, `focusPhaseLabel`, `mediaTitle`, `formatDuration`). Same keys and `{placeholders}` in both locales (tested). |
| `src/app.ts` | `BrumaController` facade & composition root: engine/worker/platform wiring, persistence, session audit, public intents, mode dispatch + fallback 1s interval when visible. |
| `src/version.ts` | `APP_VERSION` from the build-time `__APP_VERSION__` define (`0.0.0-dev` fallback). |
| `src/controller/ports.ts` | `ModeContext`, `NoiseGeneratorClientPort`, `MediaSessionPort`, `TickSource` — the browser-free seam handed to mode runners. |
| `src/controller/ManualRunner.ts` | Manual loop + wall-clock `SleepTimer` (start/pause/resume/fade/clear, hot color switch). |
| `src/controller/FocusRunner.ts` | Modo Foco orchestration over `FocusSession` (presets, sound, `+5 min`, skip break, break alert hook). |
| `src/controller/SleepProgramRunner.ts` | Modo Sono orchestration: asset/bridge generation, elapsed-time bookkeeping, phase transitions, completion. |
| `src/main.ts` | Bootstraps `BrumaController` and mounts `AppView` on `#app`. |

---

## 7. Common Modification Recipes for Future Agents

- **Add a new playback mode:** literal in `PlaybackMode` → `src/controller/XRunner.ts` using only `ModeContext` → dispatch in `play()`, `pauseActiveMode()`, `stop()`, `evaluateActiveTimers()` (`src/app.ts`) → integration test in `tests/controller.test.ts`. `tests/architecture.test.ts` keeps the runner browser-free.
- **Release a new version:** bump `version` in `package.json` only (+ `CHANGELOG.md`); app, telemetry and Service Worker cache follow automatically.

- **Add a 4th noise color (e.g., Green / Violet):**
  1. Add literal to `NoiseColor` in `src/core/types.ts`.
  2. Add preset in `src/core/dsp/presets.ts` and filter math in `src/core/dsp/noiseGenerator.ts`.
  3. Add unit test assertions in `tests/dsp.test.ts`.
  4. Add `src.<id>` / `sub.<id>` labels (pt + en) in `src/ui/i18n.ts` and the id in `SOURCES` (`src/ui/AppView.ts`); accept it in `storage.ts`.
- **Add a texture:** literal in `TextureId`, preset in `presets.ts` (`sampleRate: TEXTURE_SAMPLE_RATE`, `defaultDurationSec >= 120`), renderer in `textures.ts` (must stay periodic over `N`: folded beds, integer-cycle modulation, wrapped events, `filterCircular`), labels in `i18n.ts`, tests in `tests/textures.test.ts` (seam, loudness, crest).
- **Add a UI string:** add the key to BOTH `pt` and `en` in `src/ui/i18n.ts` (the type makes `en` incomplete a compile error; tests check placeholders).
- **Add a native Capacitor engine:**
  1. Create `src/audio/CapacitorAudioEngine.ts` implementing `AudioEnginePort`.
  2. Register it in `src/audio/AudioEngineFactory.ts`.
  3. Zero changes needed in `src/core/`, `src/workers/`, or `src/ui/`.
- **Add a new debug metric:**
  1. Extend `DebugSnapshot` / `EngineDiagnostics` in `src/core/types.ts`.
  2. Populate in `TelemetryCollector.buildSnapshot()` or the engine's `getDiagnostics()`.
  3. Update `docs/DEBUG_TELEMETRY.md`.
