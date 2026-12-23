/**
 * Loads .env from the working directory into process.env, if the file exists.
 * Import this first in every entry point (server, CLI, eval). Variables
 * already set in the shell win over the file.
 */
import { existsSync } from "node:fs";

if (existsSync(".env")) {
  const before = { ...process.env };
  process.loadEnvFile(".env");
  for (const [k, v] of Object.entries(before)) if (v !== undefined && v !== "") process.env[k] = v;
}

/** True when a credential the Anthropic SDK can use is set (an empty value doesn't count). */
export function hasAnthropicCredential(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim() || process.env.ANTHROPIC_AUTH_TOKEN?.trim());
}
