import type { ChildIdentity } from "../../model/windowLayout";
import {
  anAgentId,
  aPageId,
  aPaneId,
  aPtyId,
  aWorkspaceId,
} from "../../model/ids.testKit";
import type { PageContent } from "../../model/page";

const paneOf =
  (content: (name: string) => PageContent) =>
  (name: string): ChildIdentity => ({
    kind: "page",
    workspaceId: aWorkspaceId("w"),
    paneId: aPaneId(`pane-${name}`),
    page: { id: aPageId(name), content: content(name) },
  });

/** Of the Agent, or on the terminal, of that name. */
export const agentPane = paneOf((name) => ({
  kind: "agent",
  agentId: anAgentId(name),
}));
export const terminalPane = paneOf((name) => ({
  kind: "terminal",
  ptyId: aPtyId(name),
}));
