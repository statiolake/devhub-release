/**
 * What an MCP server is trusted as, in a person's words: on the trust
 * question, in Settings and in a notice.
 */

import type { HiddenValueWire, McpIdentityWire } from "../ipc/trust.js";

/** What is shown of a value: it, what of it is no secret, or that it is hidden. */
export function shownValue(value: string | HiddenValueWire): string {
  return typeof value === "string" ? value : (value.shown ?? "‹hidden›");
}

export function wordsLine(
  words: readonly (string | HiddenValueWire)[],
): string {
  return words.map(shownValue).join(" ");
}

/** What a server runs or connects to, in one line. */
export function identityTarget(identity: McpIdentityWire): string {
  return identity.transport === "http"
    ? shownValue(identity.url ?? "")
    : wordsLine([identity.command ?? "", ...(identity.args ?? [])]);
}
