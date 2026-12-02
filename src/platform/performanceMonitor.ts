import type { PerformanceDiagnostics } from "../core/types.ts";

interface PerformanceWithMemory extends Performance {
  memory?: {
    usedJSHeapSize: number;
    totalJSHeapSize: number;
    jsHeapSizeLimit: number;
  };
}

/**
 * Lightweight browser performance monitor tracking Long Tasks and Chromium JS Heap
 * without running a wasteful permanent requestAnimationFrame loop in the background.
 */
export class PerformanceMonitor {
  private longTaskCount = 0;
  private maxLongTaskMs = 0;
  private observer: PerformanceObserver | null = null;

  constructor() {
    if (typeof PerformanceObserver !== "undefined") {
      try {
        this.observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            this.longTaskCount += 1;
            if (entry.duration > this.maxLongTaskMs) {
              this.maxLongTaskMs = Number(entry.duration.toFixed(1));
            }
          }
        });
        this.observer.observe({ entryTypes: ["longtask"] });
      } catch {
        this.observer = null;
      }
    }
  }

  getDiagnostics(): PerformanceDiagnostics {
    const perf = performance as PerformanceWithMemory;
    const mem = perf.memory;
    return {
      jsHeapUsedMb: mem ? Number((mem.usedJSHeapSize / 1048576).toFixed(2)) : null,
      jsHeapTotalMb: mem ? Number((mem.totalJSHeapSize / 1048576).toFixed(2)) : null,
      jsHeapLimitMb: mem ? Number((mem.jsHeapSizeLimit / 1048576).toFixed(2)) : null,
      longTaskCount: this.longTaskCount,
      maxLongTaskMs: this.maxLongTaskMs,
      fpsEstimate: null,
    };
  }

  dispose(): void {
    this.observer?.disconnect();
    this.observer = null;
  }
}
