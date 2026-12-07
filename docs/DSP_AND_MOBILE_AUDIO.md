# DSP Mathematics, Mobile Locked-Screen Audio & Home LAN PWA Guide

---

## 1. Noise Synthesis Mathematics (`src/core/dsp/`)

All three noise colors are synthesized from a deterministic, seeded uniform PRNG (`createPrng(seed)`) producing samples $w_n \in [-1, 1)$.

### A. White Noise ($0\text{ dB/octave}$)
- Direct uniform samples $x_n = w_n$.
- Flat power spectral density across all frequencies up to Nyquist ($f_s / 2$).
- Default loop duration: **30 seconds**.

### B. Pink Noise ($-3\text{ dB/octave}$, $1/f$)
- **Paul Kellet 7-stage IIR filter** approximating $-3\text{ dB/octave}$ within $\pm 0.05\text{ dB}$ across $20\text{ Hz} \dots 20\text{ kHz}$:
  ```text
  b0 = 0.99886 * b0 + w * 0.0555179
  b1 = 0.99332 * b1 + w * 0.0750759
  b2 = 0.96900 * b2 + w * 0.1538520
  b3 = 0.86650 * b3 + w * 0.3104856
  b4 = 0.55000 * b4 + w * 0.5329522
  b5 = -0.7616 * b5 - w * 0.0168980
  y  = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362
  b6 = w * 0.115926
  ```
- **Warm-up:** $1.5\text{ s}$ ($72{,}000$ samples at $48\text{ kHz}$) run and discarded before capture so all filter states start in steady state.
- Default loop duration: **30 seconds**.

### C. Brown / Brownian Noise ($-6\text{ dB/octave}$, $1/f^2$)
- **Leaky integrator** (damped random walk):
  ```text
  acc = (acc + 0.02 * w) / 1.02
  ```
- **1-pole DC-blocking High-Pass Filter** ($f_c \approx 15\text{ Hz}$, $R = e^{-2\pi f_c / f_s}$):
  ```text
  y[n] = acc[n] - acc[n-1] + R * y[n-1]
  ```
  Prevents slow sub-audible random-walk drift from eating headroom or creating a DC step across the loop seam.
- **Warm-up:** $1.5\text{ s}$ discarded.
- Default loop duration: **60 seconds** (longer loop avoids audible repetition of slow low-frequency swells).

### D. Equal-Power Loop Seam Crossfade (Zero Click, Zero −3 dB Dip)
1. Generate $N + F$ samples ($F = \text{round}(0.15 \cdot f_s)$, i.e. $150\text{ ms}$).
2. For each $i \in [0, F)$ with $t = i / F$:
   $$\text{out}[i] = \sin\!\left(\frac{\pi}{2} t\right)\cdot x[i] + \cos\!\left(\frac{\pi}{2} t\right)\cdot x[N + i]$$
3. For $i \in [F, N)$: $\text{out}[i] = x[i]$.
Because $x[i]$ and $x[N+i]$ are uncorrelated noise segments, $\sin^2 + \cos^2 = 1$ preserves constant RMS power across the seam (unlike linear crossfade, which produces a perceptible $-3\text{ dB}$ dip).

### E. DC Removal, Perceptual K-Weighting Normalization (BS.1770) & Peak Ceiling
1. **Mean subtraction:** Subtract channel arithmetic mean so $|\mu| < 10^{-6}$.
2. **Perceptual loudness matching:** Measure integrated loudness using the **ITU-R BS.1770-4 two-stage K-weighting biquad cascade** (high-shelf pre-filter + RLB high-pass filter, coefficients computed via bilinear transform for the exact sample rate) and scale linearly to **`-22.0 LUFS`**.
   - *Why not raw RMS?* Equal RMS makes White noise harsh/piercing and Brown noise noticeably quieter due to human ear sensitivity (Fletcher-Munson / K-weighting).
3. **Hard peak ceiling (`<= -1.0 dBFS`):** Measure $\max|x|$; if above $10^{-1/20} \approx 0.89125$, scale linearly down. **Never clip** (clipping Brown noise introduces harsh high-frequency grit).

### F. Procedural Textures: Waves & Rain (`src/core/dsp/textures.ts`, Manual mode only)
Zero audio files: both textures are built from the same seeded noise generators, at **32 kHz** (Nyquist 16 kHz is far above the 6–9 kHz sleep LPFs) to keep a **120 s stereo loop at ~15 MB WAV** (~0.7–1.4 s generation in the worker).

