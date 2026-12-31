/**
 * `devhub:` links on the Agents page, resolved against the document's snapshot
 * and board, so a chip names the place as it is now. Where a click goes is
 * `ipc/devhubLinkNavigation.ts`'s; `shell/conversation/DevhubLink.tsx` draws
 * them.
 */

import { useMemo, type ReactNode } from "react";
import {
  linkPlaces,
  navigateLink,
  type LinkNavigationPorts,
} from "../../ipc/devhubLinkNavigation";
import {
  DevhubLinksProvider,
  type DevhubLinkActs,
} from "../conversation/DevhubLink";
import { useAgentsPart } from "./AgentsContext";
import { useModel } from "../model/documentModel";
import { shellBridge } from "../window/bridge";

export { linkPlaces, navigateLink, type LinkNavigationPorts };

export function AgentsDevhubLinks({
  children,
}: {
  readonly children: ReactNode;
}) {
  const dispatch = useAgentsPart("dispatch");
  const reportFailure = useAgentsPart("reportFailure");
  // A new object only when one of the places moved, not with every snapshot.
  const places = useModel(["snapshot", "board"], ({ snapshot, board }) =>
    linkPlaces(snapshot, board),
  );
  const value = useMemo<DevhubLinkActs>(() => {
    const ports: LinkNavigationPorts = {
      dispatch,
      openLinkedFile: (workspaceId, path, range) =>
        shellBridge().openLinkedFile(workspaceId, path, range),
      sessionAgent: (sessionId) => shellBridge().devhubSessionAgent(sessionId),
    };
    return {
      places,
      navigate: (target) => navigateLink(target, ports),
      sessionAgent: ports.sessionAgent,
      agentNow: (name) => shellBridge().devhubAgentNow(name),
      closed: (ref) => shellBridge().devhubClosed(ref),
      reportFailure,
      copyLink: (link, markdown) =>
        shellBridge().copyDevhubLink(link, markdown),
      showContextMenu: (request) => shellBridge().showContextMenu(request),
      openFileIn: (path, where, workspaceId) =>
        shellBridge().openFileInBrowser(path, where, { workspaceId }),
    };
  }, [places, dispatch, reportFailure]);
  return <DevhubLinksProvider value={value}>{children}</DevhubLinksProvider>;
}
