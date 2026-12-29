/** The packages MCP servers of the tests run. */

import type { McpPackage } from "./mcpIdentity.js";

/** `spec` by npx, which is pinned if it names a version, as npm resolved it. */
export function anNpxPackage(
  spec: string,
  { version, digest }: { readonly version: string; readonly digest: string },
): McpPackage {
  const at = spec.indexOf("@", 1);
  return {
    launcher: "npx",
    ecosystem: "npm",
    spec,
    name: at === -1 ? spec : spec.slice(0, at),
    pinned: at !== -1,
    resolved: { kind: "resolved", version, digest, from: "npm view" },
  };
}
