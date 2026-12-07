# AGENTS.md — Bruma AI Agent Onboarding & Operating Manual

> **Goal:** Any AI agent reading this file + `docs/` should understand **100% of Bruma's architecture, contracts, invariants, DSP math, mobile lock-screen behavior, and debug telemetry** without needing to read source code first.

## 1. What Bruma Is
**Bruma** is an ultra-lightweight, zero-bloat, 100% client-side **TypeScript PWA** (UI in **pt-BR / en**) that generates **White**, **Pink**, and **Brown** noise plus procedural **Waves** / **Rain** textures (Manual mode) with an evidence-based **Auto Sleep Mode (`Modo Sono`)**, background-safe **sleep timer**, and rich **debug telemetry**.
- **Server role:** Static file hosting only (initially on home LAN via `vite --host` or any static web server). Zero backend audio processing.
- **Zero runtime dependencies:** Vanilla TypeScript + Vite + Vitest. No React, no CSS framework, no audio libraries.
- **Target bundle budget:** `< 45 KB` gzipped app code (enforced in CI via `npm run size -- --max-gzip-kb 45`). Verify anytime with `npm run build && npm run size -- --max-gzip-kb 45`.

## 2. Quick Command Reference
> **Windows note:** If PowerShell blocks `npm.ps1`, run `npm.cmd` instead of `npm`.

| Command | Purpose |
| :--- | :--- |
| `npm run dev` | Start Vite dev server bound to LAN (`0.0.0.0:5173`) |
| `npm run build` | TypeScript strict check (`tsc --noEmit`) + production build (`dist/`) |
| `npm run preview` | Preview production `dist/` bound to LAN (`0.0.0.0:4173`) |
| `npm run typecheck` | Strict TypeScript validation only |
| `npm test` | Run all Vitest tests (DSP, loudness, seams, WAV, timer, store, telemetry, controller/mode runners, **architecture layer rules**) |
| `npm run size` | Print raw and gzipped byte size of every file in `dist/` |

