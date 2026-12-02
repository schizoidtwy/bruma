import type { TelemetryCollector } from "../core/telemetry/collector.ts";

/**
 * Optional, non-intrusive end-of-break alert for Focus Mode:
 * - Requests Notification permission ONLY when explicitly enabled by the user.
 * - Sends a gentle Notification if granted, and plays a soft 300ms sine bell chime when active.
 */
export async function requestBreakAlertPermission(
  telemetry: TelemetryCollector
): Promise<"granted" | "denied" | "unsupported"> {
  if (typeof Notification === "undefined") {
    return "unsupported";
  }
  if (Notification.permission === "granted") {
    return "granted";
  }
  if (Notification.permission === "denied") {
    return "denied";
  }
  try {
    const res = await Notification.requestPermission();
    telemetry.record("platform", "notification.permission", { result: res });
    return res === "granted" ? "granted" : "denied";
  } catch {
    return "denied";
  }
}

export function triggerBreakFinishedAlert(telemetry: TelemetryCollector): void {
  telemetry.record("focus", "focus.break_alert_fired");

  if (typeof Notification !== "undefined" && Notification.permission === "granted") {
    try {
      new Notification("Bruma · Pausa encerrada", {
        body: "Toque para iniciar o próximo bloco de foco.",
        icon: "./icons/icon-192.png",
        silent: false,
      });
    } catch {
      // Ignore notification errors in restricted contexts
    }
  }

  // Soft 320ms sine bell chime (528 Hz, very low gain) — never loud or jarring
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 528;

    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.06, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.38);
    osc.onended = () => {
      void ctx.close();
    };
  } catch {
    // Ignore autoplay restriction if tab was suspended
  }
}
