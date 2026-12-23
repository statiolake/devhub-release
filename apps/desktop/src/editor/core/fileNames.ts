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

import { baseName, normalisePath, parentPath } from "../../model/pathNames";
import { vimError } from "../../model/vimErrors";
import { defineState } from "./registry";
import { linesOf } from "./reload";
import { pathBelow } from "../../model/pathWithin";
import { abbreviateHome } from "../../model/location";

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
  readonly ofBuffer?: (buffer: number) => string | undefined;
}

export type NamedFile = { readonly text: string } | { readonly error: string };

/** A path as `%` shows it: relative to the root when under it. */
export function relativeTo(root: string, path: string): string {
  return pathBelow(path, normalisePath("/", root)) || path;
}

/**
 * Vim's file name modifiers (`:help filename-modifiers`) `:h :t :r :e` on a
 * path, in the order given (`":h:t"`); `:p` only says the path is absolute
 * already, which it is here.
 */
export function applyFileModifiers(path: string, mods: string): string {
  let p = path;
  for (const m of mods.split(":").slice(1)) {
    switch (m) {
      case "h":
        p = parentPath(p) || ".";
        break;
      case "t":
        p = baseName(p);
        break;
      case "r": {
        const tail = baseName(p);
        const dot = tail.lastIndexOf(".");
        p = dot > 0 ? p.slice(0, p.length - (tail.length - dot)) : p;
        break;
      }
      case "e": {
        const tail = baseName(p);
        const dot = tail.lastIndexOf(".");
        p = dot > 0 ? tail.slice(dot + 1) : "";
        break;
      }
      default:
        break;
    }
  }
  return p;
}

/** One modifier (`:h`) applied to a name; `undefined` for a letter that is none. */
function modify(
  value: string,
  letter: string,
  env: NameEnv,
): string | undefined {
  switch (letter) {
    case "p":
      return normalisePath(env.root, value);
    case ".":
      return relativeTo(env.root, normalisePath(env.root, value));
    case "~": {
      const full = normalisePath(env.root, value);
      const home =
        env.home === undefined ? undefined : normalisePath("/", env.home);
      return home === undefined ? value : abbreviateHome(full, home);
    }
    case "h":
    case "t":
    case "r":
    case "e":
      return applyFileModifiers(value, `:${letter}`);
    default:
      return undefined;
  }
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
    if (c === "\\" && "%# ".includes(arg[i + 1] ?? "\0")) {
      out += arg[i + 1];
      i += 2;
    } else if (c === "~" && i === 0 && (arg[1] === "/" || arg.length === 1)) {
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
              error: `E194: '#${digits}' に当たるファイルがありません`,
            };
        } else {
          which = env.alternate;
          if (which === undefined)
            return {
              error: "E194: '#' に当たるファイルがありません",
            };
        }
      }
      let value = relativeTo(env.root, which);
      while (arg[i] === ":") {
        const next = modify(value, arg[i + 1] ?? "", env);
        if (next === undefined) break;
        value = next;
        i += 2;
      }
      out += value;
    } else {
      out += c;
      i += 1;
    }
  }
  return { text: out };
}

/** `arg` as an absolute path on the Workspace's machine, or Vim's error. */
export function resolveFileName(arg: string, env: NameEnv): NamedFile {
  const expanded = expandFileName(arg.trim(), env);
  if ("error" in expanded) return expanded;
  if (expanded.text === "") return { error: vimError.noFileName };
  return { text: normalisePath(env.root, expanded.text) };
}

// ---- the text of the file commands ----------------------------------------------------

/** The lines of a file's text: a final line end ends the last line. */
export function fileLines(text: string): string[] {
  if (text === "") return [];
  const lines = linesOf(text);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * The text `:[range]w` writes: the whole buffer (a range that covers it, or
 * none) as `:w` writes it (`whole`); a part as its lines, each ended by
 * `eol`.
 */
export function rangeText(
  lines: readonly string[],
  eol: string,
  spans:
    | readonly { readonly start: number; readonly end: number }[]
    | undefined,
  whole: string,
): string {
  if (spans === undefined) return whole;
  if (spans.length === 1 && spans[0].start <= 1 && spans[0].end >= lines.length)
    return whole;
  let text = "";
  for (const { start, end } of spans) {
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
): CompletionTarget | { readonly error: string } {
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
    prefix: prefix.replace(/\\(.)/gu, "$1"),
  };
}

/** `name` as typed in an argument: blanks and `%` `#` escaped. */
function escapeName(name: string): string {
  return name.replace(/[ %#]/gu, (c) => `\\${c}`);
}

/**
 * The completions of `target` among a directory's entries: the typed
 * directory and the entry's name, a directory ended by `/`, directories
 * and files in one name order; a name starting with `.` only for a prefix
 * that starts with `.`.
 */
export function completeNames(
  target: CompletionTarget,
  entries: readonly { readonly name: string; readonly directory: boolean }[],
): string[] {
  return entries
    .filter(
      (e) =>
        e.name.startsWith(target.prefix) &&
        (!e.name.startsWith(".") || target.prefix.startsWith(".")),
    )
    .map((e) => e.name + (e.directory ? "/" : ""))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => target.typedDirectory + escapeName(name));
}
