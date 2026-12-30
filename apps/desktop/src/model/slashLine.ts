import type { Result } from "./result.js";

/** Undefined: `text` is another line. */
export function slashArgs(text: string, command: string): string | undefined {
  const found = new RegExp(`^\\s*/${command}(?:\\s+|$)`, "u").exec(text);
  return found === null ? undefined : text.slice(found[0].length);
}

/** What the words after a slash command ask for, or why they ask nothing sound. */
export type SlashRead<Request> = Result<Request>;
