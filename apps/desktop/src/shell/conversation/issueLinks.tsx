/**
 * GitHub Issue and pull request references in the conversation, drawn as links
 * to them on GitHub (docs/agent-gui.md, "Issue and pull request references open
 * on GitHub"). This side hands it what it resolves against: the Workspace's
 * repository and the clones DevHub knows (`IssuePlace`), and what was written
 * before the text (`IssueEvidenceProvider`: the entries before it in a
 * conversation, `issueHistory.tsx`; the document around it in Markdown,
 * `IssueDocument`).
 */

import { isOneOf } from "../../model/oneOf";
import type { WorkspaceRepository } from "../../model/workspaceRepository";
import {
  createContext,
  useContext,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import {
  sameRepositoryName,
  type KnownItem,
  issueName,
  type IssueReference,
  GITHUB_ITEM_KINDS,
} from "../../model/github";
import {
  issueMentions,
  issueReferenceUrl,
  knownRepositories,
  readIssueMentions,
  type IssueContext,
  type IssueEvidence,
  type IssueMention,
} from "../../model/issueReferences";
import { useConversationActions } from "./ConversationContext";
import { useItemKind } from "./itemKinds";
import { ItemLink } from "../agents/ItemRow";
import { itemGlyph } from "../components/itemGlyph";
import { linkMenuHandlers, urlMenu } from "./linkMenu";

export type KnownNumber = Pick<KnownItem, "title" | "kind">;

/** What a reference here is resolved against, and the items already known. */
export interface IssuePlace extends IssueContext {
  /** By number, in `current`: the Workspace's Issue and pull request, as last read. */
  readonly items: ReadonlyMap<number, KnownNumber>;
}

/** A place with no repository and no clone known: only `owner/repo#12` is a link. */
export const NO_ISSUE_PLACE: IssuePlace = {
  current: undefined,
  known: [],
  items: new Map(),
};

/**
 * The Workspace's row of the repository status as its references read it,
 * among every Workspace's (`rows`: the clones DevHub knows).
 */
export function issuePlaceOf(
  row: WorkspaceRepository | undefined,
  rows: readonly WorkspaceRepository[],
): IssuePlace {
  const items = new Map<number, KnownNumber>();
  if (row?.issueRepository !== undefined) {
    if (row.issue)
      items.set(row.issue.number, { title: row.issue.title, kind: "issue" });
    if (row.pullRequest)
      items.set(row.pullRequest.number, {
        title: row.pullRequest.title,
        kind: "pull",
      });
  }
  return {
    current: row?.issueRepository,
    known: knownRepositories(rows),
    items,
  };
}

const IssuePlaceContext = createContext<IssuePlace>(NO_ISSUE_PLACE);

export const IssuePlaceProvider = IssuePlaceContext.Provider;

const IssueEvidenceContext = createContext<IssueEvidence>(undefined);

export const IssueEvidenceProvider = IssueEvidenceContext.Provider;

/**
 * One document's mentions as evidence for every line of it, on top of what
 * came before the document: a number is read by the whole of the document it
 * is in. The evidence is the same object for as long as the document
 * mentions the same things, so a streaming answer does not draw its links
 * again with each word.
 */
export function IssueDocument({
  mentions,
  children,
}: {
  readonly mentions: readonly IssueMention[];
  readonly children: ReactNode;
}) {
  const place = useContext(IssuePlaceContext);
  const earlier = useContext(IssueEvidenceContext);
  const said = mentions
    .map(
      (one) =>
        `${one.repository?.owner ?? ""}/${one.repository?.repository ?? ""}#${one.number}`,
    )
    .join(" ");
  const kept = useRef<
    | {
        readonly said: string;
        readonly place: IssuePlace;
        readonly earlier: IssueEvidence;
        readonly evidence: IssueEvidence;
      }
    | undefined
  >(undefined);
  if (
    kept.current?.said !== said ||
    kept.current.place !== place ||
    kept.current.earlier !== earlier
  )
    kept.current = {
      said,
      place,
      earlier,
      evidence: readIssueMentions(mentions, place, earlier).evidence,
    };
  return (
    <IssueEvidenceProvider value={kept.current.evidence}>
      {children}
    </IssueEvidenceProvider>
  );
}

/**
 * The repository each reference of `text` means, by where the reference
 * starts in it; none for a reference that names nothing. `wanted`: the text
 * has a reference to draw.
 */
export function useIssueTargets(
  text: string,
  wanted: boolean,
): ReadonlyMap<number, IssueReference> {
  const place = useContext(IssuePlaceContext);
  const earlier = useContext(IssueEvidenceContext);
  return useMemo(() => {
    const targets = new Map<number, IssueReference>();
    if (!wanted) return targets;
    const mentions: readonly IssueMention[] = issueMentions(text);
    const { resolutions } = readIssueMentions(mentions, place, earlier);
    mentions.forEach((mention, index) => {
      const repository = resolutions[index]?.repository;
      if (repository !== undefined && !mention.url)
        targets.set(mention.start, { ...repository, number: mention.number });
    });
    return targets;
  }, [text, wanted, place, earlier]);
}

export function IssueLink({
  target,
  children,
}: {
  readonly target: IssueReference | undefined;
  readonly children: ReactNode;
}) {
  const place = useContext(IssuePlaceContext);
  const actions = useConversationActions();
  const { openLink, reportFailure, copyText } = actions;
  const known =
    target !== undefined &&
    place.current !== undefined &&
    sameRepositoryName(place.current, target)
      ? place.items.get(target.number)
      : undefined;
  const read = useItemKind(
    target === undefined || known !== undefined ? undefined : target,
  );
  const kind =
    known?.kind ?? (isOneOf(GITHUB_ITEM_KINDS, read) ? read : undefined);
  const url =
    target === undefined
      ? undefined
      : issueReferenceUrl(target, target.number, kind);
  if (target === undefined || url === undefined) return <>{children}</>;
  const menu = linkMenuHandlers(
    () => urlMenu(url, { openLink, copyText }),
    actions,
  );
  // Its state is not known here (nothing is asked of GitHub but which of the
  // two it is), so its glyph is the quiet one.
  return (
    <ItemLink
      url={url}
      glyph={kind === undefined ? undefined : itemGlyph({ ...target, kind })}
      read={false}
      number={children}
      title={known?.title}
      names={issueName(target)}
      menu={{
        // The view is the Agents page, and a tool call's row stays as it
        // was: the link is followed outside DevHub and nothing else happens.
        open: () => {
          void openLink(url).catch(reportFailure);
        },
        onContextMenu: menu.onContextMenu,
        onKeyDown: menu.onKeyDown,
      }}
    />
  );
}
