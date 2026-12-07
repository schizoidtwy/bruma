# Debug Mode & Telemetry Contract (`window.__BRUMA_DEBUG__`)

Bruma's Debug Mode is engineered as a **first-class diagnostic surface for both humans and AI agents** (including browser subagents and automated verifiers).

---

## 1. Activating Debug Mode

Any of the following activates the live Debug Telemetry Drawer (the `window.__BRUMA_DEBUG__` API is **always** attached so agents can inspect state even when the UI drawer is closed):
1. URL query parameter: `?debug=1` (e.g., `http://localhost:5173/?debug=1`)
2. Keyboard shortcut: `Ctrl + Shift + D`
3. Footer button: click the subtle `DBG` badge at the bottom of the screen
4. Programmatic: `window.__BRUMA_DEBUG__.togglePanel(true)`

---

## 2. Programmatic Agent API (`window.__BRUMA_DEBUG__`)

```ts
interface BrumaDebugBridge {
  /** Returns a complete, serializable JSON snapshot of the entire runtime. */
  getSnapshot(): DebugSnapshot;

  /** Pretty-printed JSON string of getSnapshot() for copying or test logs. */
  exportJson(): string;

  /** Returns the last N telemetry events (default: all in ring buffer, max 250). */
  getEvents(limit?: number): TelemetryEvent[];

  /** Clears the telemetry event ring buffer. */
  clearEvents(): void;

  /** Switch playback engine at runtime ("auto" | "html-audio" | "web-audio"). */
  setEngine(pref: EnginePreference): Promise<void>;

  /** Switch mono (1) vs decorrelated stereo (2) synthesis at runtime. */
  setChannels(channels: 1 | 2): Promise<void>;

  /** Switch DSP spectral profile ("sleep" comfort HPF/LPF vs "pure" textbook spectrum). */
  setSpectralProfile(profile: "sleep" | "pure"): Promise<void>;

  /** Switch UI playback mode ("auto-sleep" vs "manual"). */
  setMode(mode: "auto-sleep" | "manual"): Promise<void>;

  /** Start a short synthetic manual sleep timer (seconds) with optional fadeOutSec. */
  triggerTimer(durationSec: number, fadeOutSec?: number): void;

  /** Run a compressed synthetic Auto Sleep Program (seconds) traversing masking -> crossfade -> settle -> fadeout -> completed. */
  startAutoSleep(totalSec: number, startColor?: "pink" | "white"): Promise<void>;

  /** Show/hide the on-screen Debug Telemetry Drawer. */
  togglePanel(force?: boolean): void;
}
```

---

## 3. `DebugSnapshot` Schema

Every call to `window.__BRUMA_DEBUG__.getSnapshot()` returns:

| Section | Fields | Purpose |
| :--- | :--- | :--- |
| `meta` | `appVersion`, `capturedAtIso`, `uptimeMs`, `userAgent` | Session identity & timing |
| `state` | `color` (`SoundSource`: white/pink/brown/waves/rain), `locale` (`pt`/`en`), `status`, `volume`, `channels`, `enginePreference`, `activeEngine`, `debugEnabled`, `errorMessage`, `generatedCacheKeys`, `sessionTotals` (`sinceIso`, `lastEndedIso`, `byMode[mode] = { sessions, completed, totalSec }`) | Complete reactive store state |
| `dsp` | `lastGeneration`: `DspBufferStats` (`sampleRate`, `channels`, `durationSec`, `frameCount`, `generationMs`, `byteLength`, `dcOffset`, `rmsDb`, `peakDbfs`, `kWeightedLufs`, `appliedGainDb`, `seamDeltaMax`, `internalDeltaP99`), `workerSupported`, `workerGenerations`, `cacheHits` | Exact DSP quality, loudness, seam continuity, and worker offload performance |
| `audio` | `kind`, `isPlaying`, `isFading`, `volume`, `volumeControllable`, `currentTimeSec`, `durationSec`, `readyState`, `loop`, `audioContextState?`, `sampleRate?`, `baseLatencyMs?`, `outputLatencyMs?`, `blobUrlActive?`, `heartbeatCount`, `relayCount?` (HTMLAudio player relays), `errorCount`, `lastError` | Real-time playback engine health & latency |
| `timer` | `phase`, `durationMs`, `remainingMs`, `fadeOutMs`, `endAtMs`, `lastTickAtMs`, `tickCount`, `lastDriftMs`, `maxDriftMs` | Wall-clock sleep timer accuracy & background throttling detection |
| `platform` | `isSecureContext`, `visibilityState`, `online`, `isStandalonePwa`, `isIOS`, `isAndroid`, `audioSessionSupported`, `audioSessionType`, `mediaSessionSupported`, `serviceWorkerStatus`, `hardwareConcurrency`, `deviceMemoryGb?` | Environment capability matrix (critical for diagnosing LAN HTTP vs HTTPS & iOS quirks) |
| `performance` | `jsHeapUsedMb?`, `jsHeapTotalMb?`, `jsHeapLimitMb?`, `longTaskCount`, `maxLongTaskMs`, `fpsEstimate` | Client CPU/memory footprint & jank detection |
| `counters` | `playCount`, `colorSwitches`, `fadeTriggers`, `visibilityHiddenCount`, `audioErrors`, `workerGenerations`, `cacheHits` | Cumulative lifecycle metrics |
| `recentEvents` | Last `40` `TelemetryEvent` entries (`id`, `ts`, `monoMs`, `category`, `name`, `data`) | Chronological trace for root-cause debugging |

---

## 4. Event Categories in the Ring Buffer
- `lifecycle` — app boot, unload, error boundaries, `session.recorded`, `session.history_cleared`
- `dsp` — worker generation start/complete, cache hit, fallback, `tone.tilt`, `tone.shelf`, `layer.change` (`lastGeneration.tone` / `.layer` appear only for shaped loops)
- `audio` — engine init/switch, play, pause, stop, fade-out start, ended, error, blob URL create/revoke, `html_audio.relay` (first 3, every 50th and any late one; `lateSec`), `html_audio.relay_failed`, `html_audio.pool_unlocked`
- `timer` — start, pause, resume, enter-fading, completed, drift warning (> 1500 ms)
- `platform` — visibilitychange, pagehide, audioSession set, mediaSession action, service worker registration
- `ui` — user clicks, slider changes, debug panel toggle, `locale.change`, `launch.intent` (PWA shortcut / deep link)
- `error` — any caught runtime error

---

## 5. How an AI Agent Verifies Bruma End-to-End
1. Open `http://localhost:5173/?debug=1` in a browser subagent.
2. Click Play, switch between White / Pink / Brown, and verify `window.__BRUMA_DEBUG__.getSnapshot()`:
   - `state.status === "playing"`
   - `dsp.lastGeneration.kWeightedLufs` is within `-22 ± 1.0 LUFS`
   - `dsp.lastGeneration.peakDbfs <= -1.0`
   - `Math.abs(dsp.lastGeneration.dcOffset) < 1e-4`
   - `audio.errorCount === 0`
3. Trigger a fast synthetic timer (`window.__BRUMA_DEBUG__.triggerTimer(4, 2)`), wait ~5s, and verify transitions `running -> fading -> completed` and `state.status === "idle"`.
