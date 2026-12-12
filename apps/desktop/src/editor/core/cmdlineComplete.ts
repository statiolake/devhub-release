/**
 * Tab completion of the `:` line (`docs/editor.md` "The command line"): pure,
 * no I/O. The page gives it what it can complete from (`CompletionSource`:
 * the registry, the buffers, a directory's listing the page fetched from the
 * Workspace's machine) and draws the menu (`page/CompletionMenu.tsx`).
 *
 * - **Where**: the line up to the caret is read as an ex line
 *   (`parseExLine`). A caret at the end of a command's name completes the
 *   command's name; one in the argument of a command that says what it
 *   takes (`ExSpec.complete`: `file`, `option`, `buffer`) completes the
 *   blank-separated word it is in. Anything else has no completion.
 * - **What**: commands by name; settings by key (`:set`'s first word); files of the typed directory
 *   (`fileNames.ts`); the listed buffers by name.
 * - **Keys**: `<Tab>` puts the first match in the line (`'wildmode'`
 *   `full`), the next `<Tab>` the next, past the last the line as typed
 *   again; `<S-Tab>` goes the other way. An edit ends the cycle. A lone
 *   directory completed goes on with its entries at the next `<Tab>`.
 * - **The menu** is every match, shown as the line is typed (`menuFor`).
 */

import { completionTarget, completeNames, type NameEnv } from "./fileNames";
import { parseExLine } from "./ex/parse";
import type { CmdlineEnv, CmdlineState } from "./cmdline";
import type { Registry } from "./registry";
import {
  SETTING_COMMANDS,
  type SettingCommand,
} from "../../model/settingCommands";

export type CompletionKind =
  | "command"
  | "option"
  | "file"
  | "directory"
  | "buffer"
  | "extension";

/** What the line's word is completed as. */
export type SiteKind = "command" | "option" | "file" | "buffer" | "extension";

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
  /** A dim second column: an option's type, a command's short form, a buffer's number. */
  readonly detail?: string;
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
  }[];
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
    .map((entry) => ({
      text: entry.name,
      label: entry.name,
      kind: "option" as const,
      detail: entry.description,
      match: matchOf(entry.name, typed),
    }))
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
  }
  return all.slice(0, MAX_CANDIDATES);
}

// ---- cycling -------------------------------------------------------------------------

/** A `<Tab>` cycle: the line as typed, the matches, and which one is in the line. */
export interface CompletionSession {
  readonly site: CompletionSite;
  readonly candidates: readonly Candidate[];
  /** The line and caret before the first `<Tab>`. */
  readonly original: { readonly text: string; readonly caret: number };
  /** The match in the line, or -1 for the line as typed. */
  readonly index: number;
  /** The line the cycle put there: an edit after it ends the cycle. */
  readonly shown: string;
}

function place(
  session: Omit<CompletionSession, "shown">,
  state: CmdlineState,
): { state: CmdlineState; session: CompletionSession } {
  const { site, candidates, original, index } = session;
  if (index < 0) {
    return {
      state: {
        ...state,
        text: original.text,
        caret: original.caret,
        walk: undefined,
      },
      session: { ...session, shown: original.text },
    };
  }
  const text =
    original.text.slice(0, site.from) +
    candidates[index].text +
    original.text.slice(original.caret);
  return {
    state: {
      ...state,
      text,
      caret: site.from + candidates[index].text.length,
      walk: undefined,
    },
    session: { ...session, shown: text },
  };
}

/** Whether `session` is still the line's cycle (nothing was typed since). */
export function continues(
  session: CompletionSession | undefined,
  state: CmdlineState,
): session is CompletionSession {
  return session !== undefined && session.shown === state.text;
}

/**
 * `<Tab>` (`"next"`) or `<S-Tab>` on `state`: the line with the next match
 * and the cycle it is in, or `undefined` when there is nothing to complete
 * (Vim beeps).
 */
export function completeStep(
  session: CompletionSession | undefined,
  state: CmdlineState,
  direction: "next" | "previous",
  source: CompletionSource,
): { state: CmdlineState; session: CompletionSession } | undefined {
  if (state.kind !== ":") return undefined;
  if (continues(session, state)) {
    const n = session.candidates.length;
    const dived =
      n === 1 &&
      direction === "next" &&
      session.index === 0 &&
      session.candidates[0].kind === "directory";
    if (!dived) {
      // -1, 0 … n-1 round: past either end is the line as typed
      let index = session.index + (direction === "next" ? 1 : -1);
      if (index >= n) index = -1;
      else if (index < -1) index = n - 1;
      return place({ ...session, index }, state);
    }
  }
  const site = completionSite(state.text, state.caret, source.registry);
  if (site === undefined) return undefined;
  const candidates = candidatesAt(site, source);
  if (candidates.length === 0) return undefined;
  const original = { text: state.text, caret: state.caret };
  return place(
    {
      site,
      candidates,
      original,
      index: direction === "next" ? 0 : candidates.length - 1,
    },
    state,
  );
}

/** A mutable place for the cycle, which the page keeps for the life of one line. */
export interface CompletionHolder {
  session: CompletionSession | undefined;
}

/** `CmdlineEnv.complete` over `source`, keeping its cycle in `holder`. */
export function completer(
  source: CompletionSource,
  holder: CompletionHolder,
): NonNullable<CmdlineEnv["complete"]> {
  return (state, direction) => {
    const step = completeStep(holder.session, state, direction, source);
    if (step === undefined) return undefined;
    holder.session = step.session;
    return step.state;
  };
}

// ---- the menu ------------------------------------------------------------------------

/** What the menu shows for the line. */
export interface Menu {
  readonly site: CompletionSite;
  readonly candidates: readonly Candidate[];
  /** The match in the line, or -1 for none. */
  readonly selected: number;
}

/**
 * The matches to show for `state`: the cycle's while one is on, else those
 * of the word being typed. A word not typed yet (a bare `:`) shows none,
 * nor does one already complete.
 */
export function menuFor(
  state: CmdlineState,
  session: CompletionSession | undefined,
  source: CompletionSource,
): Menu | undefined {
  if (state.kind !== ":") return undefined;
  if (continues(session, state)) {
    return session.index < 0 && session.candidates.length === 0
      ? undefined
      : {
          site: session.site,
          candidates: session.candidates,
          selected: session.index,
        };
  }
  const site = completionSite(state.text, state.caret, source.registry);
  if (site === undefined || site.typed === "") return undefined;
  const candidates = candidatesAt(site, source);
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1 && candidates[0].text === site.typed) {
    return undefined;
  }
  return { site, candidates, selected: -1 };
}

/** The line with match `index` of `menu` in it (a pick with the pointer), as the cycle has it. */
export function pick(
  menu: Menu,
  state: CmdlineState,
): { state: CmdlineState; session: CompletionSession } {
  const original = { text: state.text, caret: state.caret };
  return place(
    {
      site: menu.site,
      candidates: menu.candidates,
      original,
      index: menu.selected,
    },
    state,
  );
}
