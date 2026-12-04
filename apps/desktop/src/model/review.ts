/**
 * The right area's レビュー tab (`docs/review.md`): a Workspace's changes as
 * a diff, the person's comments on its lines, and questions about any lines
 * of a file — sent to the Agent beside the area as the master's words.
 *
 * Everything here is pure: git's answers read into files and rows, and the
 * comments said as one message.
 */

/** What the diff is taken against. */
export type ReviewScope =
  /** The merge base with `origin/HEAD`: every change the branch makes. */
  | "branch"
  /** `HEAD`: what is not committed yet. */
  | "uncommitted"
  /** A revision the person names (`ReviewRevision`). */
  | "revision";

export const REVIEW_SCOPES: readonly ReviewScope[] = [
  "branch",
  "uncommitted",
  "revision",
];

/** How the file list is drawn: folders with their files, or paths. */
export type ReviewListMode = "tree" | "flat";

/**
 * A file's viewed mark against what it is now: `viewed` when the file is
 * as it was when it was marked, `changed` when it has changed since.
 */
export type ReviewViewed = "viewed" | "changed";

/** The mark of a file that was viewed deleted (it has no blob). */
export const VIEWED_DELETED = "-";

/** A viewed mark (the snapshot's blob, or `VIEWED_DELETED`) against now. */
export function viewedState(
  mark: string | undefined,
  blob: string | undefined,
): ReviewViewed | undefined {
  if (mark === undefined) return undefined;
  return mark === (blob ?? VIEWED_DELETED) ? "viewed" : "changed";
}

/**
 * A revision the person names, as the right side is always the work tree
 * (the tab reviews what the Agent is editing): `X`, the diff from `X`; and
 * `X...`, from the merge base of `X` and `HEAD` (incremental-diff's
 * `--merge-base X`). Anything else is said, not guessed.
 */
export function parseRevision(text: string): {
  readonly revision: string;
  readonly mergeBase: boolean;
} {
  const trimmed = text.trim();
  if (trimmed === "") throw new Error("name a revision to diff against");
  const mergeBase = trimmed.endsWith("...");
  const revision = mergeBase ? trimmed.slice(0, -3) : trimmed;
  if (revision === "" || /\s/u.test(revision) || revision.startsWith("-"))
    throw new Error(
      `${JSON.stringify(trimmed)} is not a revision: write X (from X to the work tree) or X... (from the merge base of X and HEAD)`,
    );
  if (revision.includes(".."))
    throw new Error(
      `${JSON.stringify(trimmed)} is a range, and this tab's right side is always the work tree: write X or X...`,
    );
  return { revision, mergeBase };
}

/** How a comment goes: GitHub's two buttons. */
export type ReviewSendMode =
  /** Kept as pending, sent with the others as one review. */
  | "review"
  /** Sent to the Agent the moment it is written. */
  | "single";

export type ReviewFileStatus = "A" | "M" | "D" | "R" | "C" | "T" | "?";

export interface ReviewFile {
  readonly path: string;
  /** A rename's or a copy's path before. */
  readonly oldPath?: string;
  readonly status: ReviewFileStatus;
  /** Lines added and deleted; absent for a binary file. */
  readonly added?: number;
  readonly deleted?: number;
  /** The work tree's blob of it now; absent for a deleted file. */
  readonly blob?: string;
  /** Its viewed mark against now; absent when it was not marked. */
  readonly viewed?: ReviewViewed;
}

/** One line of a file as the tab draws it. */
export interface ReviewRow {
  /** ` ` unchanged, `+` added, `-` deleted. */
  readonly kind: " " | "+" | "-";
  /** Its number on the old side; absent for an added line. */
  readonly old?: number;
  /** Its number on the new side; absent for a deleted line. */
  readonly new?: number;
  readonly text: string;
}

/** Which side of the diff a range of lines is numbered on. */
export type ReviewSide = "new" | "old";

export interface ReviewComment {
  readonly id: number;
  /** Relative to the Workspace's root. */
  readonly path: string;
  readonly side: ReviewSide;
  readonly start: number;
  readonly end: number;
  /** The lines it is on, as they were when it was written. */
  readonly quote: string;
  readonly body: string;
  /** A review comment, or a question about the code. */
  readonly kind: "comment" | "question";
  readonly state: "pending" | "sent";
  /** When it was sent (ms since the epoch). */
  readonly sentAt?: number;
}

//#region git's answers

/**
 * `git diff --name-status -z -M` and `--numstat -z -M` read together into
 * the changed files, sorted by path.
 */
