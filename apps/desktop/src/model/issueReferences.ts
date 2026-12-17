/**
 * Which repository an Issue or pull request reference in a text means: the
 * one grammar every surface reads a reference by, and the one resolver every
 * surface asks (`docs/agent-gui.md`, "Issue and pull request references open
 * on GitHub").
 *
 * **Grammar.** `#12`, `repo#12` and `owner/repo#12`: `#` and a number, with a
 * repository's name before it or not, and an owner before that or not, inside
 * one word (`LINK_WORD`). It does not run on from a letter, digit, `/`, `.`,
 * `#`, `&`, `@` or `-` before it nor into a letter, digit or `_` after it,
 * and the number has no leading zero and at most ten digits. A word with
 * `://` in it is a URL and holds no reference; a github.com Issue or pull
 * request URL is not drawn by this (it is a link already) but says which
 * repository its number is in, as a reference that names one does.
 *
 * **Resolution**, in order, for each reference as it comes in the text:
 *
 * 1. `owner/repo#12` is as written.
 * 2. `repo#12` takes its owner from the clones on this machine
 *    (`IssueContext.known`): the one clone of that name; of several owners',
 *    the current repository's owner's; else it names nothing. Nothing is
 *    asked of GitHub.
 * 3. A bare `#12` whose number was written before with its repository (a URL,
 *    `repo#12`, `owner/repo#12`) is in that repository: the latest such
 *    mention when they differ.
 * 4. A bare `#12` next in sequence (11 or 13) to a number whose repository is
 *    known is in that one's, and is then known itself, so a run `#210 #211
 *    #212` after `acme/tracker#209` is all acme/tracker's. Of two neighbours
 *    in different repositories, the one mentioned latest.
 * 5. A bare `#12` nothing before it says anything about looks at what comes
 *    after it in the same text, by 3 and 4.
 * 6. Else it is in the current repository, and names nothing when there is
 *    none.
 *
 * A repository named nearby is not evidence by itself: `acme/tracker#7` then
 * `#300` leaves `#300` in the current repository. The person asked for the
 * number seen before and the number in sequence; "the last repository
 * mentioned" would move every number of a text the moment it names one
 * Issue elsewhere.
 *
 * What came before a text is its surface's to say (`IssueEvidence`): the
 * entries before it in a conversation, the document around it in Markdown.
 * The look-back is `LOOK_BACK` mentions.
 *
 * Pure.
 */

import {
  gitHubItemUrl,
  parseGitHubItemUrl,
  type GitHubItemKind,
  type IssueReference,
  parseGitHubRepositoryUrl,
  sameRepositoryName,
  type RepositoryReference,
} from "./github.js";

/**
 * A word a link is inside, a path's and a reference's alike: everything
 * that ends one is what ends a URL too (`urlText.ts`) — CJK punctuation and
 * full-width forms, and the other punctuation and symbols (`’ “” … → │`) —
 * beside ASCII's own.
 */