- **Why 120 s and randomized:** listeners learn repeated noise segments quickly (Agus, Thorpe & Pressnitzer 2010). Every slow feature varies inside the loop, so there is no shorter period to learn.
- **Waves:** folded Brown "body" × swell envelope + Pink "foam" (circular HPF 1.2 kHz) × envelope³. The envelope is a chain of random **7–13 s** waves (random peak 0.55–1.0, rise 30–50 %, raised-cosine rise/fall) rescaled to fill exactly `N` frames, starting and ending at the same floor (0.22) → periodic by construction. A 150 ms inter-channel lag widens the image.
- **Rain:** folded Pink bed (circular HPF 300 Hz) × slow swell (3 random **integer-cycle** sines over `N`, ±~0.3) + **200 drops/s** (exponentially decaying 1-pole low-passed noise bursts, τ = 1.5–5.5 ms, wrapped modulo `N`). Tuned to a **~17 dB crest factor** (close to real rain): sparse 45/s drops measured ~24 dB and read as startling ticks, which contradicts the masking goal.
- **Seamless without folding:** beds are already folded; modulations are periodic over `N`; drops wrap; extra filters (and the profile HPF/LPF) use `filterCircular()`, which warms the biquad state on the loop's own tail so `out[0]` continues `out[N−1]`.
- **Lazy DSP:** the synthesis engine ships only in `noise.worker.ts`; the main-thread fallback (no Worker support) is a lazily imported chunk, so the main bundle carries just `presets.ts`.

### G. Shape the Sound: Continuous Tilt, Shelves & Two-Layer Mix (Manual mode only)
State: `AppState.tone: ToneShape` (`tiltDbPerOct | null`, `bassDb`, `trebleDb`) and `AppState.layer: LayerMix | null`, passed as `GenerateAssetOptions.tone/layer`. A neutral shape adds nothing to cache keys, so preset loops are reused unchanged.

- **Continuous tilt** ($|H| \propto f^{-\beta}$, $\beta = \text{dB/oct} / 6.02$): white noise through 7 first-order sections, poles $p_k = 5\cdot4^k$ Hz (5 Hz–20.48 kHz), zeros $z_k = p_k \cdot 4^{\beta}$. Ripple ≈ ±0.01 dB at $\beta = 0.5$ and exactly 0 at $\beta \in \{0, 1\}$. Digitized by **matched-z** ($a = e^{-2\pi f/f_s}$), not bilinear: zeros above Nyquist stay smooth instead of turning into a notch. Unity gain at Nyquist per section; 60 s loops; sleep HPF/LPF interpolated on log-frequency and trim in dB between the neighbouring presets. Exact 0/3/6 map back to White/Pink/Brown (their tuned generators).
- **Bass / treble:** RBJ shelves (S = 1) at 150 Hz / 4 kHz, ±6 dB, in the per-sample chain for colors and through `filterCircular()` for textures. Loudness normalization runs afterwards, so a boost reshapes balance without raising the K-weighted level.
- **Two-layer mix:** both layers rendered at a common rate/length (any texture → 32 kHz / 120 s), each normalized to its own target, then summed with **equal-power** gains $\cos(m\pi/2), \sin(m\pi/2)$ (decorrelated seeds), and only a final −1 dBFS peak check. No third loudness pass: per-layer trims survive and there is no jump between "no layer" and a small mix. Equal-length seamless loops sum to a seamless loop.

---

## 2. Mobile Locked-Screen Playback Strategy

| Platform | Default Engine | Why |
| :--- | :--- | :--- |
| **iOS Safari / iOS PWA** | `HtmlAudioEngine` (`<audio src="blob:wav" loop>`) | Pure Web Audio `AudioContext` suspends when screen locks. A standalone `<audio>` element NOT wired to `createMediaElementSource()` survives screen lock, plays through the hardware mute switch (reinforced via `navigator.audioSession.type = "playback"` on iOS 17+), and surfaces lock-screen controls via Media Session API. |
| **Android Chrome** | `HtmlAudioEngine` (default) / `WebAudioEngine` (optional) | `<audio>` guarantees the Android lock-screen media notification and background survival with minimal wakeups. |
| **Desktop (Windows/macOS/Linux)** | `WebAudioEngine` (`AudioBufferSourceNode` + `GainNode`) | Sample-accurate gapless looping + instant click-free `GainNode` volume and smooth linear fade-out. |

