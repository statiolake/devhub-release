import type { LinkableWorkspace } from "./devhubLink.js";
import type { LinkPlaces } from "./devhubLink.js";

export const aLinkPlaces = (over: Partial<LinkPlaces> = {}): LinkPlaces => ({
  workspaces: [],
  tasks: [],
  escalations: [],
  orchestrator: true,
  ...over,
});

export const aLinkableWorkspace = (
  over: Pick<LinkableWorkspace, "id" | "root"> & Partial<LinkableWorkspace>,
): LinkableWorkspace => ({
  agents: [],
  label: "app",
  location: { kind: "local" },
  ...over,
});
