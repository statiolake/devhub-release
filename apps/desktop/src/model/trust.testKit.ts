/** A whole one of what `model/trust.ts` declares, for the tests that make them. */

import { aWorkspaceId } from "./ids.testKit.js";
import type { UntrustedFolder } from "./trust.js";

/** A whole `UntrustedFolder`: a test names what its case is about. */
export const anUntrustedFolder = (
  over: Partial<UntrustedFolder> = {},
): UntrustedFolder => ({
  workspace: aWorkspaceId("w1"),
  folder: "/home/user/new",
  own: true,
  files: [".vscode/settings.json"],
  servers: [],
  extensions: [],
  trust: { unknown: "git が見つかりません" },
  ...over,
});
