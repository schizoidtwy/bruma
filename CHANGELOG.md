# Changelog — Bruma

## [Unreleased]

### Fixed
- **Audible gap at every loop restart on iPhone (Safari / iOS PWA)**: `<audio loop>` on WebKit stops and restarts the file, so Sleep, Manual and Focus dropped out every 30–60 s. `HtmlAudioEngine` no longer uses the native loop: loops are rendered with a 6 s equal-power fade-in/out (`relayFadeSec`, WAV only; `loopPcm` unchanged) and a pre-staged second `<audio>` starts 6 s before the first ends, so the overlapping (uncorrelated) head and tail keep constant power; a 1 s late start dips < 1 dB. All pool elements are unlocked inside the user's tap (`prime()`, silent WAV) so background relays are allowed; if a relay is refused the engine falls back to the native loop instead of going silent. Desktop (`WebAudioEngine`) is unchanged.

## [1.0.0] — 2026-12-07
First stable release: textures, English UI, local history, continuous color / bass-treble / two-layer mixer, PWA shortcuts, and the controller split with enforced layer rules.

### Added (textures, i18n, history)
- **Procedural Waves & Rain textures** (Manual mode): zero audio files, 120 s randomized loops at 32 kHz (Agus 2010 repetition guard), seamless by construction (periodic modulation, wrapped drops, circular filtering). Rain tuned to ~17 dB crest so drops never startle. In-app hint + Science section state they are preference, not evidence-based.
- **English UI** (`src/ui/i18n.ts`): pt-BR / en dictionary with header toggle, auto-detected from the browser, persisted; localized lock-screen title, `<html lang>` and document title. Debug panel stays untranslated.
- **Local History dialog**: lifetime per-mode totals (e.g. "7 of 9 nights ended in silence"), listening time, "since" date, and a Clear button. Device-only (`bruma.totals.v1`), seeded from the existing ring buffer on upgrade; sessions < 1 min that did not finish are ignored.

### Added (shape the sound, shortcuts)
- **Continuous color** (Manual mode, "Shape the sound" card): spectral tilt 0–6 dB/octave (white → pink → brown) via a 7-section matched-z pole/zero cascade (5 Hz–20 kHz, ~±0.01 dB ripple); 0/3/6 snap back to the tuned preset generators. Sleep HPF/LPF/trim interpolated between presets.
- **Bass / treble**: RBJ shelves at 150 Hz / 4 kHz, ±6 dB, baked into the loop (also on textures, circularly).
- **Two-layer mixer**: optional second sound (e.g. Brown + Rain) with an equal-power mix slider; each layer keeps its calibrated loudness, textures force a common 32 kHz / 120 s loop. Rendered once in the worker — no playback CPU.
- **PWA shortcuts + deep links**: long-press the icon for "Dormir 45 min", "Dormir 8 h", "Foco 25/5", "Chuva"; same intents via `?mode=sleep&min=45`, `?mode=focus&preset=25-5`, `?mode=manual&sound=rain`. They preselect only (browsers block autoplay) and are stripped from the address bar.

### Changed
- Main-thread DSP fallback is now lazy-loaded; the synthesis engine no longer ships twice (main bundle −3.4 KB gzip). Presets/constants moved to the DSP-free `src/core/dsp/presets.ts`.
- Bundle budget raised from 40 to 45 KB gzip (CI gate and AGENTS.md) to fit the English dictionary, Science text in both languages and the texture DSP.
- Bundle budget raised again from 45 to 50 KB gzip for the tone card, mixer and shortcuts (~42 KB is downloaded at startup; the rest is the worker and the lazy no-Worker fallback).

### Fixed
- **WebAudio Modo Sono could fail to start** with `NotSupportedError: setValueAtTime(...) overlaps setValueCurveAtTime(...)` when float rounding placed the settle/fade event an ulp before the crossfade curve end (reproduced with short programs started over Manual playback). Later events are now clamped 0.1 ms past each curve.

