/** A whole one of what `model/extensions/status.ts` declares, for the tests that make them. */

import type { ExtensionStatus } from "./status.js";

/** A whole `ExtensionStatus`: a test names what its case is about. */
export const anExtensionStatus = (
  over: Partial<ExtensionStatus> = {},
): ExtensionStatus => ({
  repository: "me/docker.devhub",
  state: "installed",
  version: "v1.0.0",
  enabled: true,
  problems: [],
  ...over,
});
