/**
 * File paths in the conversation, drawn as links that open the file in the
 * editor (docs/agent-gui.md, "File paths are links").
 *
 * A word is a link when its spelling says it could be a path (`textLinks.ts`)
 * *and* main says it names a file on the Agent's machine. Until main has
 * answered, a candidate is drawn as the text it is, so a link appears where one
 * belongs and nothing else moves. A file, once found, stays a link for as long
 * as the conversation is on the page, until following it fails (`PathLink`).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AskedInBatches } from "./askedInBatches";
import {
  useAgentCwd,
  useConversationActions,
  useWithin,
} from "./ConversationContext";
import { pathWithRange, type PathCandidate } from "./textLinks";
import { fileMenu, linkMenuHandlers } from "./linkMenu";
import { fileNotFoundError } from "../failure";
import { isAbsoluteOrBelowHome } from "../../model/homePath";
import { OPEN_IN_EDITOR_LABEL } from "../../model/fileOpeners";

/** At most this many paths in one request: a long grep is several. */
const BATCH = 500;

/** Which file each of `paths` names from the directory `cwd`: `null` for none. */
type FilesNamed = (
  cwd: string | undefined,
  paths: readonly string[],
) => Promise<readonly (string | null)[]>;

export const NAMES_NO_FILE: FilesNamed = (_cwd, paths) =>
  Promise.resolve(paths.map(() => null));

interface Asked {
  readonly base: string | undefined;
  readonly path: string;
}

export class PathLinks {
  readonly #files: AskedInBatches<Asked, string | null>;
  readonly #asked = new Map<string, Asked>();

  constructor(resolve: FilesNamed, reportFailure: (error: unknown) => void) {
    this.#files = new AskedInBatches<Asked, string | null>({
      resolve: (asked) =>
        resolve(
          asked[0]?.base,
          asked.map(({ path }) => path),
        ),
      groupOf: ({ base }) => base,
      batch: BATCH,
      // The words stay plain text until the next turn ends: asking again at
      // once would say the failure again.
      unanswered: null,
      what: "paths the conversation",
      reportFailure,
    });
  }

  /**
   * Start from what `previous` knew, and ask about all of it again — where
   * it is looked for has changed (an Orchestrator task's folders: another
   * agent bound, a Workspace opened). Each word keeps its look while it is
   * asked about, and changes only if the answer does: a link is never drawn
   * as plain text for the time a check takes.
   */
  adopt(previous: PathLinks): this {
    for (const [key, { answer }] of previous.#files.all())
      this.#files.tell(key, answer);
    for (const [key, asked] of previous.#asked) this.#ask(key, asked);
    return this;
  }

  file(cwd: string | undefined, path: string): string | null | undefined {
    return this.#files.known(keyOf(cwd, path))?.answer;
  }

  want(cwd: string | undefined, path: string): void {
    const key = keyOf(cwd, path);
    if (this.#files.known(key) !== undefined) return;
    // Relative to a directory the session has not named yet. The key changes
    // when it names one.
    if (!isAbsoluteOrBelowHome(path) && cwd === undefined)
      this.#files.tell(key, null);
    else
      this.#ask(key, {
        base: !isAbsoluteOrBelowHome(path) ? cwd : undefined,
        path,
      });
  }

  forget(cwd: string | undefined, path: string): void {
    this.#files.forget(keyOf(cwd, path));
  }

  /**
   * Ask again about every word that named nothing: the turn that ended may
   * have made it. Each stays plain text while it is asked about, so only a
   * word that now names a file is drawn again.
   */
  askAgainAbsent(): void {
    for (const [key, { answer }] of this.#files.all()) {
      const asked = this.#asked.get(key);
      // Known without asking: relative to no directory, which is still so.
      if (answer === null && asked !== undefined) this.#ask(key, asked);
    }
  }

  subscribe(
    cwd: string | undefined,
    path: string,
    listener: () => void,
  ): () => void {
    return this.#files.subscribe(keyOf(cwd, path), listener);
  }

  #ask(key: string, asked: Asked): void {
    this.#asked.set(key, asked);
    this.#files.ask(key, asked);
  }
}

function keyOf(cwd: string | undefined, path: string): string {
  return !isAbsoluteOrBelowHome(path) ? `${cwd ?? ""}\n${path}` : path;
}

const PathLinksContext = createContext<PathLinks | undefined>(undefined);

export const PathLinksProvider = PathLinksContext.Provider;

function usePathLinks(): PathLinks {
  return useWithin(PathLinksContext, "a path");
}

function useFileOf(path: string): string | null | undefined {
  const links = usePathLinks();
  const cwd = useAgentCwd();
  const subscribe = useCallback(
    (listener: () => void) => links.subscribe(cwd, path, listener),
    [links, cwd, path],
  );
  const file = useSyncExternalStore(subscribe, () => links.file(cwd, path));
  useEffect(() => {
    if (file === undefined) links.want(cwd, path);
  }, [links, cwd, path, file]);
  return file;
}

