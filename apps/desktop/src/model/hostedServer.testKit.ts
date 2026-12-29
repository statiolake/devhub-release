/** A whole one of what `model/hostedServer.ts` declares, for the tests that make them. */

import type { HostedServer } from "./hostedServer.js";

/** A whole `HostedServer`: a test names what its case is about. */
export const aHostedServer = (
  over: Partial<HostedServer> = {},
): HostedServer => ({
  name: "fake",
  source: { kind: "settings" },
  command: ["pyright-langserver", "--stdio"],
  languages: ["python"],
  rootMarkers: [],
  rootRequired: false,
  disable: [],
  settings: {},
  initOptions: {},
  ...over,
});
