import { describe, expect, it } from "vitest";
import {
  addSessionToTotals,
  buildTotalsFromRecords,
  completionRate,
  createEmptySessionTotals,
  sanitizeSessionTotals,
} from "../src/core/telemetry/sessionStats.ts";
import type { SessionRecord } from "../src/core/types.ts";
import { formatDuration, MESSAGES, mediaTitle, t, type MsgKey } from "../src/ui/i18n.ts";

function rec(partial: Partial<SessionRecord>): SessionRecord {
  return {
    id: "x",
    mode: "auto-sleep",
    startedAtIso: "2026-12-01T22:00:00.000Z",
    endedAtIso: "2026-12-01T22:45:00.000Z",
    durationSec: 2700,
    engine: "html-audio",
    maxDriftMs: 0,
    audioErrors: 0,
    completed: true,
    endReason: "completed",
    ...partial,
  };
}

describe("session totals (local history summary)", () => {
  it("accumulates per mode, counting completions and listening time", () => {
    let totals = createEmptySessionTotals();
    totals = addSessionToTotals(totals, rec({}));
    totals = addSessionToTotals(totals, rec({ completed: false, endReason: "stopped", durationSec: 600 }));
    totals = addSessionToTotals(totals, rec({ mode: "focus", durationSec: 1500 }));
    expect(totals.byMode["auto-sleep"]).toEqual({ sessions: 2, completed: 1, totalSec: 3300 });
    expect(totals.byMode.focus).toEqual({ sessions: 1, completed: 1, totalSec: 1500 });
    expect(completionRate(totals.byMode["auto-sleep"])).toBe(0.5);
    expect(completionRate(totals.byMode.manual)).toBeNull();
    expect(totals.sinceIso).toBe("2026-12-01T22:00:00.000Z");
  });

  it("ignores accidental taps (< 60 s and not completed) but keeps short completed tests", () => {
    let totals = addSessionToTotals(createEmptySessionTotals(), rec({ completed: false, durationSec: 20 }));
    expect(totals.byMode["auto-sleep"].sessions).toBe(0);
    totals = addSessionToTotals(totals, rec({ completed: true, durationSec: 12 }));
    expect(totals.byMode["auto-sleep"].sessions).toBe(1);
  });

  it("is immutable and can be rebuilt from the ring buffer on upgrade", () => {
    const empty = createEmptySessionTotals();
    addSessionToTotals(empty, rec({}));
    expect(empty.byMode["auto-sleep"].sessions).toBe(0);
    expect(buildTotalsFromRecords([rec({}), rec({ mode: "manual", completed: false, durationSec: 90 })]).byMode.manual.sessions).toBe(1);
  });

  it("sanitizes corrupt persisted data without throwing", () => {
    expect(sanitizeSessionTotals(null)).toEqual(createEmptySessionTotals());
    const s = sanitizeSessionTotals({
      sinceIso: "garbage",
      byMode: { "auto-sleep": { sessions: 3, completed: 9, totalSec: -5 }, focus: "x" },
    });
    expect(s.sinceIso).toBeNull();
    expect(s.byMode["auto-sleep"]).toEqual({ sessions: 3, completed: 3, totalSec: 0 });
    expect(s.byMode.focus).toEqual({ sessions: 0, completed: 0, totalSec: 0 });
  });
});

describe("i18n dictionary", () => {
  const placeholders = (s: string) => (s.match(/\{[a-z]+\}/g) ?? []).sort().join(",");

  it("pt and en share every key with identical placeholders", () => {
    const keys = Object.keys(MESSAGES.pt) as MsgKey[];
    expect(Object.keys(MESSAGES.en).sort()).toEqual([...keys].sort());
    for (const k of keys) {
      expect(MESSAGES.en[k].trim().length, k).toBeGreaterThan(0);
      expect(placeholders(MESSAGES.en[k]), k).toBe(placeholders(MESSAGES.pt[k]));
    }
  });

  it("never makes pseudoscientific sleep claims in any language (invariant #5)", () => {
    const banned = /brainwave|ondas cerebrais|delta wave|ondas delta|deep sleep|sono profundo|entrainment/i;
    for (const dict of Object.values(MESSAGES)) {
      for (const [k, v] of Object.entries(dict)) expect(banned.test(v), k).toBe(false);
    }
  });

  it("formats placeholders, durations and lock-screen titles", () => {
    expect(t("en", "blocksN", { n: 3 })).toBe("3 blocks");
    expect(formatDuration("pt", 45 * 60)).toBe("45 min");
    expect(formatDuration("en", 12)).toBe("< 1 min");
    expect(formatDuration("en", 0)).toBe("0 min");
    expect(formatDuration("en", 200 * 60)).toBe("3 h 20 min");
    expect(mediaTitle("pt", "pink")).toBe("Ruído Rosa");
    expect(mediaTitle("en", "pink")).toBe("Pink noise");
    expect(mediaTitle("en", "rain")).toBe("Rain");
  });
});
