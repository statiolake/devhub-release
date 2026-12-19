/**
 * The Editor's own completion of the lines its commands read
 * (`docs/keybindings.md` "The command line": past the name of an ex
 * command, the command line asks it, `page/lineCompletion.ts`): pure, no
 * I/O. The page gives it what it can complete from (`CompletionSource`:
 * the registry, the buffers, a directory's listing the page fetched from the
 * Workspace's machine); the items are drawn in the Editor's completion menu.
 *
 * - **Where**: the line up to the caret is read as an ex line
 *   (`parseExLine`). A caret at the end of a command's name completes the
 *   command's name; one in the argument of a command that says what it
 *   takes (`ExSpec.complete`: `file`, `option`, `buffer`) completes the
 *   blank-separated word it is in. Anything else has no completion.
 * - **What**: commands by name (a command after `|`); settings by key
 *   (`:set`'s first word); files of the typed directory (`fileNames.ts`);
 *   the listed buffers by name; the encodings (`model/textEncoding.ts`).
 */

import { completionTarget, completeNames, type NameEnv } from "./fileNames";
import { parseExLine } from "./ex/parse";
import type { Registry } from "./registry";
import {
  SETTING_COMMANDS,
  settingMarkdown,
  type SettingCommand,
  type SettingInEffect,
} from "../../model/settingCommands";
import { shown, type Schema } from "../../model/schema";
import { TEXT_ENCODINGS } from "../../model/textEncoding";

export type CompletionKind =
  | "command"
  | "option"
  | "file"
  | "directory"
  | "buffer"
  | "extension"
  | "encoding";

/** What the line's word is completed as. */
export type SiteKind =
  | "command"
  | "option"
  | "file"
  | "buffer"
  | "extension"
  | "encoding";

/** The word under completion: where it starts in the line, and what is typed of it (up to the caret). */
export interface CompletionSite {
  readonly kind: SiteKind;
  readonly from: number;
  readonly typed: string;
  /**
   * `extension`: the command's name, and the words typed before this one;
   * `option`: the command's name (`setlanguage`: the settings that admit
   * its scope).
   */
  readonly command?: string;
  readonly before?: readonly string[];
}

/** One match. */
export interface Candidate {
  /** What replaces the typed word in the line. */
  readonly text: string;
  /** What the menu names it by (a file: its name, without the typed directory). */
  readonly label: string;
  readonly kind: CompletionKind;
  /** A dim second column: a command's short form, a buffer's number. */
  readonly detail?: string;
  /** The details panel's first line, as code (a setting's key). */
  readonly signature?: string;
  /** What it is at length (Markdown; a setting's description, value and type): the details panel. */
  readonly description?: string;
  /** The part of `label` the typed word matches, as `[from, to)`. */
  readonly match?: readonly [number, number];
}

/** An entry of a directory, as main lists it. */
export interface DirectoryEntry {
  readonly name: string;
  readonly directory: boolean;
}

/** What completion reads. */
export interface CompletionSource {
  readonly registry: Registry;
  /** Every setting, DevHub's and the extensions' (absent: the registry's options). */
  settings?(): readonly {
    readonly name: string;
    readonly description: string;
    readonly scopes: readonly string[];
    readonly schema: Schema;
    readonly default: unknown;
  }[];
  /** A setting's value in effect here and where it comes from (absent: not known). */
  resolve?(name: string): SettingInEffect;
  /** The buffers `:b` can name, in number order. */
  buffers(): readonly { readonly number: number; readonly name: string }[];
  readonly names: NameEnv;
  /** A directory's entries, or `undefined` when they are not known (yet). */
  listing(directory: string): readonly DirectoryEntry[] | undefined;
  /**
   * What an extension's command completes its word as, after `before`: its
   * subcommands, then its part's own; `undefined` when not known (yet).
   */
  extension(
    command: string,
    before: readonly string[],
  ): readonly string[] | undefined;
}