### Gapless Looping on iOS: Player Relay (`HtmlAudioEngine`)
WebKit does not loop `<audio loop>` seamlessly: it stops and restarts the file (an audible dropout in continuous noise every loop, i.e. every 30–60 s). Without Web Audio (suspended on lock) the fix is to **overlap two players**:

1. **Asset:** requested with `relayFadeSec = 6` (`engine.relayFadeSec`). The worker writes `loopWav` with an equal-power fade-in $\sin$ over the first 6 s and fade-out $\cos$ over the last 6 s (`applyRelayFades`). `loopPcm` stays plain (crossfade bridge, WebAudio). Cache keys include `:r6`.
2. **Relay:** on the lead's `timeupdate` (plus a timer armed 0.6 s ahead), when `duration - 6 - currentTime <= 0`, the **pre-staged partner** (same src, rewound) gets a bare `play()`. Head and tail are different noise, so the sum keeps constant power: $P_{min} = 1 - \sin(\frac{\pi\Delta}{2T})$ for a start error $\Delta$, i.e. −0.35 dB at 0.2 s and −0.94 dB at 1 s (background ticks). If the lead ends first (missed window) the partner starts at once.
3. **Pool of three:** lead, relay partner, and the preloaded next Sleep stage (bridge / secondary loop / fade tail). Stage hand-offs into a relayed loop seek past the fade-in (after `loadedmetadata`).
4. **Unlock:** iOS allows background `play()` only on elements that already played from a user gesture. `prime()` runs synchronously inside the tap, before asset generation: every idle element plays a 0.5 s silent WAV (unmuted) and pauses; the permission survives later `src` changes. A refused relay falls back to `el.loop = true` (gap, but never silence).

Must be confirmed on a physical iPhone with the screen locked (see "Known iOS Risks").

### iOS Fade-Out Workaround (`fadeWav`)
- On iOS Safari, `HTMLAudioElement.volume` is **read-only** (controlled strictly by hardware buttons).
- When `SleepTimer` enters the `fading` phase (`remainingMs <= fadeOutMs`), `HtmlAudioEngine`:
  1. Sets `audio.loop = false`.
  2. Swaps `audio.src` to the pre-rendered **equal-power fade-out WAV Blob** (`fadeWav`, default 20 s).
  3. If `remainingMs < fadeDurationMs`, seeks `audio.currentTime` to match remaining time, then calls `audio.play()`.
  4. When the tail finishes (`ended` event or timer hits `0`), playback stops cleanly.

### Known iOS Risks to Verify on Physical Device
1. **Safari `loop` seam gap:** Some iOS versions introduce a brief (5–30 ms) gap at `<audio loop>` wraparound even with WAV. Longer loops (30s/60s) minimize frequency; future Capacitor native `AVAudioPlayer` eliminates it completely.
2. **Background `src` swap:** Swapping `src` on an already-playing `<audio>` element while locked works on modern iOS Safari, but should be spot-checked on standalone Home Screen PWAs as well as regular Safari tabs.

---

## 3. Home LAN Access: HTTP vs. HTTPS

- **Plain HTTP on LAN (`http://192.168.x.x:5173` or `:4173`):**
  - ✅ Full noise synthesis (Web Worker works on HTTP)
  - ✅ Full playback (`HtmlAudioEngine` and `WebAudioEngine` work on HTTP)
  - ✅ Sleep timer + Debug Mode + Telemetry
  - ⚠️ Service Worker (offline cache) & "Install PWA" prompt require a **Secure Context (HTTPS)** on non-localhost IPs. Bruma treats Service Worker registration as progressive enhancement so plain HTTP never errors out.

### Recommended Ways to Enable HTTPS on Home LAN (for PWA Install)
1. **Tailscale Serve (Easiest & Cleanest):** Run `tailscale serve https / http://127.0.0.1:4173` -> automatic trusted `*.ts.net` HTTPS certificate on all your phones with zero CA installation!
2. **Reverse Proxy + Real Domain (Let's Encrypt DNS-01):** Point a subdomain A record to your LAN IP (note: whitelist the domain if your router has DNS-rebind protection).
3. **mkcert (Offline Local CA):** Generate local certs (`mkcert 192.168.x.x`), configure Vite HTTPS, and install the root CA on phones (note: iOS requires enabling full trust under *Settings → General → About → Certificate Trust Settings*).
