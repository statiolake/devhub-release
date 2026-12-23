/**
 * GitHub Issue and pull request references in the conversation, drawn as
 * links to them on GitHub.
 *
 * Which repository a reference means is the model's to say
 * (`model/issueReferences.ts`: the grammar and the resolution, one for every
 * surface). This side hands it what it resolves against: the Workspace's
 * repository and the clones DevHub knows (`IssuePlace`), and what was
 * written before the text (`IssueEvidenceProvider`: the entries before it in
 * a conversation, `issueHistory.ts`; the document around it in Markdown,
 * `IssueDocument`).
 *
 * Which of the two it is — a pull request or an Issue, numbered alike — is
 * what DevHub already knows of the Workspace's own Issue and pull request
 * (`IssuePlace.items`), and for every other number what main read of GitHub
 * (`itemKinds.ts`), asked after the link is drawn: the link takes the pull
 * request's mark and opens `https://github.com/owner/repo/pull/12`, or the
 * Issue's and `/issues/12`. Until that is known it has no mark and opens
 * `/issues/12`, which GitHub sends on to the pull request when 12 is one.
 * It opens in the default browser through the page's `openLink`. Its
 * tooltip names what it resolved to (`owner/repo#12`), so a guess is read
 * before it is followed. A title is shown only for the numbers DevHub
 * already knows the title of — the Workspace's own Issue and pull request.
 */

import {
  createContext,
  useContext,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import type { WorkspaceRepositoryWire } from "../../ipc/repositoryStatus";
import {
  sameRepositoryName,
  type GitHubItemKind,
  type RepositoryReference,
  issueName,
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
import { linkMenuHandlers, urlMenu } from "./linkMenu";

/** What DevHub already knows of a number: its title, and which of the two it is. */
export interface KnownNumber {
  readonly title: string;
  readonly kind: GitHubItemKind;
}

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
  row: WorkspaceRepositoryWire | undefined,
  rows: readonly WorkspaceRepositoryWire[],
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

/** What was written before the text drawn inside it (`IssueEvidence`). */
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
  /** The document's mentions, in order (`issueMentions` of its source). */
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

/** A reference of a text as it is drawn: what it resolved to. */
export interface IssueTarget {
  readonly repository: RepositoryReference;
  readonly number: number;
}

/**
 * The repository each reference of `text` means, by where the reference
 * starts in it; none for a reference that names nothing. `wanted`: the text
 * has a reference to draw.
 */
export function useIssueTargets(
  text: string,
  wanted: boolean,
): ReadonlyMap<number, IssueTarget> {
  const place = useContext(IssuePlaceContext);
  const earlier = useContext(IssueEvidenceContext);
  return useMemo(() => {
    const targets = new Map<number, IssueTarget>();
    if (!wanted) return targets;
    const mentions: readonly IssueMention[] = issueMentions(text);
    const { resolutions } = readIssueMentions(mentions, place, earlier);
    mentions.forEach((mention, index) => {
      const repository = resolutions[index]?.repository;
      if (repository !== undefined && !mention.url)
        targets.set(mention.start, { repository, number: mention.number });
    });
    return targets;
  }, [text, wanted, place, earlier]);
}

/**
 * `children` as a link to the Issue or pull request `target`; as themselves
 * when the reference names nothing.
 */
export function IssueLink({
  target,
  children,
}: {
  readonly target: IssueTarget | undefined;
  readonly children: ReactNode;
}) {
  const place = useContext(IssuePlaceContext);
  const { openLink, reportFailure, showContextMenu, copyText } =
    useConversationActions();
  const known =
    target !== undefined &&
    place.current !== undefined &&
    sameRepositoryName(place.current, target.repository)
      ? place.items.get(target.number)
      : undefined;
  // Asked of main only for a number the page does not know already.
  const read = useItemKind(
    target === undefined || known !== undefined
      ? undefined
      : {
          owner: target.repository.owner,
          repository: target.repository.repository,
          number: target.number,
        },
  );
  const kind =
    known?.kind ?? (read === "issue" || read === "pull" ? read : undefined);
  const url =
    target === undefined
      ? undefined
      : issueReferenceUrl(target.repository, target.number, kind);
  if (target === undefined || url === undefined) return <>{children}</>;
  const menu = linkMenuHandlers(
    () => urlMenu(url, { openLink, copyText }),
    showContextMenu,
    reportFailure,
  );
  // The one item link. Its state is not known here (nothing is asked of
  // GitHub but which of the two it is), so its glyph is the quiet one; none
  // while that is not known either.
  return (
    <ItemLink
      url={url}
      glyph={
        kind === "pull"
          ? "pullRequest"
          : kind === "issue"
            ? "issueOpen"
            : undefined
      }
      state={undefined}
      number={children}
      title={known?.title}
      names={issueName({ ...target.repository, number: target.number })}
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
