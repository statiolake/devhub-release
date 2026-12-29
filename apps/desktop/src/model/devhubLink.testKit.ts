/** A whole one of what `model/devhubLink.ts` declares, for the tests that make them. */

import type { LinkableWorkspace } from "./devhubLink.js";
import type { LinkPlaces } from "./devhubLink.js";

/** A whole `LinkPlaces`: a test names what its case is about. */
export const aLinkPlaces = (over: Partial<LinkPlaces> = {}): LinkPlaces => ({
  workspaces: [],
  tasks: [],
  escalations: [],
  orchestrator: true,
  ...over,
});

/** A whole `LinkableWorkspace`: a test names what its case is about. */
export const aLinkableWorkspace = (
  over: Pick<LinkableWorkspace, "id" | "root"> & Partial<LinkableWorkspace>,
): LinkableWorkspace => ({
  agents: [],
  label: "app",
  location: { kind: "local" },
  ...over,
});
