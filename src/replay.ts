import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Extraction, Repair } from "./schema.js";
import type { ModelCall, RecipeModel } from "./model.js";
import type { FailedItem } from "./prompts.js";

/**
 * A saved conversation with the model for one recipe: the extraction response
 * followed by each repair response, in order.
 *
 * `source` says where it came from. "recorded" files were written by a live
 * run with `--record`. "scripted" files were written by hand so the pipeline
 * can be run and demoed with no API key; they are not real model output.
 */
export interface Recording {
  source: "recorded" | "scripted";
  model: string;
  extract: Omit<ModelCall<Extraction>, "latencyMs"> & { latencyMs?: number };
  repairs: (Omit<ModelCall<Repair>, "latencyMs"> & { latencyMs?: number })[];
}

/** Plays a recording back call by call. No network, no cost. */
export class ReplayModel implements RecipeModel {
  readonly label: string;
  private repairIndex = 0;

  constructor(private readonly recording: Recording) {
    this.label =
      recording.source === "scripted"
        ? "replay of scripted responses (hand-written, not real model output)"
        : `replay of recorded ${recording.model} responses`;
  }

  static fromFile(path: string): ReplayModel {
    return new ReplayModel(JSON.parse(readFileSync(path, "utf8")) as Recording);
  }

  async extract(_recipe: string): Promise<ModelCall<Extraction>> {
    this.repairIndex = 0;
    return { latencyMs: 0, ...this.recording.extract };
  }

  async repair(_recipe: string, _failed: FailedItem[]): Promise<ModelCall<Repair>> {
    const next = this.recording.repairs[this.repairIndex++];
    if (!next) {
      return {
        data: null,
        failure: "recording has no more repair responses",
        model: this.recording.model,
        usage: { input_tokens: 0, output_tokens: 0 },
        stopReason: null,
        latencyMs: 0,
      };
    }
    return { latencyMs: 0, ...next };
  }
}

/** Wraps a live model and saves every response so the run can be replayed exactly. */
export class RecordingModel implements RecipeModel {
  readonly label: string;
  private recording: Recording | null = null;

  constructor(
    private readonly inner: RecipeModel,
    private readonly path: string,
  ) {
    this.label = `${inner.label}, recording to ${path}`;
  }

  async extract(recipe: string): Promise<ModelCall<Extraction>> {
    const call = await this.inner.extract(recipe);
    this.recording = { source: "recorded", model: call.model, extract: call, repairs: [] };
    this.save();
    return call;
  }

  async repair(recipe: string, failed: FailedItem[]): Promise<ModelCall<Repair>> {
    const call = await this.inner.repair(recipe, failed);
    this.recording?.repairs.push(call);
    this.save();
    return call;
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.recording, null, 2) + "\n");
  }
}
