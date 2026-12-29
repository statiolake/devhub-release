import type { PageId } from "../../model/pageId";
import type { ChildIdentity } from "../../model/windowLayout";
import { aWorkspaceId } from "../../model/ids.testKit";

export const agentPane = (page: PageId): ChildIdentity => ({
  kind: "page",
  workspaceId: aWorkspaceId("w"),
  of: "agent",
  page,
  pane: page,
});
