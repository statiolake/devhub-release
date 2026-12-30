/**
 * The conversation's Markdown renderer, set up for the Orchestrator's board (a
 * task's request, an escalation's body), where nothing is a conversation. Where
 * its paths and files are looked for is `docs/orchestrator.md`, "Pictures".
 */

import type { WorkspaceWire } from "../../ipc/appShell";
import type { RepositoryReference } from "../../model/github.js";
import { useSameShape } from "../useSameShape";
import { sameJson } from "../../model/jsonValue";
import type { WorkspaceId } from "../../model/ids";
import { noAgentActions } from "../conversation/agentAsks";
import { pageActions } from "../conversation/pageActions";
import { memo, useEffect, useMemo, useRef, type ReactNode } from "react";
import type { LinkTarget } from "../../ipc/links";
import { knownRepositories } from "../../model/issueReferences";
import { Markdown } from "../conversation/Markdown";
import { NO_ISSUE_PLACE } from "../conversation/issueLinks";
import {
  AgentCwdProvider,
  ConversationActionsProvider,
  type ConversationActions,
} from "../conversation/ConversationContext";
import { PathLinks, PathLinksProvider } from "../conversation/pathLinks";
import { IssuePlaceProvider } from "../conversation/issueLinks";
import { useAgentsPart } from "./AgentsContext";
import { shellBridge } from "../window/bridge";
import { nearestHolding } from "../../model/pathWithin";
import { stripSlashes } from "../../model/pathNames";
import "../conversation/conversation.css";
import { resolveInFolders } from "../../model/foldersInTurn";

/** Where a thread's file paths are looked for and opened, beyond its `cwd`. */
export interface ThreadPlaces {
  /** Folders on this Mac a relative path may be relative to, in order. */
  readonly bases: readonly string[];
  /** The open ones on this Mac. */
  readonly workspaces: readonly Pick<WorkspaceWire, "id" | "root">[];
  /**
   * The one of the task's linked Issues and pull requests: where a bare `#12`
   * in the text is numbered. Without one a bare `#12` is plain text.
   */
  readonly repository?: RepositoryReference;
}

const NO_PLACES: ThreadPlaces = { bases: [], workspaces: [] };

/** The nearest one: a Workspace's own folder is in the one around it. */
export function workspaceHolding(
  workspaces: ThreadPlaces["workspaces"],
  path: string,
): WorkspaceId | undefined {
  return nearestHolding(
    path,
    workspaces.filter((one) => stripSlashes(one.root) !== path),
    (one) => stripSlashes(one.root),
  )?.id;
}

/**
 * Nothing here sends anything to an agent: the composer below is the board's
 * own.
 */
function useThreadActions(
  places: ThreadPlaces,
  reportFailure: (error: unknown) => void,
  linkTarget: LinkTarget | undefined,
): ConversationActions {
  return useMemo(() => {
    const bridge = shellBridge();
    return {
      ...noAgentActions(() =>
        Promise.reject(new Error("an escalation's thread sends nothing")),
      ),
      ...pageActions(),
      openLink: (url, where) => bridge.openLink(url, linkTarget, where),
      // On this Mac, whether or not the agent is still there: an escalation's
      // pictures are copied into its own folder when it is raised.
      resolvePaths: (cwd, paths) =>
        resolveInFolders(
          (base, some) => bridge.resolveEscalationPaths(base, some),
          cwd,
          places.bases,
          paths,
        ),
      readEmbedFile: (path) => bridge.readEscalationEmbed(path),
      embedSignature: (path) => bridge.escalationEmbedSignature(path),
      openFile: (path, range) => {
        const workspace = workspaceHolding(places.workspaces, path);
        if (workspace !== undefined)
          return bridge.openLinkedFile(workspace, path, range);
        return bridge.openOrchestratorFile(path, range);
      },
      // In the browser of the open Workspace that holds it, else the
      // Orchestrator row's.
      openFileIn: (path, where) => {
        const workspace = workspaceHolding(places.workspaces, path);
        return bridge.openFileInBrowser(
          path,
          where,
          workspace === undefined ? undefined : { workspaceId: workspace },
        );
      },
      reportFailure,
    } satisfies ConversationActions;
  }, [places, reportFailure, linkTarget]);
}

/**
 * For a composer's attached pictures, whose thumbnails open in the lightbox and
 * copy and save from their menu as a message's do (`ImageView`).
 */
export function ThreadActions({ children }: { readonly children: ReactNode }) {
  const reportFailure = useAgentsPart("reportFailure");
  const actions = useThreadActions(NO_PLACES, reportFailure, undefined);
  return (
    <ConversationActionsProvider value={actions}>
      {children}
    </ConversationActionsProvider>
  );
}

interface RichTextProps {
  readonly source: string;
  /** What a relative path in it is relative to first. */
  readonly cwd?: string;
  readonly places?: ThreadPlaces;
  /** Its task's Workspace (`taskLinkTarget`). */
  readonly linkTarget?: LinkTarget;
}

/**
 * Drawn again only when what it says changed: the board's every revision hands
 * down new objects, and the Markdown under it is the heaviest thing a popover
 * or a task page draws.
 */
export const RichText = memo(function RichText({
  source,
  cwd,
  places = NO_PLACES,
  linkTarget,
}: RichTextProps) {
  const reportFailure = useAgentsPart("reportFailure");
  const same = useSameShape(places);
  const actions = useThreadActions(same, reportFailure, linkTarget);
  // Empty until the first round.
  const rows = useAgentsPart("repositoryStatus").workspaces;
  const issues = useMemo(
    () => ({
      ...NO_ISSUE_PLACE,
      current: same.repository,
      known: knownRepositories(rows),
    }),
    [same.repository, rows],
  );
  const previous = useRef<PathLinks | undefined>(undefined);
  const links = useMemo(() => {
    const next = new PathLinks(actions.resolvePaths, actions.reportFailure);
    return previous.current === undefined ? next : next.adopt(previous.current);
  }, [actions]);
  useEffect(() => {
    previous.current = links;
  }, [links]);
  return (
    <ConversationActionsProvider value={actions}>
      <PathLinksProvider value={links}>
        <AgentCwdProvider value={cwd}>
          <IssuePlaceProvider value={issues}>
            <Markdown source={source} streaming={false} />
          </IssuePlaceProvider>
        </AgentCwdProvider>
      </PathLinksProvider>
    </ConversationActionsProvider>
  );
}, sameRichText);

function sameRichText(before: RichTextProps, after: RichTextProps): boolean {
  return (
    before.source === after.source &&
    before.cwd === after.cwd &&
    sameJson(before.linkTarget, after.linkTarget) &&
    (before.places === after.places || sameJson(before.places, after.places))
  );
}
