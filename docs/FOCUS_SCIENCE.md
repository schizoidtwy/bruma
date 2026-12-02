# Focus Science & Speech-Masking Acoustic Design — Bruma

> Every parameter, preset, and copy string in **Modo Foco** is grounded in peer-reviewed cognitive/acoustic research — with strict scientific honesty and zero pseudoscientific claims.

---

## 1. Peer-Reviewed Literature Summary

| Study | Key Finding | Direct Design Implication in Bruma |
| :--- | :--- | :--- |
| **Nigg et al. (2024)**, *JAACAP* (Systematic Review & Meta-Analysis, *k* = 13, *N* = 335) | White and pink noise produced a **small, statistically significant positive effect (`g = 0.249`)** on attention/task performance in ADHD / elevated inattention. **Zero** rigorous RCTs on brown noise met inclusion criteria. | State honestly that effects are small (`g ≈ 0.25`) and mainly help inattention/noisy environments; label Brown in Focus as personal preference (no RCTs). |
| **Sikström & Söderlund (2007)**, *Psychological Review* (MBA / Stochastic Resonance) | Moderate background noise helps lower-baseline-arousal / inattentive profiles, whereas super-attentive neurotypical individuals in quiet rooms may see no benefit or slight impairment. | Invite users who focus well in silence to compare rather than assuming noise always helps. |
| **ASTM Open-Office Sound Masking & Irrelevant Speech Effect** | Intelligible human speech (`250 Hz–4 kHz`) is the #1 office cognitive distractor. Architectural masking curves roll off sub-bass boom and harsh >5 kHz hiss while targeting the Long-Term Average Speech Spectrum (LTASS). | Default Focus preset **`Mascarar fala`** (`spectralProfile: "focus-speech"`): Pink noise + 2nd-order Butterworth **HPF `110 Hz`** + **LPF `5 kHz`** (`Q = 0.707`, zero resonance peaks). |
| **Awada et al. (2022)**, *Scientific Reports* | In a lab study of neurotypical young adults, moderate noise (~45 dB) supported sustained attention with lower stress, whereas loud noise (65 dB) raised physiological stress. | Behavioral volume instruction (browsers cannot measure true dB SPL): *"Use o menor volume em que vozes próximas fiquem difíceis de acompanhar — volume alto aumenta o estresse."* |
| **Biwer et al. (2023)** | Scheduled breaks (Pomodoro-style) **reduce fatigue and improve mood**, with overall productivity similar to self-paced breaks. | Offer **`25 / 5`**, **`50 / 10`**, and **`Contínuo`** as preference presets (never claim "90-min ultradian cycles" or "auditory cortex rest"). |

---

## 2. Design Invariants of `Modo Foco` (`src/core/focus/focusSession.ts`)

1. **Steady spectrum throughout a focus block (NO mid-block color shifts):** Changing sound spectrum mid-work triggers an orienting response that breaks habituation and pulls attention away.
2. **Gentle start & end cues:** `3 s` fade-in on start, `6 s` gentle fade-out at end of block (no harsh alarm).
3. **Protect flow (`+5 min` & wait-for-tap):**
   - Users can tap **`+5 min`** during focus, mid-fade, or right after entering a break so they are never abruptly cut off mid-thought.
   - After a silent break finishes, the session enters `awaiting-resume` (**wait-for-tap**) rather than auto-starting audio — respecting flow and ensuring reliable iOS `AudioContext` resumption inside a user gesture.
4. **Strict ethical wording:** NEVER add binaural beats, "40 Hz gamma", "ultradian rhythm", or "auditory cortex rest" claims.