/** The key an extension's answers are kept by (`CompletionSource.extension`). */
export function extensionKey(
  command: string,
  before: readonly string[],
): string {
  return JSON.stringify([command, before]);
}

/** The most matches kept (a directory of thousands is not a menu). */
export const MAX_CANDIDATES = 500;

const BLANK = /[ \t]/u;

/** The word of `arg` the end of it is in: where it starts (after an unescaped blank). */
function wordStart(arg: string): number {
  let start = 0;
  for (let i = 0; i < arg.length; i++) {
    if (arg[i] === "\\") i++;
    else if (BLANK.test(arg[i])) start = i + 1;
  }
  return start;
}

/** What the line completes at `caret`, or `undefined`. */
export function completionSite(
  line: string,
  caret: number,
  registry: Registry,
): CompletionSite | undefined {
  const prefix = line.slice(0, caret);
  const last = parseExLine(prefix, registry).at(-1);
  if (last === undefined) return undefined;
  // An earlier command with an error ends the line there: the caret is past it.
  if (last.error !== undefined && last.end < prefix.length) return undefined;
  if (prefix.length === last.nameStart + last.name.length) {
    if (/^k[A-Za-z]/u.test(last.name)) return undefined;
    return { kind: "command", from: last.nameStart, typed: last.name };
  }
  const complete = last.entry?.complete;
  if (complete === undefined || prefix.length < last.argStart) return undefined;
  const arg = prefix.slice(last.argStart);
  const from = last.argStart + wordStart(arg);
  if (complete === "extension") {
    return {
      kind: complete,
      from,
      typed: prefix.slice(from),
      command: last.entry?.name ?? last.name,
      before: arg
        .slice(0, wordStart(arg))
        .split(BLANK)
        .filter((w) => w !== ""),
    };
  }
  // A setting command's word: its name says which scope's settings.
  if (complete === "option")
    return {
      kind: complete,
      from,
      typed: prefix.slice(from),
      command: last.entry?.name ?? last.name,
    };
  return { kind: complete, from, typed: prefix.slice(from) };
}

const byText = (a: Candidate, b: Candidate): number =>
  a.text < b.text ? -1 : a.text > b.text ? 1 : 0;

/** `[from, to)` where `needle` is in `label`, ignoring case. */
function matchOf(
  label: string,
  needle: string,
): readonly [number, number] | undefined {
  if (needle === "") return undefined;
  const at = label.toLowerCase().indexOf(needle.toLowerCase());
  return at < 0 ? undefined : [at, at + needle.length];
}

function commandCandidates(
  typed: string,
  registry: Registry,
): readonly Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const entry of registry.exCommands()) {
    const name = entry.name;
    if (!name.startsWith(typed) || seen.has(name)) continue;
    // A lone `:` offers the named commands, not `:&` and `:!`
    if (typed === "" && !/^[A-Za-z]/u.test(name)) continue;
    seen.add(name);
    out.push({
      text: name,
      label: name,
      kind: "command",
      ...(entry.abbrev !== undefined && entry.abbrev !== name
        ? { detail: entry.abbrev }
        : {}),
      match: matchOf(name, typed),
    });
  }
  return out.sort(byText);
}

function optionCandidates(
  typed: string,
  source: CompletionSource,
  command: string | undefined,
): readonly Candidate[] {
  const scope =
    command !== undefined && Object.hasOwn(SETTING_COMMANDS, command)
      ? SETTING_COMMANDS[command as SettingCommand]
      : undefined;
  return (source.settings?.() ?? source.registry.options())
    .filter(
      (entry) =>
        entry.name.startsWith(typed) &&
        (scope === undefined || entry.scopes.includes(scope)),
    )
    .map((entry) => {
      // The value in effect at the right; beside the menu, its key as
      // code, its description, type, default, and the value and its source.
      const now = source.resolve?.(entry.name);
      return {
        text: entry.name,
        label: entry.name,
        kind: "option" as const,
        ...(now === undefined ? {} : { detail: shown(now.value) }),
        signature: entry.name,
        description: settingMarkdown(
          {
            key: entry.name,
            schema: entry.schema,
            default: entry.default,
            description: entry.description,
          },
          now,
        ),
        match: matchOf(entry.name, typed),
      };
    })
    .sort(byText);
}

