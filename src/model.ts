import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { EnvHttpProxyAgent, fetch as undiciFetch } from "undici";
import { ExtractionSchema, RepairSchema, type Extraction, type Repair } from "./schema.js";
import { EXTRACT_SYSTEM, extractUserMessage, repairUserMessage, type FailedItem } from "./prompts.js";
import type { Usage } from "./cost.js";

export interface ModelCall<T> {
  /** Null when the call produced nothing usable (refusal, truncation, unparseable). */
  data: T | null;
  /** Why `data` is null, for the log. */
  failure?: string;
  model: string;
  usage: Usage;
  stopReason: string | null;
  latencyMs: number;
}

/** Anything that can read a recipe. Live Claude, a replay of saved responses, or a test double. */
export interface RecipeModel {
  readonly label: string;
  extract(recipe: string): Promise<ModelCall<Extraction>>;
  repair(recipe: string, failed: FailedItem[]): Promise<ModelCall<Repair>>;
}

/**
 * Node's built-in fetch ignores HTTPS_PROXY / HTTP_PROXY. When either is
 * set, route the SDK through undici's EnvHttpProxyAgent, which honours
 * them and NO_PROXY. Without a proxy set, the SDK's default fetch is used.
 */
function proxyOptions(): ConstructorParameters<typeof Anthropic>[0] {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (!proxy) return {};
  return {
    fetch: undiciFetch as unknown as typeof globalThis.fetch,
    fetchOptions: { dispatcher: new EnvHttpProxyAgent() } as Record<string, unknown>,
  };
}

export const DEFAULT_MODEL = "claude-opus-5-5";
type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface ClaudeOptions {
  model?: string;
  /** Extraction is a narrow task; low effort keeps thinking tokens (billed as output) small. */
  effort?: Effort;
  client?: Anthropic;
}

export class ClaudeModel implements RecipeModel {
  readonly label: string;
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly effort: Effort;

  constructor(opts: ClaudeOptions = {}) {
    this.model = opts.model ?? process.env.RECIPE_MODEL ?? DEFAULT_MODEL;
    this.effort = opts.effort ?? (process.env.RECIPE_EFFORT as Effort | undefined) ?? "low";
    // The SDK retries 429/5xx/connection errors itself (2 retries, backoff),
    // so this class only deals with the content of a successful response.
    this.client = opts.client ?? new Anthropic(proxyOptions());
    this.label = `${this.model} (effort ${this.effort})`;
  }

  extract(recipe: string): Promise<ModelCall<Extraction>> {
    return this.call(extractUserMessage(recipe), ExtractionSchema);
  }

  repair(recipe: string, failed: FailedItem[]): Promise<ModelCall<Repair>> {
    return this.call(repairUserMessage(recipe, failed), RepairSchema);
  }

  private async call<T>(
    userMessage: string,
    schema: typeof ExtractionSchema | typeof RepairSchema,
  ): Promise<ModelCall<T>> {
    const started = Date.now();
    const response = await this.client.beta.messages.parse({
      model: this.model,
      // A recipe's JSON is a few hundred tokens; this ceiling bounds the
      // worst-case cost of one call (8192 x $20/M = $0.16 on Opus 5.5).
      max_tokens: Number(process.env.RECIPE_MAX_OUTPUT_TOKENS ?? 8192),
      system: EXTRACT_SYSTEM,
      messages: [{ role: "user", content: userMessage }],
      output_config: { effort: this.effort, format: betaZodOutputFormat(schema) },
      // If a safety classifier declines (very unlikely for recipes), the API
      // re-runs the request on a suitable fallback model inside the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });

    const base = {
      model: response.model,
      usage: response.usage,
      stopReason: response.stop_reason,
      latencyMs: Date.now() - started,
    };
    if (response.stop_reason === "refusal") {
      return { ...base, data: null, failure: `model declined (${response.stop_details?.category ?? "no category"})` };
    }
    if (response.stop_reason === "max_tokens") {
      return { ...base, data: null, failure: "response was cut off at max_tokens" };
    }
    if (!response.parsed_output) {
      return { ...base, data: null, failure: "response did not parse against the schema" };
    }
    return { ...base, data: response.parsed_output as T };
  }
}
