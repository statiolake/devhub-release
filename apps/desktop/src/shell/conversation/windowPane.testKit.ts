import type { PageId } from "../../model/pageId";
import type { ChildIdentity } from "../../model/windowLayout";
import { aWorkspaceId } from "../../model/ids.testKit";
import { type PageKind, kindPage } from "../../model/pageKinds";

const paneOf =
  (of: PageKind) =>
  (page: PageId): ChildIdentity => ({
    kind: "page",
    workspaceId: aWorkspaceId("w"),
    ...kindPage(of, page),
    pane: page,
  });

/** The region of a pane showing its own page, as the window names it. */
export const agentPane = paneOf("agent");
export const terminalPane = paneOf("terminal");