export function parseChangedFiles(
  nameStatus: string,
  numstat: string,
): ReviewFile[] {
  const counts = new Map<string, { added?: number; deleted?: number }>();
  const stat = numstat.split("\0");
  for (let index = 0; index < stat.length; ) {
    const head = stat[index++]!;
    if (head === "") continue;
    const [added, deleted, path] = head.split("\t");
    if (added === undefined || deleted === undefined || path === undefined)
      throw new Error(`git diff --numstat said ${JSON.stringify(head)}`);
    // A rename: the path is empty, the two paths follow.
    let name = path;
    if (path === "") {
      index++;
      name = stat[index++] ?? "";
    }
    counts.set(
      name,
      added === "-" ? {} : { added: Number(added), deleted: Number(deleted) },
    );
  }
  const files: ReviewFile[] = [];
  const parts = nameStatus.split("\0");
  for (let index = 0; index < parts.length; ) {
    const code = parts[index++]!;
    if (code === "") continue;
    const letter = code[0];
    if (letter === "R" || letter === "C") {
      const oldPath = parts[index++];
      const path = parts[index++];
      if (oldPath === undefined || path === undefined)
        throw new Error(`git diff --name-status cut off after ${code}`);
      files.push({ path, oldPath, status: letter, ...counts.get(path) });
      continue;
    }
    const path = parts[index++];
    if (path === undefined)
      throw new Error(`git diff --name-status cut off after ${code}`);
    const status: ReviewFileStatus =
      letter === "A" || letter === "D" || letter === "T" ? letter : "M";
    files.push({ path, status, ...counts.get(path) });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** `git ls-files --others --exclude-standard -z`, as untracked files. */
export function parseUntracked(
  listing: string,
  lineCount: (path: string) => number | undefined,
): ReviewFile[] {
  return listing
    .split("\0")
    .filter((path) => path !== "")
    .map((path) => {
      const added = lineCount(path);
      return {
        path,
        status: "?" as const,
        ...(added === undefined ? {} : { added, deleted: 0 }),
      };
    });
}

/**
 * One file's `git diff` with the whole file as context (`-U<large>`), as
 * rows. `binary` when git said so; no hunk at all is an unchanged file,
 * which the caller draws from the file itself.
 */
export function parseFileDiff(
  diff: string,
): { readonly binary: true } | { readonly rows: ReviewRow[] } {
  const lines = diff.split("\n");
  const rows: ReviewRow[] = [];
  let old = 0;
  let next = 0;
  let inHunk = false;
  for (const line of lines) {
    if (!inHunk) {
      if (line.startsWith("Binary files ") || line === "GIT binary patch")
        return { binary: true };
    }
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
    if (hunk) {
      inHunk = true;
      old = Number(hunk[1]);
      next = Number(hunk[2]);
      // `-0,0`: the file was empty there, and its first line is 1.
      if (old === 0) old = 1;
      if (next === 0) next = 1;
      continue;
    }
    if (!inHunk) continue;
    const mark = line[0];
    const text = line.slice(1);
    if (mark === " ") rows.push({ kind: " ", old: old++, new: next++, text });
    else if (mark === "+") rows.push({ kind: "+", new: next++, text });
    else if (mark === "-") rows.push({ kind: "-", old: old++, text });
    else if (mark === "\\")
      continue; // "\ No newline at end of file"
    else if (line === "") continue;
    else throw new Error(`git diff said ${JSON.stringify(line)} inside a hunk`);
  }
  return { rows };
}

/** A file that has no change, drawn as it is. */
export function unchangedRows(text: string): ReviewRow[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line, index) => ({
    kind: " ",
    old: index + 1,
    new: index + 1,
    text: line,
  }));
}

/** An untracked file: every line added. */
export function addedRows(text: string): ReviewRow[] {
  return unchangedRows(text).map((row) => ({
    kind: "+",
    new: row.new!,
    text: row.text,
  }));
}

/** A file that is gone: every line deleted. */
export function deletedRows(text: string): ReviewRow[] {
  return unchangedRows(text).map((row) => ({
    kind: "-",
    old: row.old!,
    text: row.text,
  }));
}

/** The new side's numbers of the lines a diff adds: what changed since. */
export function addedLines(rows: readonly ReviewRow[]): number[] {
  return rows.flatMap((row) =>
    row.kind === "+" && row.new !== undefined ? [row.new] : [],
  );
}

//#endregion

//#region the file list

/** One row of the file list: a folder (its path compacted) or a file. */
export type ReviewEntry =
  | {
      readonly kind: "folder";
      /** The folder's whole path, the key of the row. */
      readonly path: string;
      /** What is drawn: the compacted chain of single-child folders. */
      readonly label: string;
      readonly depth: number;
      /** Every file under it. */
      readonly files: readonly string[];
    }
  | {
      readonly kind: "file";
      readonly path: string;
      readonly label: string;
      readonly depth: number;
      readonly file: ReviewFile;
    };

interface Folder {
  readonly folders: Map<string, Folder>;
  readonly files: ReviewFile[];
}

