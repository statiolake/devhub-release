/**
 * A ```diff / ```patch block, or a .diff / .patch file, read as the change it
 * describes: which files, and each file's lines on the side they belong to.
 *
 * Three shapes are read: what `git diff` writes (`diff --git`, `index`,
 * `new file mode`, `rename from/to`, `---`/`+++`, hunks), what `diff -u`
 * writes (`---`/`+++`, hunks), and bare hunks with no file named. Anything
 * before the first file — a mail's words, `git format-patch`'s header — is
 * not a change and is left out of the drawing (it stays in the source).
 */

import type { MergedKind } from "../../model/lineDiff";

export type PatchStatus = "modified" | "added" | "deleted" | "renamed";

export interface PatchFile {
  /** The file's path after the change; before it, for a deleted file. */
  readonly path: string;
  /** Its path before, when the change renamed it. */
  readonly from: string | undefined;
  readonly status: PatchStatus;
  /** The hunks, as unified diff lines (`@@`, ` `, `-`, `+`). */
  readonly hunks: string;
  /** `Binary files … differ`, `GIT binary patch`: a change with no lines to show. */
  readonly binary: boolean;
}

/** A hunk's first line: the line it begins at before the change, and after it. */
const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/mu;

/** Whether `text` has a change in it to draw: a file it names, or a hunk. */
export function isPatch(text: string): boolean {
  return parsePatch(text).length > 0;
}

/** `a/src/x.ts` → `src/x.ts`; `/dev/null` → undefined. */
function pathOf(spec: string): string | undefined {
  let path = spec.replace(/\t.*$/u, "").trim();
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
  if (path === "/dev/null") return undefined;
  return /^[ab]\//u.test(path) ? path.slice(2) : path;
}

interface Draft {
  oldPath: string | undefined;
  newPath: string | undefined;
  status: PatchStatus;
  from: string | undefined;
  lines: string[];
  binary: boolean;
}

const blank = (): Draft => ({
  oldPath: undefined,
  newPath: undefined,
  status: "modified",
  from: undefined,
  lines: [],
  binary: false,
});

function finish(draft: Draft): PatchFile {
  const status: PatchStatus =
    draft.status !== "modified"
      ? draft.status
      : draft.oldPath === undefined && draft.newPath !== undefined
        ? "added"
        : draft.newPath === undefined && draft.oldPath !== undefined
          ? "deleted"
          : draft.oldPath !== draft.newPath &&
              draft.oldPath !== undefined &&
              draft.newPath !== undefined
            ? "renamed"
            : "modified";
  const path = draft.newPath ?? draft.oldPath ?? "";
  return {
    path,
    from: status === "renamed" ? (draft.from ?? draft.oldPath) : undefined,
    status,
    hunks: draft.lines.join("\n"),
    binary: draft.binary,
  };
}

const GIT_HEADER = "diff --git ";

/**
 * The two names after `diff --git`: one path twice, whatever blanks it has;
 * else a rename, whose own lines name both, read as far as the blanks tell.
 */
function gitNames(names: string): (string | undefined)[] {
  const same = /^("?)a\/(.+)\1 \1b\/\2\1$/u.exec(names);
  return same === null ? names.split(" ", 2).map(pathOf) : [same[2], same[2]];
}

/** The files a patch changes, in order. */
export function parsePatch(text: string): PatchFile[] {
  const files: PatchFile[] = [];
  let draft: Draft | undefined;
  let inHunk = false;
  const close = () => {
    if (draft !== undefined) files.push(finish(draft));
    draft = undefined;
    inHunk = false;
  };
  const lines = text.replace(/\r\n/gu, "\n").split("\n");
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at]!;
    if (line.startsWith(GIT_HEADER)) {
      close();
      draft = blank();
      const [old, now] = gitNames(line.slice(GIT_HEADER.length));
      draft.oldPath = old;
      draft.newPath = now;
      continue;
    }
    // `--- a` followed by `+++ b` starts a file (a second one in a `diff -u`
    // stream, or the names of a `diff --git` one); inside a hunk a `---`
    // line is a removed `--`, unless the hunk's counts say it has ended.
    if (
      line.startsWith("--- ") &&
      lines[at + 1]?.startsWith("+++ ") === true &&
      (!inHunk || lines[at + 2]?.startsWith("@@") === true)
    ) {
      if (draft === undefined || draft.lines.length > 0) {
        close();
        draft = blank();
      }
      draft.oldPath = pathOf(line.slice(4));
      draft.newPath = pathOf(lines[at + 1]!.slice(4));
      at += 1;
      inHunk = false;
      continue;
    }
    if (line.startsWith("@@")) {
      draft ??= blank();
      inHunk = true;
      draft.lines.push(line);
      continue;
    }
    if (draft === undefined) continue;
    if (inHunk && /^[ +\-\\]/u.test(line)) {
      draft.lines.push(line);
      continue;
    }
    if (inHunk && line === "") {
      // A blank context line whose space an editor took away.
      draft.lines.push(" ");
      continue;
    }
    inHunk = false;
    if (line.startsWith("new file mode")) draft.status = "added";
    else if (line.startsWith("deleted file mode")) draft.status = "deleted";
    else if (line.startsWith("rename from ")) {
      draft.status = "renamed";
      draft.from = line.slice("rename from ".length);
    } else if (line.startsWith("rename to "))
      draft.newPath = line.slice("rename to ".length);
    else if (
      /^Binary files .* differ$/u.test(line) ||
      line === "GIT binary patch"
    )
      draft.binary = true;
  }
  close();
  // Trailing blank context an editor added after the last hunk.
  return files.map((file) => ({
    ...file,
    hunks: file.hunks.replace(/(?:\n )+$/u, ""),
  }));
}

