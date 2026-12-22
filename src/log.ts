import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Append-only JSON Lines log: one line per model call and one per recipe.
 * Easy to grep, easy to load into a spreadsheet or DuckDB, and it never
 * rewrites history.
 */
export interface RunLogger {
  write(event: Record<string, unknown>): void;
}

export class JsonlLogger implements RunLogger {
  constructor(private readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
  }

  write(event: Record<string, unknown>): void {
    appendFileSync(this.path, JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n");
  }
}

export class MemoryLogger implements RunLogger {
  readonly events: Record<string, unknown>[] = [];
  write(event: Record<string, unknown>): void {
    this.events.push(event);
  }
}

export const DEFAULT_LOG_PATH = "logs/runs.jsonl";