### Changed
- **Controller split:** `BrumaController` (`src/app.ts`, 1362 → ~810 lines) is now a facade; Manual, Focus and Sleep Program logic moved to browser-free runners in `src/controller/` behind a narrow `ModeContext` port. Public API and behavior unchanged (locked by new regression tests run against both old and new code).
- **Single-source version:** `package.json` feeds `__APP_VERSION__` (`src/version.ts`) and the Service Worker cache name (`bruma-shell-<version>-<build hash>`), fixing the `beta.1` / `beta.2` drift.

### Added
- `tests/architecture.test.ts`: executable layer rules (import graph, no runtime npm deps, no browser globals in `core/`/`controller/`, no `AudioWorklet`).
- Service Worker now precaches hashed JS/CSS/worker assets on install (offline-ready from the first secure visit).
- 8 controller regression tests (manual timer, sleep pause/resume, full phase walk, engine natural end, external-pause telemetry, stop).

## [1.0.0-beta.1] — 2026-12-02
First public beta ready for daily mobile and desktop use on GitHub Pages (HTTPS PWA).

### Added
- **OS External Audio Interruption Sync:** `HtmlAudioEngine` and `WebAudioEngine` propagate external OS pauses (Bluetooth headphone disconnect, phone calls, alarms) back to `BrumaController` so UI state and active Sleep/Focus timers never drift out of sync.
- **Native PNG PWA Icons (`180×180`, `192×192`, `512×512`, `maskable-512`):** Generated cleanly via zero-dep `scripts/generate-icons.mjs` for crisp iOS Home Screen & Android installation.
- **Controlled Service Worker Update Flow:** Discreet *"Nova versão disponível · Atualizar"* banner wired to `SKIP_WAITING` so installed PWAs update cleanly without stale cache traps.
- **OLED / Dark-Room Mode (`#000000`):** Header `OLED` toggle reducing display brightness/contrast for zero-glare bedside use at night.
- **In-App "Ciência & Uso Seguro" Dialog:** Accessible native `<dialog>` summarizing Sleep & Focus peer-reviewed evidence and safe volume guidance.
- **Session Audit History (Last 5 Sessions):** Persisted local ring buffer (`src/core/telemetry/sessionHistory.ts`) included in `window.__BRUMA_DEBUG__.getSnapshot().sessionHistory`.
- **Optional End-of-Break Alert (Focus Mode):** Opt-in Notification + gentle 528 Hz soft chime when a silent Focus break finishes.
- **Controller Integration Tests & CI Size Budget:** Added `tests/controller.test.ts` and automated `< 40 KB gzip` app-code gate in GitHub Actions.

## [0.4.0] — 2026-12-02
- Added evidence-based **Modo Foco** (`Mascarar fala` 110 Hz–5 kHz, `25/5`, `50/10`, `Contínuo`, `+5 min` extension, wait-for-tap resume, `docs/FOCUS_SCIENCE.md`).

## [0.3.0] — 2026-12-02
- Added true **3-minute sample-by-sample crossfade bridge WAV** (`generateCrossfadeBridgeWav`) + `-4 dB` baked PCM for iOS, **8-hour (`8h`)** preset, Brown start option in Modo Sono, reliable HTTP mobile JSON copy/download/view, and GitHub Pages auto-deploy workflow.

## [0.2.0] — 2026-12-02
- Added evidence-based **Sleep DSP Profile** (Butterworth HPF 30/40 Hz, LPF 8/13 kHz, perceptual trims) and 3-stage **Modo Sono** (`docs/SLEEP_SCIENCE.md`).

## [0.1.0] — 2026-12-02
- Initial minimalist TypeScript PWA with White/Pink/Brown Web Worker DSP, BS.1770 K-weighting, dual engines (`HtmlAudioEngine` + `WebAudioEngine`), wall-clock sleep timer, Debug Telemetry Drawer (`window.__BRUMA_DEBUG__`), and agent-first documentation.
