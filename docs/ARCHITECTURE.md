# Architecture — Bruma

This document specifies Bruma's **hexagonal (ports-and-adapters)** architecture, runtime data flows, state machines, and portability boundaries so any engineer or AI agent can reason about the entire system without opening source files.

## 1. Design Principles

1. **Zero Runtime Dependencies:** Pure TypeScript + Vite (build/dev only) + Vitest (tests only). Zero UI frameworks, zero audio libraries.
2. **Pre-Compute Once, Play at ~0% CPU:** Noise buffers are synthesized once off-thread in a Web Worker (~20–60 ms), encoded as seamless PCM/WAV, and handed to the OS media pipeline. Steady-state CPU and battery draw are minimal.
3. **Strict Pure Core (`src/core/`):** Zero DOM, zero `AudioContext`, zero browser globals inside `src/core/`. All DSP math, WAV encoding, timer logic, state management, and telemetry aggregation run deterministically in Node (`vitest`) and browsers alike.
4. **Locked-Screen Mobile First:** Playback works even when the phone screen locks (iOS Safari & Android Chrome) and works on plain `http://<LAN-IP>` without requiring `AudioWorklet` or HTTPS.
5. **Portability Seam (`AudioEnginePort` + PCM/WAV bytes):** Because `core/` outputs raw PCM (`Int16Array`) and standard WAV bytes (`ArrayBuffer`), swapping the browser audio adapter for a native Capacitor/Tauri engine requires touching **only** `src/audio/`.

---

## 2. High-Level Component Graph

```mermaid
flowchart TD
    subgraph UI["src/ui/ (Minimalist View + Debug Overlay)"]
        View["AppRenderer (state -> DOM)"]
        DbgUI["DebugPanel (?debug=1 / Ctrl+Shift+D)"]
    end

    subgraph Root["src/app.ts (Composition Root)"]
        Ctrl["BrumaController"]
        DbgAPI["window.__BRUMA_DEBUG__"]
    end

    subgraph Core["src/core/ (100% Pure TypeScript — Zero DOM)"]
        Store["AppStore (Reactive State)"]
        Timer["SleepTimer (Wall-Clock State Machine)"]
        DSP["DSP Pipeline (PRNG -> Noise -> K-Weight -> Crossfade -> WAV)"]
        Telem["TelemetryCollector (Ring Buffer + Snapshots)"]
    end

    subgraph Worker["src/workers/"]
        NoiseW["noise.worker.ts (Off-thread PCM/WAV generation)"]
    end

    subgraph Audio["src/audio/ (AudioEnginePort Adapters)"]
        Port["AudioEnginePort (Interface)"]
        HtmlEng["HtmlAudioEngine (&lt;audio src=blob:wav loop&gt; + fade-tail swap)"]
        WebEng["WebAudioEngine (AudioBufferSourceNode + GainNode)"]
        FutureNative["Future: NativeAudioEngine (Capacitor AVAudioPlayer / ExoPlayer)"]
    end

    subgraph Platform["src/platform/ (Progressive Browser Adapters)"]
        MediaSess["MediaSessionAdapter (Lock Screen Controls)"]
        AudioSess["AudioSessionAdapter (iOS 17+ playback mode)"]
        Vis["VisibilityAdapter (visibilitychange / pagehide)"]
        SW["ServiceWorkerAdapter (Secure Context only)"]
        Persist["StorageAdapter (localStorage safe wrapper)"]
    end

    View -->|User Intents| Ctrl
    DbgUI -->|Inspect / Overrides| DbgAPI
    DbgAPI <--> Ctrl
    Ctrl --> Store
    Ctrl --> Timer
    Ctrl --> Telem
    Ctrl -->|GenerateRequest| NoiseW
    NoiseW -->|calls| DSP
    NoiseW -->|Transferable PCM + WAV| Ctrl
    Ctrl --> Port
    Port -.-> HtmlEng
    Port -.-> WebEng
    Port -.-> FutureNative
    HtmlEng -->|timeupdate 4Hz| Ctrl
    Ctrl --> MediaSess
    Ctrl --> AudioSess
    Vis -->|visibilitychange| Ctrl
    Ctrl --> SW
    Ctrl --> Persist
    Store -->|Subscribe| View
    Telem -->|Subscribe| DbgUI
```

---

## 3. Dependency Rules (Enforced by `tests/architecture.test.ts`)

These rules are **executable**: `npm test` fails on any violation (layer edges, runtime npm imports in `src/`, browser globals in `core/` or `controller/`, any `AudioWorklet` usage).

| Layer | May Import (runtime) | Type-only extra | MUST NEVER Import |
| :--- | :--- | :--- | :--- |
| `src/core/*` | Only `src/core/*` | — | DOM / browser globals, every other layer |
| `src/workers/*` | `src/core/*` | — | `ui/`, `audio/`, `platform/`, `controller/` |
| `src/audio/*` | `src/core/*` | — | `ui/`, `workers/`, `platform/`, `controller/` |
| `src/platform/*` | `src/core/*` | — | `ui/`, `audio/`, `workers/`, `controller/` |
| `src/controller/*` | `src/core/*` | `audio/` (`AudioEnginePort`), `workers/` | DOM / browser globals, `platform/`, `ui/` |
| `src/debug/*` | `src/core/*` | — | everything else |
| `src/ui/*` | `src/core/*`, `src/debug/*` | `app.ts`, `controller/` | `audio/`, `workers/`, `platform/` |
| `src/app.ts`, `src/main.ts`, `src/version.ts` | All layers (Composition Root) | — | N/A |