## 3. Architecture at a Glance (Hexagonal / Portable)
Read [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for full Mermaid diagrams and [docs/PROJECT_MAP.md](./docs/PROJECT_MAP.md) for every file/symbol.

```text
src/
├── core/        # 100% PURE TypeScript (ZERO DOM / WebAudio / Browser imports!)
│   ├── types.ts             # Canonical domain types & contracts
│   ├── dsp/                 # presets.ts (no DSP), PRNG, filters, White/Pink/Brown + Waves/Rain textures, BS.1770 K-weighting, WAV encoder
│   ├── timer/               # Wall-clock SleepTimer state machine (injected Clock, drift tracking, fade-out phase)
│   ├── state/               # Tiny reactive AppStore (~50 LOC) + state transitions
│   └── telemetry/           # Ring-buffer TelemetryCollector, snapshot builder, session ring + lifetime totals (History)
├── workers/     # Off-thread PCM + WAV generation Web Worker (Transferable ArrayBuffer, zero-copy)
├── audio/       # Playback adapters behind AudioEnginePort:
│   ├── AudioEnginePort.ts   # Portability seam (HTMLAudio, WebAudio, future Capacitor AVAudioPlayer/ExoPlayer)
│   ├── HtmlAudioEngine.ts   # Primary mobile/iOS lock-screen-safe engine (<audio src="blob:wav" loop> + fade-tail WAV swap)
│   ├── WebAudioEngine.ts    # Desktop gapless AudioBufferSourceNode + GainNode smooth ramps/crossfades
│   └── AudioEngineFactory.ts# Auto-selection ("auto" | "html-audio" | "web-audio")
├── platform/    # Browser integration adapters (MediaSession, AudioSession iOS 17+, Visibility, SW, LocalStorage)
├── debug/       # Global `window.__BRUMA_DEBUG__` API for humans and AI agents
├── ui/          # Minimalist mobile-first DOM renderer, pt/en dictionary (i18n.ts), History/Science dialogs, Debug overlay
├── controller/  # Browser-free mode runners (Manual / Focus / SleepProgram) behind a narrow ModeContext port
├── app.ts       # BrumaController facade + composition root wiring core + worker + engine + platform + UI + debug
├── version.ts   # APP_VERSION injected from package.json at build/test time
└── main.ts      # Entry point
```

## 4. Non-Negotiable Invariants
1. **`src/core/` MUST NEVER import DOM, `window`, `document`, `AudioContext`, or browser globals.** All unit tests run in Node (`vitest` `environment: "node"`). Keeping `core/` pure guarantees future Capacitor/Tauri portability.
2. **NO `AudioWorklet`:** Deliberately excluded — `AudioWorklet` consumes continuous CPU/battery and is `undefined` on plain HTTP LAN origins (`http://192.168.x.x`). All noise is pre-generated off-thread in a Web Worker into seamless PCM/WAV buffers (~20–60 ms once, ~0% steady-state CPU).
3. **NEVER route `HtmlAudioEngine`'s `<audio>` through `AudioContext.createMediaElementSource()`:** On iOS Safari, doing so ties the media element to the `AudioContext`, causing iOS to suspend playback on screen lock.
4. **Sleep timer MUST be wall-clock driven (`endAtMs = clock.now() + durationMs`):** Never count down ticks with `setTimeout` alone (frozen/throttled when screen is locked). Evaluate on `<audio>` `timeupdate`, `visibilitychange`, and fallback interval.
5. **Evidence-based acoustics & ethical wording (`docs/SLEEP_SCIENCE.md`):** Default `spectralProfile = "sleep"` applies 2nd-order Butterworth HPF (30 Hz White/Pink, 40 Hz Brown) and LPF (8 kHz White, 13 kHz Pink, 8 kHz Brown), K-weighted `-22 LUFS` with per-color trims, and hard peak `<= -1 dBFS` (never clip). **NEVER** add pseudoscientific brainwave/delta/deep-sleep claims in UI or docs.
6. **PWA features are progressive enhancement:** Core playback + Web Worker + timer + Modo Sono MUST work on plain `http://<LAN-IP>`. Service Worker registers only when `window.isSecureContext === true`.
7. **Zero bloat:** Do NOT add runtime npm dependencies without explicit user approval.
8. **Layer rules are tests:** `tests/architecture.test.ts` enforces the import graph of [docs/ARCHITECTURE.md §3](./docs/ARCHITECTURE.md). If it fails, fix the import — never loosen the rule table without user approval.
9. **Version lives only in `package.json`:** never hardcode versions in `src/` or `public/sw.js`.
10. **Every UI string goes through `src/ui/i18n.ts` in BOTH `pt` and `en`.** Wording rule #5 applies to both languages (tested).
11. **Main thread imports only `src/core/dsp/presets.ts` from the DSP.** Synthesis lives in the worker (and a lazy fallback chunk); a static import of `noiseGenerator.ts`/`generateAsset.ts` from the main graph duplicates ~4 KB gzip.

## 5. Agent Verification & Debug Protocol
Activate Debug Mode via URL `?debug=1`, pressing `Ctrl+Shift+D`, or clicking the subtle `DBG` badge in the footer.
In any browser session (human or `browser` subagent), inspect full system state programmatically via:
```js
window.__BRUMA_DEBUG__.getSnapshot()               // Full JSON: playback, engine, DSP stats, sleepProgram, timer drift, platform, memory, events
window.__BRUMA_DEBUG__.exportJson()                // Formatted JSON string for logs/artifacts
window.__BRUMA_DEBUG__.getEvents(50)               // Last N timestamped telemetry events
window.__BRUMA_DEBUG__.setEngine("web-audio" | "html-audio" | "auto")
window.__BRUMA_DEBUG__.setSpectralProfile("sleep" | "pure")
window.__BRUMA_DEBUG__.startAutoSleep(12, "pink")  // Run compressed 12s Auto Sleep E2E (masking -> crossfade -> settle -> fadeout -> completed)
window.__BRUMA_DEBUG__.triggerTimer(10)            // Start a 10-second synthetic manual timer for fast E2E testing
```
See [docs/DEBUG_TELEMETRY.md](./docs/DEBUG_TELEMETRY.md) for the exact TypeScript schema of every metric.

## 6. Documentation Map
- [docs/SLEEP_SCIENCE.md](./docs/SLEEP_SCIENCE.md) — Peer-reviewed sleep acoustics evidence, DSP cutoffs, Modo Sono schedule, ethical wording rules
- [docs/FOCUS_SCIENCE.md](./docs/FOCUS_SCIENCE.md) — Peer-reviewed focus & speech-masking evidence (Nigg 2024, Söderlund 2007, Awada 2022, Biwer 2023), Modo Foco state machine
- [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) — System design, Mermaid diagrams, data flows, portability roadmap
- [docs/PROJECT_MAP.md](./docs/PROJECT_MAP.md) — Complete file-by-file inventory, exports, contracts, modification recipes
- [docs/DSP_AND_MOBILE_AUDIO.md](./docs/DSP_AND_MOBILE_AUDIO.md) — Noise synthesis math, BS.1770 K-weighting, iOS/Android lock-screen mechanics, LAN HTTPS guide
- [docs/DEBUG_TELEMETRY.md](./docs/DEBUG_TELEMETRY.md) — Complete telemetry catalog and `window.__BRUMA_DEBUG__` contract
