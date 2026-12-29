/**
 * File names of ex commands, and the text of the file commands (`docs/editor.md`
 * "Files on the Workspace's machine"): pure, no I/O. The commands
 * (`ex/commands/files.ts`) turn a typed name into an absolute path here, and
 * the page (`page/bufferFiles.ts`) builds what `:w {file}`, `:w >>` and `:r`
 * write and insert from the buffer's lines here.
 *
 * - **Names** are relative to the Workspace's folder (Vim's cwd), `/…` is
 *   absolute on the Workspace's machine, a leading `~` is that machine's
 *   home (`machineHome`, told by the page), `%` is the current file and `#`
 *   the alternate (`#N`: buffer N), each with the modifiers `:p :h :t :r
 *   :e :~ :.`. `\%`, `\#` and `\ ` are the characters themselves. Other
 *   backslashes stay. A `*` is not expanded: it is a name.
 * - **Lines**: a text's final line end ends its last line, it does not
 *   start another (`lineCount`): a file `a\nb\n` is a model holding `a\nb`,
 *   two lines (`editor.end_of_line`, `page/files.ts` `bufferText`). `:%w x` writes the
 *   bytes `:w` does; a part of the buffer is its lines each ended by the
 *   buffer's line end.
 * - **Completion** of the typed directory: `completionTarget` says which
 *   directory to list and what is typed of the name; `completeNames` picks
 *   and orders the entries (the listing is main's; E7 asks for it).
 */

import type { BufferId } from "../../model/editorIds";
import { isHiddenFrom } from "../../model/hiddenName";
import { byCodeUnit } from "../../model/nameOrder";
import { type LineSpan, partOf } from "./lineSpans";
import {
  baseName,
  cutExtension,
  normalisePath,
  tidyPath,
  parentPath,
  isAbsolutePath,
} from "../../model/pathNames";
import {
  type EditorFailure,
  vimError,
  coded,
  uncoded,
} from "../../model/vimErrors";
import { defineState } from "./registry";
import { pathFrom } from "../../model/pathWithin";
import { abbreviateHome } from "../../model/location";
import type { DirectoryEntry } from "../../model/directoryEntry";
import { readFileName } from "../../model/editorSession";
import { machineFile, type FileRef } from "../../model/workspaceFile";
import { isHomePath } from "../../model/homePath";

/** The Workspace machine's home directory, told by the page (`~`). */
export const machineHome = defineState<string | undefined>({
  id: "files.home",
  scope: "engine",
  init: () => undefined,
});

/** What a name can refer to. Paths are absolute and normalised. */
export interface NameEnv {
  /** The Workspace's folder. */
  readonly root: string;
  readonly home?: string;
  /** The current buffer's file (`%`). */
  readonly current?: string;
  /** The window's alternate buffer's file (`#`). */
  readonly alternate?: string;
  /** Buffer `n`'s file (`#3`). */
  readonly ofBuffer?: (buffer: BufferId) => string | undefined;
}

export type NamedFile = { readonly text: string } | EditorFailure;

/** A path as `%` shows it: relative to the root when under it. */
export function relativeTo(root: string, path: string): string {
  return pathFrom(path, tidyPath(root));
}

/**
 * One of Vim's file name modifiers (`:help filename-modifiers`: `p . ~ h t r
 * e`) applied to a name; `undefined` for a letter that is none.
 */
function modify(
  value: string,
  letter: string,
  env: NameEnv,
): string | undefined {
  const tail = baseName(value);
  const [, extension] = cutExtension(tail);
  switch (letter) {
    case "p":
      return normalisePath(env.root, value);
    case ".":
      return relativeTo(env.root, normalisePath(env.root, value));
    case "~": {
      const full = normalisePath(env.root, value);
      const home = env.home === undefined ? undefined : tidyPath(env.home);
      return home === undefined ? value : abbreviateHome(full, home);
    }
    case "h":
      return parentPath(value) || ".";
    case "t":
      return tail;
    case "r":
      return value.slice(0, value.length - extension.length);
    case "e":
      return extension.slice(1);
    default:
      return undefined;
  }
}

/**
 * What a `%` or `#` that stands for `file` names, with the modifiers that
 * follow it in `text` at `i` applied in turn, and where they end. Every
 * command that reads a `%` asks this.
 */
export function nameAt(
  file: string,
  text: string,
  i: number,
  env: NameEnv,
): { readonly name: string; readonly end: number } {
  let name = relativeTo(env.root, file);
  let end = i;
  while (text[end] === ":") {
    const next = modify(name, text[end + 1] ?? "", env);
    if (next === undefined) break;
    name = next;
    end += 2;
  }
  return { name, end };
}

/**
 * `arg` with `%`, `#`, `#N` (and their modifiers), a leading `~` and the
 * escapes expanded. The result is still relative when it was typed so
 * (`resolveFileName` makes it a path).
 */
