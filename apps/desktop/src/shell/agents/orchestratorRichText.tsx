/**
 * The conversation's Markdown renderer, set up for the Orchestrator screen's
 * left pane — a task's request, an escalation's thread — where
 * nothing is a conversation: links, copies and diagrams go through the
 * bridge; a file it draws (`![…](path)`) is read on this Mac, relative to
 * `cwd`. A file path in it is a link when it names a file under any of the
 * task's folders (`bases`, first match wins), and opens in the editor of the
 * open Workspace that holds it — else in the Editor of the Orchestrator
 * row's Workspace.
 */

import { memo, useEffect, useMemo, useRef, type ReactNode } from "react";
import type { LinkTarget, WorkspaceRepositoryWire } from "../../ipc/contract";
import { knownRepositories } from "../../model/issueReferences";
import { Markdown } from "../conversation/Markdown";
import {
  AgentCwdProvider,
  ConversationActionsProvider,
  type ConversationActions,
} from "../conversation/ConversationContext";
import { PathLinks, PathLinksProvider } from "../conversation/pathLinks";
import {
  IssuePlaceProvider,
  type IssuePlace,
} from "../conversation/issueLinks";
import { useAgentsPart } from "./AgentsContext";
import { shellBridge } from "../window/bridge";
import "../conversation/conversation.css";

/**
 * Where a thread's file paths are looked for and opened, beyond its `cwd`:
 * the task's other folders, and the open Workspaces on this Mac.
 */
export interface ThreadPlaces {
  /** Folders on this Mac a relative path may be relative to, in order. */
  readonly bases: readonly string[];
  /** The open Workspaces on this Mac: a file under one opens in its editor. */
  readonly workspaces: readonly {
    readonly id: string;
    readonly root: string;
  }[];
  /**
   * The task's GitHub repository (`owner/repo`, from its linked Issues and
   * pull requests): where a bare `#12` in the text is numbered. Without one
   * a bare `#12` is plain text; `owner/repo#12` is a link either way.
   */
  readonly repository?: string;
}

const NO_PLACES: ThreadPlaces = { bases: [], workspaces: [] };

/**
 * Which of `paths` name a file on this Mac: relative to `cwd`, and then —
 * for the ones that did not — to each of `bases` in turn. An absolute path
 * is asked about once.
 */
export async function resolveInBases(
  resolve: (
    cwd: string | undefined,
    paths: readonly string[],
  ) => Promise<readonly (string | null)[]>,
  cwd: string | undefined,
  bases: readonly string[],
  paths: readonly string[],
): Promise<readonly (string | null)[]> {
  const found = [...(await resolve(cwd, paths))];
  for (const base of bases) {
    if (base === cwd) continue;
    const missing = paths.flatMap((path, index) =>
      found[index] === null && !path.startsWith("/") && !path.startsWith("~/")
        ? [index]
        : [],
    );
    if (missing.length === 0) break;
    const more = await resolve(
      base,
      missing.map((index) => paths[index]!),
    );
    missing.forEach((index, at) => {
      found[index] = more[at] ?? null;
    });
  }
  return found;
}

/** The open Workspace whose folder is the nearest one holding `path`. */
export function workspaceHolding(
  workspaces: ThreadPlaces["workspaces"],
  path: string,
): string | undefined {
  let best: { id: string; length: number } | undefined;
  for (const one of workspaces) {
    const root = one.root.replace(/\/+$/u, "");
    if (!path.startsWith(`${root}/`)) continue;
    if (best === undefined || root.length > best.length)
      best = { id: one.id, length: root.length };
  }
  return best?.id;
}

/**
 * What the conversation's renderer asks of the page, for an escalation's
 * thread: links, copies and diagrams through the bridge; a file path is
 * looked up in the task's folders (`places`).
 * Nothing here sends anything to an agent — the composer below is the
 * board's own.
 */