/**
 * The list's rows: a flat list of paths, or a tree of folders — a folder
 * with only one folder in it drawn as one row (`src/main`), as VS Code's
 * compact folders do — folders first, each level by name.
 */
export function reviewEntries(
  files: readonly ReviewFile[],
  mode: ReviewListMode,
): ReviewEntry[] {
  if (mode === "flat")
    return files.map((file) => ({
      kind: "file",
      path: file.path,
      label: file.path,
      depth: 0,
      file,
    }));
  const top: Folder = { folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split("/");
    let here = top;
    for (const part of parts.slice(0, -1)) {
      let next = here.folders.get(part);
      if (next === undefined) {
        next = { folders: new Map(), files: [] };
        here.folders.set(part, next);
      }
      here = next;
    }
    here.files.push(file);
  }
  const out: ReviewEntry[] = [];
  const under = (folder: Folder): string[] => [
    ...folder.files.map((file) => file.path),
    ...[...folder.folders.values()].flatMap(under),
  ];
  const walk = (folder: Folder, prefix: string, depth: number) => {
    for (const name of [...folder.folders.keys()].sort()) {
      let label = name;
      let inner = folder.folders.get(name)!;
      while (inner.files.length === 0 && inner.folders.size === 1) {
        const [only, next] = [...inner.folders.entries()][0]!;
        label = `${label}/${only}`;
        inner = next;
      }
      const path = `${prefix}${label}`;
      out.push({
        kind: "folder",
        path,
        label,
        depth,
        files: under(inner).sort(),
      });
      walk(inner, `${path}/`, depth + 1);
    }
    for (const file of [...folder.files].sort((a, b) =>
      a.path.localeCompare(b.path),
    ))
      out.push({
        kind: "file",
        path: file.path,
        label: file.path.slice(prefix.length),
        depth,
        file,
      });
  };
  walk(top, "", 0);
  return out;
}

//#endregion

//#region ranges

/** The number a row has on `side`, if it has one there. */
export function rowLine(row: ReviewRow, side: ReviewSide): number | undefined {
  return side === "new" ? row.new : row.old;
}

/**
 * The range rows `from`..`to` (indices, either order) make: on the new side
 * when every row there has a new number, else on the old side when every one
 * has an old number; a range that mixes added and deleted lines is on the
 * new side, from the first to the last new line in it.
 */
export function rangeOf(
  rows: readonly ReviewRow[],
  from: number,
  to: number,
): { side: ReviewSide; start: number; end: number; quote: string } {
  const low = Math.max(0, Math.min(from, to));
  const high = Math.min(rows.length - 1, Math.max(from, to));
  const picked = rows.slice(low, high + 1);
  if (picked.length === 0) throw new Error("no lines are chosen");
  const quote = picked
    .map((row) => `${row.kind === " " ? " " : row.kind}${row.text}`)
    .join("\n");
  const onNew = picked.flatMap((row) =>
    row.new === undefined ? [] : [row.new],
  );
  if (onNew.length > 0)
    return { side: "new", start: onNew[0]!, end: onNew.at(-1)!, quote };
  const onOld = picked.map((row) => row.old!);
  return { side: "old", start: onOld[0]!, end: onOld.at(-1)!, quote };
}

/**
 * A file's name as the tab draws it where it may not fit: a head that gives
 * way first, cut with `…`, and a tail kept — so a name is shortened in its
 * middle and its end, the file's own name, stays. A path keeps its whole
 * base name; a name alone (a row of the tree) keeps its extension and the
 * few characters before it.
 */
export function middleSplit(name: string): {
  readonly head: string;
  readonly tail: string;
} {
  const slash = name.lastIndexOf("/", name.length - 2);
  if (slash >= 0)
    return { head: name.slice(0, slash + 1), tail: name.slice(slash + 1) };
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.length - dot : 0;
  const keep = Math.min(name.length, ext + 4);
  return {
    head: name.slice(0, name.length - keep),
    tail: name.slice(name.length - keep),
  };
}

/** `path:12` or `path:12-14`, and `(削除側)` for the old side. */
export function rangeLabel(
  comment: Pick<ReviewComment, "path" | "side" | "start" | "end">,
): string {
  const lines =
    comment.start === comment.end
      ? String(comment.start)
      : `${String(comment.start)}-${String(comment.end)}`;
  return `${comment.path}:${lines}${comment.side === "old" ? " (削除側)" : ""}`;
}

//#endregion

//#region what the Agent is told

/** One comment as the Agent reads it: where, the lines, what was said. */
export function commentText(comment: ReviewComment): string {
  const fence = comment.quote.includes("```") ? "````" : "```";
  return [
    `- ${rangeLabel(comment)}`,
    `${fence}diff`,
    comment.quote,
    fence,
    comment.body.trim(),
  ].join("\n");
}

//#endregion