### Controller split (`src/controller/`)
`BrumaController` (`src/app.ts`) is a thin **facade**: it owns the engine, worker client, platform adapters, persistence and session audit, and exposes the public intents used by `AppView`, `MediaSessionAdapter` and `window.__BRUMA_DEBUG__`. Every mode-specific state machine lives in a browser-free runner that receives a narrow `ModeContext` (`src/controller/ports.ts`):

| Runner | Owns | Public surface used by the facade |
| :--- | :--- | :--- |
| `ManualRunner` | `SleepTimer` (wall-clock manual timer) | `play`, `pause(external)`, `reset`, `setTimer`, `clearTimer`, `switchColorWhilePlaying`, `evaluate` |
| `FocusRunner` | `FocusSession` | `play(customMs?)`, `pause(external)`, `reset`, `setPreset`, `setSound`, `extend`, `skipBreak`, `evaluate` |
| `SleepProgramRunner` | schedule, `startedAtMs`, `pausedElapsedMs`, `lastPhase` | `play(customTotalMs?)`, `pause(external)`, `reset`, `completeFromEngineEnd`, `evaluate` |

`pause(external)`: `external = true` for OS interruptions (Bluetooth, calls), which sync state without emitting user-intent telemetry (`timer.pause`, `focus.pause`, `program.pause`).

**Adding a new mode:** add the literal to `PlaybackMode`, write a `XRunner` against `ModeContext`, then dispatch it in `play()`, `pauseActiveMode()`, `stop()` and `evaluateActiveTimers()` of `src/app.ts`.

### Versioning
`package.json` `version` is the single source of truth: `scripts/vite-plugin-bruma-version.mjs` injects it as `__APP_VERSION__` (read via `src/version.ts`) and, after `vite build`, rewrites `dist/sw.js` with cache `bruma-shell-<version>-<build hash>` plus the hashed JS/CSS/worker assets for full first-visit precache.

---

## 4. Playback & Sleep Timer Sequence

```mermaid
sequenceDiagram
    participant User
    participant Ctrl as BrumaController
    participant Worker as noise.worker.ts
    participant Engine as HtmlAudioEngine / WebAudioEngine
    participant Timer as SleepTimer (Wall-Clock)
    participant MS as MediaSessionAdapter

    User->>Ctrl: Play (color="pink", timer=30m)
    Ctrl->>Worker: generate({ color:"pink", durationSec:30, fadeOutSec:20, channels:2 })
    Worker-->>Ctrl: Transferable { loopWav, fadeWav, pcmChannels, stats }
    Ctrl->>Engine: loadAsset(color, asset)
    Ctrl->>Engine: play()
    Ctrl->>Timer: start(30 * 60_000, fadeOutMs=20_000)
    Ctrl->>MS: updateMetadata("Ruído Rosa") + setPlaybackState("playing")

    loop While Playing (even with phone screen locked)
        Engine-->>Ctrl: onHeartbeat (HTMLAudio timeupdate ~4Hz or RAF/interval)
        Ctrl->>Timer: evaluate(now)
        alt remainingMs <= fadeOutMs (enter fading phase)
            Timer-->>Ctrl: transition("fading")
            Ctrl->>Engine: startFadeOut(remainingMs)
            Note over Engine: HtmlAudio swaps to pre-baked fadeWav;<br/>WebAudio schedules GainNode ramp
        else remainingMs <= 0 (completed)
            Timer-->>Ctrl: transition("completed")
            Ctrl->>Engine: stop()
            Ctrl->>MS: setPlaybackState("paused")
        end
    end
```

---

## 5. Sleep Timer State Machine

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> running: start(durationMs, fadeOutMs)
    running --> paused: pause() [freezes remainingMs]
    paused --> running: resume() [recomputes endAtMs = now + remainingMs]
    running --> fading: evaluate(now) when remainingMs <= fadeOutMs
    fading --> paused: pause() [cancels fade, preserves remainingMs]
    fading --> completed: evaluate(now) when remainingMs <= 0
    running --> completed: evaluate(now) when durationMs <= 0
    running --> idle: clear() / reset()
    paused --> idle: clear() / reset()
    fading --> idle: clear() / reset()
    completed --> idle: clear() / reset()
    completed --> running: start(newDurationMs)
```

**Lock-screen synchronization invariant:** When the OS lock-screen media controls fire `pause`, `MediaSessionAdapter` calls `BrumaController.pause()`, which pauses **both** the audio engine AND `SleepTimer` so the remaining duration never drifts while paused.

---

## 6. Portability Roadmap (Future Native Packaging)

Because `src/core/` produces plain PCM/WAV bytes (`Int16Array` / `ArrayBuffer`) and `BrumaController` talks exclusively to `AudioEnginePort`:

| Target | Recommended Wrapper | Changes Needed |
| :--- | :--- | :--- |
| **Home LAN Web / PWA** | Vite static bundle (`dist/`) served over HTTP or HTTPS (Tailscale Serve / reverse proxy) | Current implementation (zero extra code) |
| **iOS & Android Native App** | **Capacitor** (preferred over Tauri Mobile for mature iOS `AVAudioSession` + `UIBackgroundModes: audio` support) | Implement `src/audio/CapacitorNativeAudioEngine.ts` conforming to `AudioEnginePort`: write WAV bytes to app cache and loop natively via `AVAudioPlayer` (iOS) / `ExoPlayer` (Android). Zero changes to `src/core/` or `src/ui/`. |
| **Desktop Standalone** | **Tauri** or **PWA Install** | Works out-of-the-box with `WebAudioEngine`; optionally wrap `dist/` with Tauri. |