function useThreadActions(
  places: ThreadPlaces,
  reportFailure: (error: unknown) => void,
  linkTarget: LinkTarget | undefined,
): ConversationActions {
  return useMemo(() => {
    const bridge = shellBridge();
    const none = () =>
      Promise.reject(new Error("an escalation's thread sends nothing"));
    return {
      writeClipboard: (text) => bridge.writeClipboard(text),
      writeClipboardImage: (png) => bridge.writeClipboardImage(png),
      writeClipboardRich: (content) => bridge.writeClipboardRich(content),
      saveSlidesPdf: (request) => bridge.saveSlidesPdf(request),
      saveSlideImages: (request) => bridge.saveSlideImages(request),
      showContextMenu: (request) => bridge.showContextMenu(request),
      openLink: (url, where) => bridge.openLink(url, linkTarget, where),
      send: none,
      startEditingPending: none,
      editPending: none,
      stopEditingPending: none,
      removePending: none,
      sendPendingNow: none,
      instruct: none,
      rewind: none,
      cancelLimitResume: none,
      interrupt: none,
      stopTask: none,
      goal: none,
      runInBackground: none,
      answer: none,
      setSetting: none,
      cliDefaults: () => Promise.resolve(undefined),
      setCliDefault: none,
      profileChoices: () => Promise.resolve([]),
      switchProfile: none,
      openResume: () => undefined,
      openMcp: () => undefined,
      restart: none,
      saveDraft: () => Promise.resolve(),
      // On this Mac, through the conversation's own readers, whether or not
      // the agent is still there: an escalation's pictures are copied into
      // its own folder when it is raised.
      resolvePaths: (cwd, paths) =>
        resolveInBases(
          (base, some) => bridge.resolveEscalationPaths(base, some),
          cwd,
          places.bases,
          paths,
        ),
      readEmbedFile: (path) => bridge.readEscalationEmbed(path),
      embedSignature: (path) => bridge.escalationEmbedSignature(path),
      // In the Editor of the open Workspace that holds it, as a
      // `devhub:file` link goes; a file in none of them, in the Editor of
      // the Orchestrator row's Workspace.
      openFile: (path, range) => {
        const workspace = workspaceHolding(places.workspaces, path);
        if (workspace !== undefined)
          return bridge.openLinkedFile(workspace, path, range);
        return bridge.openOrchestratorFile(path, range);
      },
      // On this Mac, as the paths are found: in the browser of the open
      // Workspace that holds it, else the Orchestrator row's.
      openFileIn: (path, where) => {
        const workspace = workspaceHolding(places.workspaces, path);
        return bridge.openFileInBrowser(
          path,
          where,
          workspace === undefined ? undefined : { workspaceId: workspace },
        );
      },
      copyText: (text) => bridge.copyText(text),
      reportFailure,
    } satisfies ConversationActions;
  }, [places, reportFailure, linkTarget]);
}

/**
 * The thread's actions around what is no thread: a composer's attached
 * pictures, whose thumbnails open in the lightbox and copy and save from
 * their menu as a message's do (`ImageView`).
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
  /** Where else a path is looked for, and where a file opens. */
  readonly places?: ThreadPlaces;
  /** Where its links open: its task's Workspace (`taskLinkTarget`). */
  readonly linkTarget?: LinkTarget;
}

/**
 * The conversation's renderer, set up for a thread outside a conversation.
 * An escalation's pictures are drawn where its body places them, as any
 * picture in Markdown is: nothing is listed under it.
 *
 * Drawn again only when what it says changed: the board's every revision
 * hands down new objects, and the Markdown under it is the heaviest thing a
 * popover or a task page draws.
 */
export const RichText = memo(function RichText({
  source,
  cwd,
  places = NO_PLACES,
  linkTarget,
}: RichTextProps) {
  const reportFailure = useAgentsPart("reportFailure");
  const same = useSamePlaces(places);
  const actions = useThreadActions(same, reportFailure, linkTarget);
  // The clones DevHub knows (empty until the first round).
  const rows = useAgentsPart("repositoryStatus").workspaces;
  const issues = useMemo(
    () => issuePlaceOf(same.repository, rows),
    [same.repository, rows],
  );
  // What the links named is kept across a change of places: the new reader
  // starts from the old one's answers and checks them again in place.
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
    (before.places === after.places ||
      JSON.stringify(before.places) === JSON.stringify(after.places))
  );
}

/**
 * What a thread's references are resolved against: its task's repository
 * (`owner/repo`) for a bare `#12`, and the clones DevHub knows.
 */
function issuePlaceOf(
  repository: string | undefined,
  rows: readonly WorkspaceRepositoryWire[],
): IssuePlace {
  const [owner, name, ...rest] = (repository ?? "").split("/");
  const current =
    owner === undefined ||
    owner === "" ||
    name === undefined ||
    name === "" ||
    rest.length > 0
      ? undefined
      : { owner, repository: name };
  return { current, known: knownRepositories(rows), items: new Map() };
}

/**
 * `places` as long as it says the same: the board's every update builds it
 * again (`taskPlaces`), and a new object here made new actions and a new
 * path reader, which asked about every path again from nothing — each link
 * in an open popover drawn as plain text until main answered, then as a
 * link: the flicker on every update (the person: 「オーケストレーター側で
 * 更新があるたびにポップアップのリンクがちらつく」).
 */
function useSamePlaces(places: ThreadPlaces): ThreadPlaces {
  const kept = useRef(places);
  const key = JSON.stringify(places);
  const keptKey = useRef(key);
  if (keptKey.current !== key) {
    kept.current = places;
    keptKey.current = key;
  }
  return kept.current;
}