/** A line of the two sides merged, or a hunk's header. */
type LineKind = MergedKind | "hunk";

/** `---` and `+++` name the files before the first hunk; in one they are lines like any (`-- a comment` taken out). */
function lineKind(line: string, inHunk: boolean): LineKind {
  if (line.startsWith("@@")) return "hunk";
  if (!inHunk && /^(?:\+\+\+|---)/u.test(line)) return "same";
  if (line.startsWith("+")) return "added";
  if (line.startsWith("-")) return "removed";
  return "same";
}

export interface DiffRow {
  readonly kind: LineKind;
  readonly text: string;
  /** Whether it is a line of the file at all: a hunk's header and diff's own words (`\ No newline at end of file`) are not. */
  readonly inFile: boolean;
  /** The line's number in the file before and after, where the hunk says. */
  readonly old: number | undefined;
  readonly new: number | undefined;
}

/**
 * A unified diff as rows, each numbered as its hunk header says: a context
 * line in both files, a removed one in the old, an added one in the new. A
 * hunk without numbers (`@@` alone, a diff made from a call's input) numbers
 * nothing.
 */
export function diffRows(unifiedDiff: string): readonly DiffRow[] {
  let old: number | undefined;
  let next: number | undefined;
  let inHunk = false;
  return unifiedDiff.split("\n").map((text): DiffRow => {
    const kind = lineKind(text, inHunk);
    if (kind === "hunk") {
      inHunk = true;
      const numbers = HUNK.exec(text);
      old = numbers === null ? undefined : Number(numbers[1]);
      next = numbers === null ? undefined : Number(numbers[2]);
      return { kind, text, inFile: false, old: undefined, new: undefined };
    }
    if (text.startsWith("\\"))
      return { kind, text, inFile: false, old: undefined, new: undefined };
    const row: DiffRow = {
      kind,
      text,
      inFile: true,
      old: kind === "added" ? undefined : old,
      new: kind === "removed" ? undefined : next,
    };
    if (kind !== "added" && old !== undefined) old += 1;
    if (kind !== "removed" && next !== undefined) next += 1;
    return row;
  });
}

/** One line of a file's change, with where it is in the side text it was coloured in. */
export interface PatchRow extends DiffRow {
  /** Its line in the old side's text (context and removed lines). */
  readonly oldAt: number | undefined;
  /** Its line in the new side's text (context and added lines). */
  readonly newAt: number | undefined;
}

/**
 * A file's rows, and the two texts its lines make on each side — the file
 * before and after, in the stretches the hunks show — so that each side can
 * be coloured as code of the file's language and its rows take their colours
 * from it.
 */
export function patchSides(hunks: string): {
  readonly rows: readonly PatchRow[];
  readonly oldText: string;
  readonly newText: string;
} {
  const oldLines: string[] = [];
  const newLines: string[] = [];
  const rows = diffRows(hunks).map((row): PatchRow => {
    const body = row.text.slice(1);
    let oldAt: number | undefined;
    let newAt: number | undefined;
    if (row.kind === "same" && row.inFile) {
      oldAt = oldLines.push(body) - 1;
      newAt = newLines.push(body) - 1;
    } else if (row.kind === "removed") {
      oldAt = oldLines.push(body) - 1;
    } else if (row.kind === "added") {
      newAt = newLines.push(body) - 1;
    }
    return { ...row, oldAt, newAt };
  });
  return { rows, oldText: oldLines.join("\n"), newText: newLines.join("\n") };
}

/** One row of the side-by-side view: the old line on the left, the new on the right. */
export interface SplitRow {
  readonly hunk?: string;
  readonly left?: PatchRow;
  readonly right?: PatchRow;
}

/**
 * Rows side by side: context on both sides, and each run of removed lines
 * beside the run of added lines that follows it, line for line, the longer
 * run's rest against nothing.
 */
export function splitRows(rows: readonly PatchRow[]): SplitRow[] {
  const out: SplitRow[] = [];
  let removed: PatchRow[] = [];
  let added: PatchRow[] = [];
  const flush = () => {
    for (let at = 0; at < Math.max(removed.length, added.length); at++) {
      out.push({ left: removed[at], right: added[at] });
    }
    removed = [];
    added = [];
  };
  for (const row of rows) {
    if (row.kind === "removed") {
      if (added.length > 0) flush();
      removed.push(row);
    } else if (row.kind === "added") added.push(row);
    else {
      flush();
      if (row.kind === "hunk") out.push({ hunk: row.text });
      else out.push({ left: row, right: row });
    }
  }
  flush();
  return out;
}
