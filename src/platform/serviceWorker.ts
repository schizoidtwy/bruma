import type { TelemetryCollector } from "../core/telemetry/collector.ts";
import type { PlatformDiagnostics } from "../core/types.ts";

export interface ServiceWorkerHandle {
  readonly status: PlatformDiagnostics["serviceWorkerStatus"];
  applyUpdate(): void;
}

/**
 * Registers ./sw.js as progressive enhancement (Secure Context only) and notifies
 * the app whenever a new Service Worker version is waiting so users can refresh cleanly.
 */
export async function registerServiceWorker(
  telemetry: TelemetryCollector,
  onUpdateAvailable?: () => void
): Promise<ServiceWorkerHandle> {
  const noopHandle = (status: PlatformDiagnostics["serviceWorkerStatus"]): ServiceWorkerHandle => ({
    status,
    applyUpdate: () => {},
  });

  if (!("serviceWorker" in navigator)) {
    telemetry.record("platform", "sw.unsupported");
    return noopHandle("unsupported");
  }

  if (!window.isSecureContext) {
    telemetry.record("platform", "sw.skipped_insecure_context", {
      origin: window.location.origin,
    });
    return noopHandle("insecure-context");
  }

  try {
    const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    telemetry.record("platform", "sw.registered", { scope: reg.scope });

    let waitingWorker: ServiceWorker | null = reg.waiting;
    if (waitingWorker) {
      telemetry.record("platform", "sw.update_waiting");
      onUpdateAvailable?.();
    }

    reg.addEventListener("updatefound", () => {
      const installing = reg.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (installing.state === "installed" && navigator.serviceWorker.controller) {
          waitingWorker = reg.waiting ?? installing;
          telemetry.record("platform", "sw.update_available");
          onUpdateAvailable?.();
        }
      });
    });

    let reloaded = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    });

    return {
      status: "registered",
      applyUpdate: () => {
        const target = reg.waiting ?? waitingWorker;
        if (target) {
          telemetry.record("platform", "sw.apply_update");
          target.postMessage({ type: "SKIP_WAITING" });
        } else {
          window.location.reload();
        }
      },
    };
  } catch (err) {
    telemetry.record("error", "sw.register_failed", {
      message: err instanceof Error ? err.message : String(err),
    });
    return noopHandle("error");
  }
}