export function expandFileName(arg: string, env: NameEnv): NamedFile {
  let out = "";
  let i = 0;
  while (i < arg.length) {
    const c = arg[i];
    if (c === "\\" && i + 1 < arg.length) {
      out += unescapeName(arg.slice(i, i + 2));
      i += 2;
    } else if (i === 0 && isHomePath(arg)) {
      if (env.home === undefined)
        return {
          error: vimError.argument("~ (ホームフォルダが不明です)"),
        };
      out += env.home;
      i += 1;
    } else if (c === "%" || c === "#") {
      i += 1;
      let which: string | undefined;
      if (c === "%") {
        which = env.current;
        if (which === undefined)
          return {
            error: vimError.namelessFile,
          };
      } else {
        const digits = /^\d+/u.exec(arg.slice(i))?.[0];
        if (digits !== undefined) {
          i += digits.length;
          which = env.ofBuffer?.(Number(digits));
          if (which === undefined)
            return {
              error: coded("E194", `'#${digits}' に当たるファイルがありません`),
            };
        } else {
          which = env.alternate;
          if (which === undefined)
            return {
              error: coded("E194", "'#' に当たるファイルがありません"),
            };
        }
      }
      const named = nameAt(which, arg, i, env);
      out += named.name;
      i = named.end;
    } else {
      out += c;
      i += 1;
    }
  }
  return { text: out };
}

/** The file `arg` names, or Vim's error: a relative one is in the Workspace's folder. */
export function resolveFileName(
  arg: string,
  env: NameEnv,
): FileRef | EditorFailure {
  const expanded = expandFileName(arg, env);
  if ("error" in expanded) return expanded;
  const { text } = expanded;
  if (text === "") return { error: vimError.noFileName };
  const { on, path } = readFileName(text);
  if (on === "machine") return machineFile(normalisePath(env.root, path));
  return isAbsolutePath(path)
    ? { on, path: tidyPath(path) }
    : { error: uncoded(`コンテナ内のファイルは絶対パスで指定します: ${text}`) };
}

// ---- the text of the file commands ----------------------------------------------------

/**
 * The text `:[range]w` writes: the whole buffer (a range that covers it, or
 * none) as `:w` writes it (`whole`); a part as its lines, each ended by
 * `eol`.
 */
export function rangeText(
  lines: readonly string[],
  eol: string,
  spans: readonly LineSpan[] | undefined,
  whole: string,
): string {
  const part = partOf(spans, lines.length);
  if (part === undefined) return whole;
  let text = "";
  for (const { start, end } of part) {
    for (let n = Math.max(start, 1); n <= Math.min(end, lines.length); n++) {
      text += lines[n - 1] + eol;
    }
  }
  return text;
}

/** `:w >> file`: `text` after what the file holds. */
export function appendText(existing: string, text: string): string {
  return existing + text;
}

/** What `:r` does to a model's lines. */
export interface Inserted {
  readonly lines: string[];
  /** Where each insertion's first new line is in `lines` (1-based), in the order of `after`. */
  readonly first: number[];
}

/**
 * `file` inserted below each line of `after` (0: above the first line),
 * ascending.
 */
export function insertLines(
  lines: readonly string[],
  after: readonly number[],
  file: readonly string[],
): Inserted {
  // Built in one pass, not by `splice(at, 0, ...file)`: a file of some
  // hundred thousand lines is more arguments than a call takes.
  const out: string[] = [];
  const first: number[] = [];
  const at = [...after].sort((a, b) => a - b);
  let next = 0;
  for (let l = 0; l <= lines.length; l++) {
    while (next < at.length && at[next] === l) {
      first.push(out.length + 1);
      for (const one of file) out.push(one);
      next++;
    }
    if (l < lines.length) out.push(lines[l]);
  }
  return { lines: out, first };
}

// ---- completion -----------------------------------------------------------------------

export interface CompletionTarget {
  /** The directory to list, absolute. */
  readonly directory: string;
  /** What is typed of the directory (`src/`), kept in front of each candidate. */
  readonly typedDirectory: string;
  /** What is typed of the name: the prefix to match. */
  readonly prefix: string;
}

/** The directory `typed` names the files of, and the part of the name typed. */
export function completionTarget(
  typed: string,
  env: NameEnv,
): CompletionTarget | EditorFailure {
  const slash = typed.lastIndexOf("/");
  const typedDirectory = slash < 0 ? "" : typed.slice(0, slash + 1);
  const prefix = typed.slice(slash + 1);
  const expanded = expandFileName(typedDirectory, env);
  if ("error" in expanded) return expanded;
  return {
    directory: normalisePath(
      env.root,
      expanded.text === "" ? "." : expanded.text,
    ),
    typedDirectory,
    prefix: unescapeName(prefix),
  };
}

/** A name typed in an argument, its escapes taken off: a `\` makes whatever comes after it itself. */
export function unescapeName(typed: string): string {
  return typed.replace(/\\([\s\S])/g, "$1");
}

/** `name` as typed in an argument, where what means something there is escaped: a blank ends it, `|` the command, `%` and `#` are files, `\` escapes. */
export function escapeName(name: string): string {
  return name.replace(/[ \t|%#\\]/gu, "\\$&");
}

/** The names typed one after another in an argument, as typed: only a blank that is not escaped parts them. */
export function namesTyped(args: string): readonly string[] {
  return args.match(/(?:\\[\s\S]|[^ \t])+/gu) ?? [];
}

/**
 * The completions of `target` among a directory's entries: the typed
 * directory and the entry's name, a directory ended by `/`, directories
 * and files in one name order; a name starting with `.` only for a prefix
 * that starts with `.`.
 */
export function completeNames(
  target: CompletionTarget,
  entries: readonly DirectoryEntry[],
): string[] {
  return entries
    .filter(
      (e) =>
        e.name.startsWith(target.prefix) &&
        !isHiddenFrom(e.name, target.prefix),
    )
    .map((e) => e.name + (e.directory ? "/" : ""))
    .sort(byCodeUnit)
    .map((name) => target.typedDirectory + escapeName(name));
}
