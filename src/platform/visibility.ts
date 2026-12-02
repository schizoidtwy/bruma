import type { TelemetryCollector } from "../core/telemetry/collector.ts";

export class VisibilityAdapter {
  private readonly onVisibilityChange: () => void;
  private readonly onPageHide: () => void;

  constructor(onCheck: () => void, telemetry: TelemetryCollector) {
    this.onVisibilityChange = () => {
      const state = document.visibilityState;
      if (state === "hidden") {
        telemetry.increment("visibilityHiddenCount");
      }
      telemetry.record("platform", "visibility.change", { state });
      onCheck();
    };

    this.onPageHide = () => {
      telemetry.record("platform", "lifecycle.pagehide");
      onCheck();
    };

    document.addEventListener("visibilitychange", this.onVisibilityChange);
    window.addEventListener("pagehide", this.onPageHide);
  }

  dispose(): void {
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    window.removeEventListener("pagehide", this.onPageHide);
  }
}
