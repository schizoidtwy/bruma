import type { ActiveEngineKind, PlaybackMode, SessionRecord } from "../types.ts";

export const MAX_SESSION_HISTORY = 5;

export interface RecordSessionInput {
  readonly mode: PlaybackMode;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
  readonly engine: ActiveEngineKind;
  readonly maxDriftMs: number;
  readonly audioErrors: number;
  readonly completed: boolean;
  readonly endReason: SessionRecord["endReason"];
}

/**
 * Pure fixed-size ring buffer storing the last 5 playback sessions for overnight/focus audits.
 */
export class SessionHistory {
  private readonly items: SessionRecord[] = [];
  private readonly capacity: number;

  constructor(initial: readonly SessionRecord[] = [], capacity = MAX_SESSION_HISTORY) {
    this.capacity = Math.max(1, capacity);
    for (const item of initial.slice(-this.capacity)) {
      this.items.push(item);
    }
  }

  add(input: RecordSessionInput): SessionRecord {
    const durationSec = Math.max(0, Math.round((input.endedAtMs - input.startedAtMs) / 1000));
    const record: SessionRecord = {
      id: `${input.startedAtMs}-${this.items.length + 1}`,
      mode: input.mode,
      startedAtIso: new Date(input.startedAtMs).toISOString(),
      endedAtIso: new Date(input.endedAtMs).toISOString(),
      durationSec,
      engine: input.engine,
      maxDriftMs: Math.max(0, Math.round(input.maxDriftMs)),
      audioErrors: Math.max(0, input.audioErrors),
      completed: input.completed,
      endReason: input.endReason,
    };

    if (this.items.length >= this.capacity) {
      this.items.shift();
    }
    this.items.push(record);
    return record;
  }

  list(): readonly SessionRecord[] {
    return [...this.items];
  }

  clear(): void {
    this.items.length = 0;
  }
}
