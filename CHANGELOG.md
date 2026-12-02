# Changelog — Bruma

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
