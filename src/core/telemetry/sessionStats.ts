import type { ModeTotals, PlaybackMode, SessionRecord, SessionTotals } from "../types.ts";

/** Sessions shorter than this that did not complete are treated as accidental taps. */
export const MIN_COUNTED_SESSION_SEC = 60;

const MODES: readonly PlaybackMode[] = ["auto-sleep", "focus", "manual"];

export function createEmptySessionTotals(): SessionTotals {
  const zero: ModeTotals = { sessions: 0, completed: 0, totalSec: 0 };
  return {
    sinceIso: null,
    lastEndedIso: null,
    byMode: { "auto-sleep": zero, focus: zero, manual: zero },
  };
}

export function isCountedSession(record: SessionRecord): boolean {
  return record.completed || record.durationSec >= MIN_COUNTED_SESSION_SEC;
}

/** Pure, immutable accumulation of one finished session into lifetime totals. */
export function addSessionToTotals(totals: SessionTotals, record: SessionRecord): SessionTotals {
  if (!isCountedSession(record)) return totals;
  const prev = totals.byMode[record.mode];
  return {
    sinceIso: totals.sinceIso ?? record.startedAtIso,
    lastEndedIso: record.endedAtIso,
    byMode: {
      ...totals.byMode,
      [record.mode]: {
        sessions: prev.sessions + 1,
        completed: prev.completed + (record.completed ? 1 : 0),
        totalSec: prev.totalSec + Math.max(0, record.durationSec),
      },
    },
  };
}

export function buildTotalsFromRecords(records: readonly SessionRecord[]): SessionTotals {
  return records.reduce(addSessionToTotals, createEmptySessionTotals());
}

function asCount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}

function asIso(v: unknown): string | null {
  return typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null;
}

/** Defensive parse of persisted totals (corrupt/old data degrades to zeros, never throws). */
export function sanitizeSessionTotals(raw: unknown): SessionTotals {
  const empty = createEmptySessionTotals();
  if (!raw || typeof raw !== "object") return empty;
  const obj = raw as Record<string, unknown>;
  const byModeRaw = (obj.byMode ?? {}) as Record<string, unknown>;
  const byMode = { ...empty.byMode };
  for (const mode of MODES) {
    const m = (byModeRaw[mode] ?? {}) as Record<string, unknown>;
    const sessions = asCount(m.sessions);
    byMode[mode] = {
      sessions,
      completed: Math.min(sessions, asCount(m.completed)),
      totalSec: asCount(m.totalSec),
    };
  }
  return { sinceIso: asIso(obj.sinceIso), lastEndedIso: asIso(obj.lastEndedIso), byMode };
}

/** Completion share in [0, 1], or null when the mode was never used. */
export function completionRate(totals: ModeTotals): number | null {
  return totals.sessions > 0 ? totals.completed / totals.sessions : null;
}