export const LINK_WORD =
  /[^\s"'`<>()[\]{},;|=*?\u2010-\u2bff\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/gu;

/** GitHub's spelling of a login: letters, digits, single hyphens. */
const OWNER = "[A-Za-z0-9](?:-?[A-Za-z0-9])*";
/** GitHub's spelling of a repository's name; none starts with a hyphen here (`-x#3` is an option's). */
const NAME = "(?!-)[\\w.-]+";

const REFERENCE = new RegExp(
  `(?<![\\w./#&@-])(?:(?:(?<owner>${OWNER})/)?(?<repository>${NAME}))?#(?<number>[1-9]\\d{0,9})(?!\\w)`,
  "gu",
);

const STRICT_OWNER = new RegExp(`^${OWNER}$`, "u");
const STRICT_NAME = new RegExp(`^${NAME}$`, "u");

/** A repository as a text names one: whole, by its name alone, or not at all. */
export type WrittenRepository =
  | { readonly owner: string | undefined; readonly repository: string }
  | undefined;

/** An Issue or pull request as a text names it, and the characters it covers. */
export interface IssueMention {
  readonly repository: WrittenRepository;
  readonly number: number;
  readonly start: number;
  readonly end: number;
  /** A github.com URL of it: evidence, and no reference to draw. */
  readonly url: boolean;
}

/** The references in one word (`LINK_WORD`) that starts at `start` of its text. */
export function issueReferencesInWord(
  word: string,
  start: number,
): readonly IssueMention[] {
  if (!word.includes("#")) return [];
  return [...word.matchAll(REFERENCE)].map((match) => {
    const { owner, repository, number } = match.groups ?? {};
    return {
      repository: repository === undefined ? undefined : { owner, repository },
      number: Number(number),
      start: start + match.index,
      end: start + match.index + match[0].length,
      url: false,
    };
  });
}

/** Every mention in `text`, in order: its references and its github.com URLs. */
export function issueMentions(text: string): readonly IssueMention[] {
  if (!text.includes("#") && !text.includes("github.com/")) return [];
  const mentions: IssueMention[] = [];
  for (const match of text.matchAll(LINK_WORD)) {
    const word = match[0];
    const scheme = word.search(/https?:\/\//iu);
    if (scheme < 0) {
      if (!word.includes("://"))
        mentions.push(...issueReferencesInWord(word, match.index));
      continue;
    }
    // The sentence's punctuation after a URL is not the URL's.
    const url = word.slice(scheme).replace(/[.:!]+$/u, "");
    const item = parseGitHubItemUrl(url);
    if (item === undefined) continue;
    mentions.push({
      repository: { owner: item.owner, repository: item.repository },
      number: item.number,
      start: match.index + scheme,
      end: match.index + scheme + url.length,
      url: true,
    });
  }
  return mentions;
}

/** What a reference is resolved against, beside what was written before it. */
export interface IssueContext {
  /** Where the Workspace or pane numbers its Issues, when it has a GitHub repository. */
  readonly current: RepositoryReference | undefined;
  /** The GitHub repositories cloned on this machine, as DevHub knows them. */
  readonly known: readonly RepositoryReference[];
}

/**
 * The GitHub repositories of the clones DevHub knows: each Workspace's
 * `origin`, and where it numbers its Issues (`upstream` in a fork), as the
 * repository status reads them. One fact, read here; no disk is searched.
 */
export function knownRepositories(
  rows: readonly {
    readonly repositoryUrl?: string;
    readonly issueRepository?: RepositoryReference;
  }[],
): readonly RepositoryReference[] {
  const known: RepositoryReference[] = [];
  const add = (one: RepositoryReference | undefined) => {
    if (one !== undefined && !known.some((had) => sameRepositoryName(had, one)))
      known.push(one);
  };
  for (const row of rows) {
    add(row.issueRepository);
    if (row.repositoryUrl !== undefined)
      add(parseGitHubRepositoryUrl(row.repositoryUrl));
  }
  return known;
}

/**
 * The mentions whose repository is known, latest first: what a text hands
 * the text after it.
 */
export type IssueEvidence =
  | {
      readonly repository: RepositoryReference;
      readonly number: number;
      readonly earlier: IssueEvidence;
    }
  | undefined;

/** How far back a bare number looks: this many mentions with a known repository. */
export const LOOK_BACK = 200;

/** Which rule of the resolution said so (the header's numbering). */
export type IssueRule = "written" | "clone" | "seen" | "sequence" | "current";

export interface IssueResolution {
  /** The repository the mention means, or `undefined`: it names nothing. */
  readonly repository: RepositoryReference | undefined;
  readonly by: IssueRule | undefined;
}

const NOTHING: IssueResolution = { repository: undefined, by: undefined };

/** `name`'s owner, from the clones: rule 2. */
function cloneNamed(
  name: string,
  context: IssueContext,
): RepositoryReference | undefined {
  const lower = name.toLowerCase();
  const all =
    context.current === undefined
      ? context.known
      : [context.current, ...context.known];
  const named: RepositoryReference[] = [];
  for (const one of all) {
    if (one.repository.toLowerCase() !== lower) continue;
    if (!named.some((had) => sameRepositoryName(had, one))) named.push(one);
  }
  if (named.length <= 1) return named[0];
  const owner = context.current?.owner.toLowerCase();
  return named.find((one) => one.owner.toLowerCase() === owner);
}

/** Rules 3 and 4 against `evidence`. */
function lookUp(evidence: IssueEvidence, number: number): IssueResolution {
  let next: RepositoryReference | undefined;
  let left = LOOK_BACK;
  for (let at = evidence; at !== undefined && left > 0; at = at.earlier) {
    left--;
    if (at.number === number) return { repository: at.repository, by: "seen" };
    if (next === undefined && Math.abs(at.number - number) === 1)
      next = at.repository;
  }
  return next === undefined ? NOTHING : { repository: next, by: "sequence" };
}

/**
 * What each of `mentions` (a text's, in order) means, and the evidence the
 * text leaves for what follows it.
 */
export function readIssueMentions(
  mentions: readonly IssueMention[],
  context: IssueContext,
  earlier: IssueEvidence = undefined,
): {
  readonly resolutions: readonly IssueResolution[];
  readonly evidence: IssueEvidence;
} {
  let evidence = earlier;
  const resolutions: IssueResolution[] = [];
  const known = (found: IssueResolution, number: number) => {
    if (found.repository !== undefined)
      evidence = { repository: found.repository, number, earlier: evidence };
    return found;
  };
  /** The bare numbers nothing before them said anything about. */
  let open: number[] = [];
  mentions.forEach((mention, index) => {
    const written = mention.repository;
    if (written === undefined) {
      const found = known(lookUp(evidence, mention.number), mention.number);
      if (found.repository === undefined) open.push(index);
      resolutions.push(found);
      return;
    }
    const repository =
      written.owner === undefined
        ? cloneNamed(written.repository, context)
        : { owner: written.owner, repository: written.repository };
    resolutions.push(
      known(
        repository === undefined
          ? NOTHING
          : {
              repository,
              by: written.owner === undefined ? "clone" : "written",
            },
        mention.number,
      ),
    );
  });
  // Rule 5: what the rest of the text says, until it says nothing more (a
  // number found is known, and may be the neighbour of another).
  for (let found = true; found && open.length > 0; ) {
    found = false;
    const still: number[] = [];
    for (const index of open) {
      const number = mentions[index]!.number;
      const later = known(lookUp(evidence, number), number);
      if (later.repository === undefined) still.push(index);
      else {
        resolutions[index] = later;
        found = true;
      }
    }
    open = still;
  }
  if (context.current !== undefined)
    for (const index of open)
      resolutions[index] = { repository: context.current, by: "current" };
  return { resolutions, evidence };
}

/** `owner/repo#12`, as a link's tooltip names what it resolved to. */
export function issueName(
  repository: RepositoryReference,
  number: number,
): string {
  return `${repository.owner}/${repository.repository}#${String(number)}`;
}

/** Whether `owner`, `repository` and `number` are spelled as GitHub spells them. */
function spelledAsGitHub(repository: RepositoryReference, number: number) {
  return (
    STRICT_OWNER.test(repository.owner) &&
    STRICT_NAME.test(repository.repository) &&
    !/^\.+$/u.test(repository.repository) &&
    Number.isSafeInteger(number) &&
    number >= 1
  );
}

/**
 * `items` as references a page asked about (`resolveItemKinds`): each an
 * owner, a repository and a number spelled as GitHub spells them, as a URL
 * is built of (`issueReferenceUrl`). Throws for anything else.
 */
export function itemReferencesOf(items: unknown): readonly IssueReference[] {
  if (!Array.isArray(items))
    throw new Error(`${JSON.stringify(items)} is not a list of references`);
  return items.map((item: unknown) => {
    const one = item as Partial<IssueReference> | null;
    if (
      typeof one?.owner !== "string" ||
      typeof one.repository !== "string" ||
      typeof one.number !== "number" ||
      !spelledAsGitHub(
        { owner: one.owner, repository: one.repository },
        one.number,
      )
    )
      throw new Error(`${JSON.stringify(item)} is not a GitHub reference`);
    return { owner: one.owner, repository: one.repository, number: one.number };
  });
}

/**
 * The page of `number` in `repository` on github.com (the only host DevHub
 * knows the shape of): a pull request's (`/pull/12`) when `kind` says it is
 * one, else `/issues/12`, which GitHub sends on to the pull request when 12
 * is one. `undefined` when the owner or the name is not spelled as GitHub
 * spells one: nothing else is ever put into a URL.
 */
export function issueReferenceUrl(
  repository: RepositoryReference,
  number: number,
  kind: GitHubItemKind | undefined,
): string | undefined {
  if (!spelledAsGitHub(repository, number)) return undefined;
  return gitHubItemUrl({ ...repository, number, kind: kind ?? "issue" });
}