/** The extension question the word at `site` needs answered, or `undefined`. */
export function extensionNeeded(
  site: CompletionSite | undefined,
):
  | { readonly command: string; readonly before: readonly string[] }
  | undefined {
  if (site?.kind !== "extension") return undefined;
  return { command: site.command ?? "", before: site.before ?? [] };
}

/** The directory whose listing the file word `typed` needs, or `undefined`. */
export function listingNeeded(
  site: CompletionSite | undefined,
  names: NameEnv,
): string | undefined {
  if (site?.kind !== "file") return undefined;
  const target = completionTarget(site.typed, names);
  return "error" in target ? undefined : target.directory;
}

function fileCandidates(
  typed: string,
  source: CompletionSource,
): readonly Candidate[] {
  const target = completionTarget(typed, source.names);
  if ("error" in target) return [];
  const entries = source.listing(target.directory);
  if (entries === undefined) return [];
  return completeNames(target, entries).map((text) => {
    const label = text.slice(target.typedDirectory.length);
    const directory = label.endsWith("/");
    return {
      text,
      label,
      kind: directory ? ("directory" as const) : ("file" as const),
      match: matchOf(label, target.prefix),
    };
  });
}

function extensionCandidates(
  site: CompletionSite,
  source: CompletionSource,
): readonly Candidate[] {
  const words = source.extension(site.command ?? "", site.before ?? []);
  if (words === undefined) return [];
  return words
    .filter((word) => word.startsWith(site.typed))
    .map((word) => ({
      text: word,
      label: word,
      kind: "extension" as const,
      match: matchOf(word, site.typed),
    }));
}

function bufferCandidates(
  typed: string,
  source: CompletionSource,
): readonly Candidate[] {
  const needle = typed.replace(/\\(.)/gu, "$1").toLowerCase();
  const found: { candidate: Candidate; rank: number }[] = [];
  for (const { number, name } of source.buffers()) {
    const lower = name.toLowerCase();
    const base = lower.slice(lower.lastIndexOf("/") + 1);
    const rank = lower.startsWith(needle)
      ? 0
      : base.startsWith(needle)
        ? 1
        : lower.includes(needle)
          ? 2
          : -1;
    if (rank < 0) continue;
    found.push({
      rank,
      candidate: {
        text: name.replace(/[ %#]/gu, (c) => `\\${c}`),
        label: name,
        kind: "buffer",
        detail: String(number),
        match: matchOf(name, needle),
      },
    });
  }
  // by how well it matches, then by buffer number (the order they came in)
  return found.sort((a, b) => a.rank - b.rank).map((f) => f.candidate);
}

function encodingCandidates(typed: string): readonly Candidate[] {
  return TEXT_ENCODINGS.filter((one) => one.id.startsWith(typed)).map(
    (one) => ({
      text: one.id,
      label: one.id,
      kind: "encoding" as const,
      detail: one.label,
      match: matchOf(one.id, typed),
    }),
  );
}

/** Every match of the word at `site`, in the order `<Tab>` visits them. */
export function candidatesAt(
  site: CompletionSite,
  source: CompletionSource,
): readonly Candidate[] {
  let all: readonly Candidate[];
  switch (site.kind) {
    case "command":
      all = commandCandidates(site.typed, source.registry);
      break;
    case "option":
      all = optionCandidates(site.typed, source, site.command);
      break;
    case "file":
      all = fileCandidates(site.typed, source);
      break;
    case "buffer":
      all = bufferCandidates(site.typed, source);
      break;
    case "extension":
      all = extensionCandidates(site, source);
      break;
    case "encoding":
      all = encodingCandidates(site.typed);
      break;
  }
  return all.slice(0, MAX_CANDIDATES);
}
