# Sleep Science & Evidence-Based Acoustic Design — Bruma

> Every DSP cutoff, timing parameter, and UI label in Bruma is grounded in peer-reviewed sleep acoustics and psychoacoustics literature — with strict scientific honesty (zero pseudoscientific brainwave claims).

---

## 1. Peer-Reviewed Literature Summary

| Study | Key Finding | Direct Design Implication in Bruma |
| :--- | :--- | :--- |
| **Riedy, Smith, Rocha & Basner (2021)**, *Sleep Medicine Reviews* 55:101385 | PRISMA systematic review (38 studies): GRADE quality of evidence for continuous noise improving sleep in already-quiet rooms is **very low**; the primary plausible mechanism is **acoustic masking** of sudden environmental peaks. | Position Bruma as an acoustic masking & gentle wind-down tool — never claim medical/therapeutic efficacy. |
| **Ebben, Yan & Krieger (2021)**, *Sleep Medicine* | Continuous broadband masking improved sleep continuity in high-noise urban bedrooms (NYC) by shrinking the signal-to-noise ratio of sudden intermittent peaks. | Keep **Manual continuous mode** available for noisy bedrooms (with a low-volume reminder). |
| **Basner et al. (2026)**, *SLEEP* 49(5) (UPenn) | All-night continuous pink noise (40–50 dBA) reduced **REM sleep (~19 min/night at 50 dBA)**; researchers cautioned against indiscriminate all-night broadband noise. | Make **Modo Sono (Auto Sleep Program, default 45 min)** end in **complete silence BEFORE the first REM period (~70–100 min post-onset)**. |
| **Zhou et al. (2012)** & **Ngo et al. (2013)** | *Closed-loop EEG-synchronized pulsed* pink noise boosted slow oscillations in sleep labs — standard continuous phone audio does **not** perform closed-loop phase locking. | **Strict wording rule:** NEVER use phrases like *"induces delta waves"*, *"brainwave entrainment"*, or *"deepens slow-wave sleep"*. |
| **Hugh et al. (2014)**, *Pediatrics* | Commercial sound machines can reach up to 85 dBA at crib distance; clinical guidance recommends **< 45–50 dBA** at pillow level. | Conservative default volume (`45%`), peak ceiling `<= -1 dBFS`, and a persistent subtle pillow-level volume safety cue in the UI. |
| **Agus, Thorpe & Pressnitzer (2010)**, *Neuron* | Humans rapidly learn to detect repeated noise loops shorter than ~10 seconds. | Minimum **30 s** loop length (White/Pink) and **60 s** (Brown) with equal-power seam folding. |

---

## 2. Evidence-Based DSP Parameters (`SpectralProfile = "sleep"`)

Bruma ships with `spectralProfile = "sleep"` as default (and `"pure"` toggleable in Debug Mode):

| Color | High-Pass (2nd-order Butterworth) | Low-Pass (2nd-order Butterworth) | Loudness Trim (on −22 LUFS) | Psychoacoustic Rationale |
| :--- | :--- | :--- | :--- | :--- |
| **White (`Branco suave`)** | **30 Hz** | **8 kHz** | `-1.0 dB` | Raw white noise puts most energy >4 kHz (fatiguing hiss). An 8 kHz Butterworth LPF cuts harsh hiss while staying flat within 200–3200 Hz (−0.11 dB @ 3.2 kHz). |
| **Pink (`Rosa`)** | **30 Hz** | **13 kHz** | `0.0 dB` | Walls/windows filter out highs; indoor disruptors (traffic, HVAC, voices, snoring) sit in **63 Hz–2 kHz**, where Pink provides stronger masking per unit loudness than White. |
| **Brown (`Marrom`)** | **40 Hz** | **8 kHz** | `+1.5 dB` | Sub-40 Hz energy cannot be played by phone speakers, wastes headroom, and feels like ear pressure on headphones. Slight `+1.5 dB` trim compensates for BS.1770 K-weighting's bass roll-off. |

