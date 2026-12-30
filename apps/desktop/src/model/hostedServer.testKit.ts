import type { HostedServer } from "./hostedServer.js";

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