function useFileOpening({ path: named, range }: PathCandidate) {
  const {
    openFile,
    glanceFile,
    openFileIn,
    reportFailure,
    showContextMenu,
    copyText,
  } = useConversationActions();
  return {
    go: (path: string, over: boolean) =>
      over && glanceFile !== undefined
        ? glanceFile(path, range)
        : openFile(path, range),
    menuOf: (
      path: string | (() => Promise<string>),
      open: () => Promise<void>,
    ) =>
      linkMenuHandlers(
        () =>
          fileMenu(path, range, {
            open: () => open(),
            copyText,
            ...(typeof path === "string" ? {} : { named }),
            ...(openFileIn === undefined ? {} : { openIn: openFileIn }),
          }),
        { showContextMenu, reportFailure },
      ),
  };
}

export function PathLink({
  candidate,
  children,
  resolved,
}: FileHrefProps & {
  readonly resolved?: string;
}) {
  const links = usePathLinks();
  const cwd = useAgentCwd();
  const asked = useFileOf(candidate.path);
  const file = resolved ?? asked;
  const { reportFailure } = useConversationActions();
  const { go, menuOf } = useFileOpening(candidate);
  if (typeof file !== "string") return <>{children}</>;
  const open = (over = false) =>
    go(file, over).catch((error: unknown) => {
      // The file has gone since the link was drawn: ask again, so the
      // word goes back to plain text rather than staying a link that
      // fails the same way every time it is followed.
      links.forget(cwd, candidate.path);
      reportFailure(error);
    });

  return (
    <EditorLink
      destination={pathWithRange(file, candidate.range)}
      open={(over) => void open(over)}
      menu={menuOf(file, open)}
    >
      {children}
    </EditorLink>
  );
}

/** The folder `path` was looked for under, for the words that it is not there; undefined for a path from the root or the home folder. */
function searchedUnder(
  path: string,
  cwd: string | undefined,
): string | undefined {
  return isAbsoluteOrBelowHome(path) ? undefined : cwd;
}

interface FileHrefProps {
  readonly candidate: PathCandidate;
  readonly children: ReactNode;
}

/**
 * A Markdown link whose target is a file (`[a.ts](src/a.ts#L12)`), by the same
 * check as a path in the prose; naming nothing, it is its text marked so.
 */
export function FileHrefLink({ candidate, children }: FileHrefProps) {
  if (useContext(PathLinksContext) === undefined)
    return <UngatedFileLink candidate={candidate}>{children}</UngatedFileLink>;
  return <GatedFileLink candidate={candidate}>{children}</GatedFileLink>;
}

function GatedFileLink({ candidate, children }: FileHrefProps) {
  const cwd = useAgentCwd();
  const file = useFileOf(candidate.path);
  const under = searchedUnder(candidate.path, cwd);
  if (file === null)
    return (
      <span
        className="conversation-path-missing"
        title={`ファイルがない: ${candidate.path}${under === undefined ? "" : `（${under} 以下を検索）`}`}
      >
        {children}
      </span>
    );
  if (file === undefined) return <>{children}</>;
  return (
    <PathLink candidate={candidate} resolved={file}>
      {children}
    </PathLink>
  );
}

/**
 * A file link outside any conversation's `PathLinks` (a preview drawn on its
 * own): looked for when it is followed, and a target that names nothing says so
 * then.
 */
function UngatedFileLink({ candidate, children }: FileHrefProps) {
  const { resolvePaths, reportFailure } = useConversationActions();
  const { go, menuOf } = useFileOpening(candidate);
  const cwd = useAgentCwd();
  const found = async () => {
    const [path] = await resolvePaths(cwd, [candidate.path]);
    if (typeof path === "string") return path;
    const under = searchedUnder(candidate.path, cwd);
    throw fileNotFoundError(
      candidate.path,
      `エージェントのマシンにそのファイルはありません${under === undefined ? "" : `: ${under} 以下を検索`}。`,
    );
  };
  const open = async (over = false) => go(await found(), over);
  return (
    <EditorLink
      destination={pathWithRange(candidate.path, candidate.range)}
      open={(over) => void open(over).catch(reportFailure)}
      menu={menuOf(found, open)}
    >
      {children}
    </EditorLink>
  );
}

function EditorLink({
  destination,
  open,
  menu,
  children,
}: {
  readonly destination: string;
  readonly open: (over: boolean) => void;
  readonly menu: ReturnType<typeof linkMenuHandlers>;
  readonly children: ReactNode;
}) {
  return (
    <a
      // `#` and not the file: a link DevHub does not handle itself would
      // leave through the system (`externalLinks.ts`), and the editor is
      // where this file opens.
      href="#"
      className="conversation-path-link"
      // For the status bar's hint (`statusBar/linkHint.ts`).
      data-destination={destination}
      title={`${destination} を${OPEN_IN_EDITOR_LABEL}`}
      onClick={(event) => {
        // In a tool call's row too, which must stay as it was.
        event.preventDefault();
        event.stopPropagation();
        open(event.altKey);
      }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      {children}
    </a>
  );
}