- **Start fade-in:** `3.0 s` gentle ramp on `WebAudioEngine` so pressing Play never startles.
- **Manual stop fade-out:** `1.5 s` gentle ramp.

---

## 3. Automatic Sleep Program (`Modo Sono`, `src/core/sleep/sleepProgram.ts`)

```mermaid
gantt
    title Modo Sono — Default 45-Minute Schedule (Ends Before 1st REM Period ~70-100 min)
    dateFormat mm
    axisFormat %M min
    section Phase 1
    Mascarar (Rosa ou Branco suave, 0 dB)        :p1, 00, 20m
    section Phase 2
    Crossfade equal-power (120s)                 :p2a, after p1, 2m
    Reduzir estímulo (Marrom suave, -4 dB)       :p2b, after p2a, 13m
    section Phase 3
    Fade-out dB-linear (0 -> -50 dB -> 0)        :p3, after p2b, 10m
```

### Design Invariants of `Modo Sono`
1. **Phase 1 scales in ABSOLUTE minutes (never percentage):** Healthy adult sleep onset latency is ~10–20 min regardless of total program length.
   - `30 min` preset: `15m masking -> 2m crossfade -> 6m settle -> 7m fade`
   - `45 min` preset (default): `20m masking -> 3m crossfade -> 12m settle -> 10m fade`
   - `60 min` preset: `20m masking -> 3m crossfade -> 27m settle -> 10m fade`
   - `90 min` preset: `20m masking -> 3m crossfade -> 57m settle -> 10m fade`
   - `8h (480 min)` preset: `20m masking -> 3m crossfade -> 7h27m settle -> 10m fade` (or pure continuous Brown -> 10m fade when `startColor = "brown"`)
2. **Phase 2 crossfade is `180 s` (3 minutes, equal-power) with `-4 dB` baked attenuation:** Pre-rendered sample-by-sample into a `16 kHz` WAV bridge (`generateCrossfadeBridgeWav`) on `HtmlAudioEngine` and scheduled as a dedicated 128-point per-phase `AudioParam` curve on `WebAudioEngine` — eliminating abrupt jumps even on 8-hour sessions and iOS read-only volume devices.
3. **Phase 3 fade-out is `dB-linear` (`0 dB -> -50 dB`, final 10 s linear to exact `0.0`):** Perceptually smooth deceleration to silence without a sudden "off-response" micro-arousal.
4. **Honest Trade-Off Disclosed in UI:** Users can pick `Rosa`, `Marrom` (no color change at all), or `Branco` as start sound, and choose `8h` or Manual continuous mode for persistently noisy bedrooms.

---

## 4. Textures (Waves / Rain) — Honest Positioning
Textures are offered in **Manual mode only** as personal preference. There is no evidence they outperform steady broadband noise for sleep; the steadier spectra (Pink/Brown) remain the recommendation for masking sudden peaks, and the UI says so (`textureHint`). Rain is deliberately tuned to a moderate crest factor (~17 dB) so drops never act as startling transients. The Science dialog covers them in both languages.

## 5. Dual-Tier Mobile Implementation

| Engine Tier | How Auto Sleep Runs | RAM / CPU Impact |
| :--- | :--- | :--- |
| **Tier 1 (`WebAudioEngine`)** | Loads `primary` + `secondary` loops and schedules the **entire 45-min dual-channel `Float32Array` gain curve ONCE on `AudioParam`** (`setValueCurveAtTime` + `source.stop(endAt)`). | Zero JS timers needed while locked; zero extra RAM beyond two 30–60 s loops. |
| **Tier 2 (`HtmlAudioEngine` — iOS / Mobile fallback)** | Preloads two `<audio>` elements (`primary` + `secondary`) with **overlapping handoff** (starts secondary before pausing primary to prevent silence gap) + a compact **16 kHz mono 16-bit dB-linear fade-out WAV tail** (~32 KB/s -> ~19 MB for 10 min, works on plain HTTP LAN and iOS read-only volume). | Low memory, works on HTTP LAN (no OPFS/HTTPS required), survives screen lock. |
