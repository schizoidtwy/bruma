import type { TelemetryCollector } from "../core/telemetry/collector.ts";
import type { PlatformDiagnostics } from "../core/types.ts";

export async function registerServiceWorker(
  telemetry: TelemetryCollector
): Promise<PlatformDiagnostics["serviceWorkerStatus"]> {
  if (!("serviceWorker" in navigator)) {
    telemetry.record("platform", "sw.unsupported");
    return "unsupported";
  }

  if (!window.isSecureContext) {
    telemetry.record("platform", "sw.skipped_insecure_context", {
      origin: window.location.origin,
    });
    return "insecure-context";
  }

  try {
    const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    telemetry.record("platform", "sw.registered", { scope: reg.scope });
    return "registered";
  } catch (err) {
    telemetry.record("error", "sw.register_failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return "error";
  }
}
