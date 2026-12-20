/**
 * The registries (`docs/editor.md` "The registries"): every command kind is
 * a table entry, and the keymap of every mode is built from the entries.
 * Frozen by F4.
 *
 * **A feature is a file.** A file under `motions/`, `operators/`,
 * `textObjects/`, `actions/`, `insert/`, `ex/commands/` or `options/`
 * exports its entries, each made by one `define*` call:
 *
 * ```ts
 * export const wordForward = defineMotion({ id: "wordForward", keys: ["w"],
 *   type: "exclusive", run(ctx, cursor, count) { … } });
 * ```
 *
 * `builtins.ts` loads every such file (`import.meta.glob`), so adding a
 * feature edits no shared list. A loaded file must export at least one
 * entry, and nothing but entries, state (`defineState`) and functions.
 *
 * **The keymap** (`Registry.keymap`) has one table per mode: normal,
 * visual, operator-pending, the text objects after `i`/`a`, insert,
 * replace, for the platform the registry is made for: an entry's key may
 * name its platforms (`EntryKey`, read by `appliesOn` as a row of the
 * person's is), and one for another platform is left out. It is checked
 * when the registry is made, and any of these throws:
 *
 * - a key that is not in the canonical form (`keys.ts`);
 * - two entries on one key in one table, unless both are bound only while
 *   one boolean option is on and off (`when`, `editor.tilde_operator`'s `~`);
 * - a key sequence that is a prefix of another in its table (no timeout is
 *   ever needed), except that an entry whose keys start with an operator's
 *   continues that operator (`ds` after `d`, `ys` after `y`);
 * - a key the grammar owns (`parser.ts` `RESERVED`), or in insert mode a
 *   plain character (those are `<Char>`'s);
 * - two entries of one kind with one id, or an ex command or option name
 *   given twice.
 *
 * While an operator waits, its own keys again (`dd`, `gugu`; for a
 * two-key operator also its last key, `guu` `g??` `gww`) are its linewise
 * target, and its continuations are looked up, before the motions: so `gww`
 * formats a line rather than taking the `w` motion, as in Vim.
 */

import type {
  ChangeContext,
  ExCommand,
  ExContext,
  HookContext,
  HookEvent,
  InsertContext,
  MotionContext,
  MotionResult,
  MotionType,
  OperatorTarget,
  OptionRef,
  OptionValue,
  StateRef,
  TextObjectContext,
  TypedRange,
} from "./context";
import {
  CHAR_KEY,
  COMMIT_KEY,
  isPlainChar,
  parseKeys,
  printKeys,
} from "./keys";
import type {
  Binding,
  FeedPart,
  Keymap,
  KeymapMode,
  LineKind,
  Lookup,
  LookupContext,
  ObjectKind,
} from "./parser";
import {
  appliesOn,
  commandOwner,
  editorCommandOf,
  KEYS_COMMAND,
  parseFedKeys,
  type EditorMode,
} from "../../model/keybindings";
import type { Platform } from "../../model/keyNotation";
import { RESERVED } from "./parser";
import {
  editorSetting,
  type EditorSettingKey,
} from "../../model/editorSettings";
import type { SettingScope } from "../../model/settingLayers";
import type { Schema } from "../../model/schema";
import type { Cursor, Key, Pos } from "./types";
import type { TextBuffer } from "./buffer";

// ---- entries -------------------------------------------------------------------

/** An entry bound only while a boolean option is on (or off). */
export interface When {
  readonly option: OptionRef<boolean>;
  readonly is: boolean;
}

/**
 * How many character arguments: a number, or one that depends on a macro
 * being recorded (`q`) and on the characters typed so far (`chars`): the
 * command waits while fewer than it says were typed, and it is asked again
 * after each (`ds2(`, `ysiwtdiv>`; `parser.ts` `CharsNeeded`).
 */
export type CharCount =
  | number
  | ((state: {
      readonly recording: boolean;
      readonly chars: readonly string[];
    }) => number);

/**
 * One of an entry's keys: a row of the one table (`model/keybindings.ts`
 * `KeybindingSpec`) without its command, which is the entry. Keys alone
 * are its keys in every mode of the entry's, on every platform; `on` names
 * the platforms they are for (`appliesOn`, the test of a person's row
 * too): `<D-v>` on the Mac, `<C-v>` on Windows and Linux; `in`, the modes
 * of the entry's they are in (a mode it has not throws): the Mac's `<D-s>`
 * writes in visual mode, where normal mode's opens the last picker.
 */
export type EntryKey =
  | string
  | {
      readonly keys: string;
      readonly on?: readonly Platform[];
      readonly in?: readonly KeymapMode[];
    };

/** A key of the Mac's alone (a chord of Command's). */
export function onMac(keys: string): EntryKey {
  return { keys, on: ["mac"] };
}

/** A key of Windows' and Linux's (a chord of Control's, where the Mac has Command's). */
export function offMac(keys: string): EntryKey {
  return { keys, on: ["windows", "linux"] };
}

/** An entry's key as notation, whatever platforms it is for. */
export function keyNotation(key: EntryKey): string {
  return typeof key === "string" ? key : key.keys;
}

interface Keyed {
  readonly id: string;
  /** Key sequences in Vim notation, each in the canonical form: `"w"`, `"gg"`, `"<C-w>j"`. */
  readonly keys: readonly EntryKey[];
  readonly when?: When;
}

export interface MotionSpec extends Keyed {
  /** How an operator treats the text moved over. */
  readonly type: MotionType;
  /** Default: normal, visual and operator-pending. */
  readonly modes?: readonly ("normal" | "visual" | "operatorPending")[];
  /** Sets `''` and the jump list (`G`, `%`, `/`). */
  readonly jump?: boolean;
  /**
   * A delete over it always goes to `"1`, small or not (`:help
   * quote_number`: `% ( ) \` / ? n N { }`, Vim's `use_reg_one`).
   */
  readonly numbered?: boolean;
  /**
   * curswant after it: `"set"` from where the cursor lands (the default; a
   * horizontal motion), `"keep"` (`j`, `k`), `"eol"` (`$`).
   */
  readonly wantX?: "set" | "keep" | "eol";
  /**
   * A position in the file rather than a move from the cursor (`G`, `gg`,
   * `{N}%`, `H`): it runs at the primary alone and the cursors collapse to
   * it (`editor.md` "Multiple cursors").
   */
  readonly absolute?: boolean | ((count: number | undefined) => boolean);
  readonly chars?: CharCount;
  /** It takes a command line (`/`, `?`). */
  readonly line?: LineKind;
  /** Where the motion takes `cursor`; `undefined` fails at that cursor. `count` is at least 1. */
  run(
    ctx: MotionContext,
    cursor: Cursor,
    count: number,
  ): Pos | MotionResult | undefined;
}

export interface TextObjectSpec extends Keyed {
  /**
   * Its keys are bound bare, in the operator-pending and visual tables, not
   * after `i` / `a` (`gn`, `gN`); `kind` is then `"inner"`.
   */
  readonly bare?: boolean;
  /**
   * In visual mode the selection keeps its direction: with its head before
   * its anchor the range's start becomes the head, so the object extends
   * it backward (Vim's `iw` `is` `ip`). Without it the range's start is the
   * anchor and its end the head, whichever way the selection went (Vim's
   * block, tag and quote objects).
   */
  readonly keepsDirection?: boolean;
  /**
   * The text at `cursor` (in visual mode, extending its selection); a
   * `"char"` or `"line"` range, or `undefined` where there is none.
   */
  run(
    ctx: TextObjectContext,
    cursor: Cursor,
    count: number,
    kind: ObjectKind,
  ): TypedRange | undefined;
}

export interface OperatorSpec extends Keyed {
  /** Default: normal and visual mode (in visual mode it acts on the selections at once). */
  readonly modes?: readonly ("normal" | "visual")[];
  /** `.` repeats it. Default true. */
  readonly repeatable?: boolean;
  /** Character arguments after the target (`ys{motion}{char}`). */
  readonly charsAfterTarget?: CharCount;
  /** Once, with one target per cursor, overlapping ones merged; none where the target failed. */
  run(ctx: ChangeContext, targets: readonly OperatorTarget[]): void;
}

export interface ActionSpec extends Keyed {
  /**
   * What it does, one line, as DevHub's commands' titles say it
   * (`折り畳みを開く`): its entry on the command line, `action:<id>`
   * (`docs/editor.md` "Actions on the command line").
   */
  readonly title: string;
  /** The same in English (`Open Fold`): shown under it and matched as it is. */
  readonly english: string;
  /** Default: normal mode. */
  readonly modes?: readonly ("normal" | "visual")[];
  /**
   * `.` repeats it. Default false. Only in normal mode: a visual-mode change
   * that `.` repeats is an operator bound in visual mode (`.` gives it the
   * same amount of text), and an action that is both throws.
   */
  readonly repeatable?: boolean;
  readonly chars?: CharCount;
  /** It takes a command line (`:`). */
  readonly line?: LineKind;
  /** `count` is at least 1; `ctx.count` says whether one was typed. */
  run(ctx: ChangeContext, count: number): void;
}

export interface InsertActionSpec extends Keyed {
  /**
   * Default: insert and replace mode. `completion` is insert mode while
   * the completion menu shows, looked up before `insert`.
   */
  readonly modes?: readonly ("insert" | "replace" | "completion")[];
  readonly chars?: CharCount;
  run(ctx: InsertContext): void;
}

export interface AliasSpec extends Keyed {
  /** What it does, as an action's (`ActionSpec.title`): its entry on the command line, `alias:<id>`. */
  readonly title: string;
  /** The same in English. */
  readonly english: string;
  /** Default: normal mode. */
  readonly modes?: readonly ("normal" | "visual")[];
  /** The keys it stands for, as notation (`"dl"`); the count and register are kept. */
  readonly to: string;
}

export interface ExSpec {
  /** The full name (`"substitute"`); `""` is the command of a line that is only a range (`:5`). */
  readonly name: string;
  /**
   * What it does, one line, as DevHub's commands' titles say it
   * (`行を並べ替える`): its help and the completion menu's details.
   */
  readonly title: string;
  /** The same in English (`Sort lines`): shown under it and matched as it is. */
  readonly english: string;
  /** The shortest abbreviation (`"s"`); default: the full name. */
  readonly abbrev?: string;
  /**
   * It takes a range: of lines (`true`), or a number that is not a line
   * (`"number"`, Vim's address types of buffers, tab pages and counts:
   * `:3b`, `:2,4bd`, `:0tabnew`, `:3sp`), which is not resolved against
   * the buffer (`ExCommand.spans`).
   */
  readonly range?: boolean | "number";
  /**
   * Line 0 is a line of its range (`:0put`, `:0r`); otherwise a 0 is taken
   * as 1, as Vim's ranges are.
   */
  readonly zero?: boolean;
  /** It takes `!`. */
  readonly bang?: boolean;
  /**
   * `:machine` may come before it (a command that runs a shell command; the
   * command itself refuses the modifier when it runs a file instead).
   */
  readonly machine?: boolean;
  /**
   * `|` ends it and starts another command (otherwise `|` is part of its
   * argument; `\|` is a `|` in it either way). A command with no argument
   * (`args: "none"`) always ends at `|`.
   */
  readonly bar?: boolean;
  /**
   * Its argument: none (E488 for one), the rest of the line as typed
   * (`"raw"`, maybe empty), or the same but not empty (`"required"`, E471).
   */
  readonly args?: "none" | "raw" | "required";
  /**
   * A register name may follow the name (`:d x`, `:y a`, `:pu +`): a
   * character that is no digit (`ExCommand.register`).
   */
  readonly register?: boolean;
  /**
   * A count may follow the name (and the register): `:d 3` is the 3 lines
   * from the range's last line (`ExCommand.count`, and the spans).
   */
  readonly count?: boolean;
  /**
   * What its argument's word completes as. `"extension"` is an extension's
   * subcommand and what its part completes after it (`CompletionSource.extension`).
   */
  readonly complete?: "file" | "option" | "buffer" | "extension" | "encoding";
  run(ctx: ExContext, command: ExCommand): void;
}

/**
 * An option is one of the Editor's settings (`model/editorSettings.ts`):
 * `defineOption` takes its key, and the entry carries the declaration's
 * key (as `name`), schema, default and scopes. What is the Editor's own
 * stays here.
 */
export interface OptionSpec<T extends OptionValue> {
  /** The setting it is: `editor.tab_width`. */
  readonly setting: EditorSettingKey;
  /**
   * A fact of the buffer (`editor.line_ending`, `editor.bom`): the
   * buffer's value is read from it (or from what the page provides,
   * `OptionStore.provide`), and setting it is refused.
   */
  readonly info?: (buffer: TextBuffer) => T;
  /** The value is the buffer's own indent option (`tabSize` …), not a stored one. */
  readonly backing?: "tabSize" | "indentSize" | "insertSpaces";
  /** The setting's own check beyond its schema: why a value is refused, or `undefined`. */
  readonly validate?: (value: T) => string | undefined;
}

/** An option entry: the setting's declaration and the Editor's own parts. */
export interface OptionFields<T extends OptionValue> {
  readonly name: EditorSettingKey;
  readonly default: T;
  readonly schema: Schema;
  readonly scopes: readonly SettingScope[];
  readonly description: string;
  readonly info?: (buffer: TextBuffer) => T;
  readonly backing?: "tabSize" | "indentSize" | "insertSpaces";
  readonly validate?: (value: T) => string | undefined;
}

export interface HookSpec<E extends HookEvent["type"] = HookEvent["type"]> {
  readonly id: string;
  readonly on: E;
  run(ctx: HookContext, event: Extract<HookEvent, { type: E }>): void;
}

export type MotionEntry = MotionSpec & { readonly kind: "motion" };
export type TextObjectEntry = TextObjectSpec & { readonly kind: "textObject" };
export type OperatorEntry = OperatorSpec & { readonly kind: "operator" };
export type ActionEntry = ActionSpec & { readonly kind: "action" };
export type InsertActionEntry = InsertActionSpec & { readonly kind: "insert" };
export type AliasEntry = AliasSpec & { readonly kind: "alias" };
export type ExEntry = ExSpec & { readonly kind: "ex" };
export type OptionEntry<T extends OptionValue = OptionValue> = OptionFields<T> &
  OptionRef<T>;
export type HookEntry = HookSpec & { readonly kind: "hook" };
/** An option entry of any of the three types. */
export type AnyOptionEntry =
  | OptionEntry<boolean>
  | OptionEntry<number>
  | OptionEntry<string>;

export type Entry =
  | MotionEntry
  | TextObjectEntry
  | OperatorEntry
  | ActionEntry
  | InsertActionEntry
  | AliasEntry
  | ExEntry
  | AnyOptionEntry
  | HookEntry;

export function defineMotion(spec: MotionSpec): MotionEntry {
  return { ...spec, kind: "motion" };
}
export function defineTextObject(spec: TextObjectSpec): TextObjectEntry {
  return { ...spec, kind: "textObject" };
}
export function defineOperator(spec: OperatorSpec): OperatorEntry {
  return { ...spec, kind: "operator" };
}
export function defineAction(spec: ActionSpec): ActionEntry {
  return { ...spec, kind: "action" };
}

/**
 * Why `action` cannot run from a command line opened in `mode`, or
 * `undefined` when it can: it runs as its key would in that mode, so one
 * bound only in another mode is refused (and its entry on the line is
 * disabled), saying which.
 */
export function actionRefusal(
  action: ActionEntry | AliasEntry,
  mode: "normal" | "visual",
): string | undefined {
  const modes = action.modes ?? ["normal"];
  if (modes.includes(mode)) return undefined;
  return modes.includes("visual")
    ? "ビジュアルモードで使う操作です"
    : "ノーマルモードで使う操作です";
}
export function defineInsertAction(spec: InsertActionSpec): InsertActionEntry {
  return { ...spec, kind: "insert" };
}
export function defineAlias(spec: AliasSpec): AliasEntry {
  return { ...spec, kind: "alias" };
}
export function defineEx(spec: ExSpec): ExEntry {
  return { ...spec, kind: "ex" };
}
export function defineOption<T extends OptionValue>(
  spec: OptionSpec<T>,
): OptionEntry<T> {
  const setting = editorSetting(spec.setting);
  if (setting === undefined)
    throw new Error(`defineOption: no setting ${spec.setting}`);
  const { setting: key, ...own } = spec;
  return {
    ...own,
    name: key,
    default: setting.default as T,
    schema: setting.schema,
    scopes: setting.scopes,
    description: setting.description,
    kind: "option",
  };
}
export function defineHook<E extends HookEvent["type"]>(
  spec: HookSpec<E>,
): HookEntry {
  return { ...(spec as unknown as HookSpec), kind: "hook" };
}
/** State a feature keeps between commands (`CommandContext.get` / `set`). */
export function defineState<T>(spec: Omit<StateRef<T>, "kind">): StateRef<T> {
  return { ...spec, kind: "state" };
}

const KINDS = new Set([
  "motion",
  "textObject",
  "operator",
  "action",
  "insert",
  "alias",
  "ex",
  "option",
  "hook",
]);

/** Whether a value is an entry (`define*`'s result). */
export function isEntry(value: unknown): value is Entry {
  return (
    typeof value === "object" &&
    value !== null &&
    KINDS.has((value as { kind?: unknown }).kind as string)
  );
}

// ---- the keymap ----------------------------------------------------------------

interface Candidate {
  readonly binding: Binding;
  readonly when?: When;
  readonly chars?: CharCount;
  readonly source: string;
  /** One of the person's bindings (`Registry.withBindings`), not an entry's keys. */
  readonly person?: boolean;
}

class Table {
  readonly bindings = new Map<string, Candidate[]>();
  readonly prefixes = new Map<string, string>();

  add(keys: readonly Key[], candidate: Candidate): void {
    const id = keys.join("\u0000");
    const list = this.bindings.get(id) ?? [];
    list.push(candidate);
    this.bindings.set(id, list);
    for (let i = 1; i < keys.length; i++) {
      const prefix = keys.slice(0, i).join("\u0000");
      if (!this.prefixes.has(prefix))
        this.prefixes.set(prefix, candidate.source);
    }
  }

  /** What is bound on exactly `keys` goes; whether anything was. */
  remove(keys: readonly Key[]): boolean {
    if (!this.bindings.delete(keys.join("\u0000"))) return false;
    this.prefixes.clear();
    for (const [id, list] of this.bindings) {
      const k = id.split("\u0000");
      for (let i = 1; i < k.length; i++) {
        const prefix = k.slice(0, i).join("\u0000");
        if (!this.prefixes.has(prefix))
          this.prefixes.set(prefix, list[0].source);
      }
    }
    return true;
  }

  /** The source of a binding whose keys are a strict prefix of `keys`, if any. */
  shorter(keys: readonly Key[]): string | undefined {
    for (let i = 1; i < keys.length; i++) {
      const list = this.bindings.get(keys.slice(0, i).join("\u0000"));
      if (list) return list[0].source;
    }
    return undefined;
  }

  clone(): Table {
    const t = new Table();
    for (const [id, list] of this.bindings) t.bindings.set(id, [...list]);
    for (const [id, source] of this.prefixes) t.prefixes.set(id, source);
    return t;
  }
}

const show = (id: string) => printKeys(id.split("\u0000"));

function checkTable(
  name: string,
  table: Table,
  reserved: readonly Key[],
): void {
  for (const [id, list] of table.bindings) {
    const first = id.split("\u0000")[0];
    if (reserved.includes(first)) {
      throw new Error(
        `keymap: ${list[0].source} claims ${show(id)}, but ${first} is the grammar's own in ${name} mode (parser.ts RESERVED)`,
      );
    }
    if (table.prefixes.has(id)) {
      throw new Error(
        `keymap: ${show(id)} (${list[0].source}) is a prefix of another key of ${table.prefixes.get(id) ?? "?"} in ${name} mode`,
      );
    }
    checkCandidates(name, id, list);
  }
}

function checkCandidates(
  name: string,
  id: string,
  list: readonly Candidate[],
): void {
  if (list.length === 1) return;
  const [a, b] = list;
  const exclusive =
    list.length === 2 &&
    a.when !== undefined &&
    b.when !== undefined &&
    a.when.option === b.when.option &&
    a.when.is !== b.when.is;
  if (!exclusive) {
    throw new Error(
      `keymap: ${list.map((c) => c.source).join(" and ")} both claim ${show(id)} in ${name} mode`,
    );
  }
}

function choose(
  list: readonly Candidate[] | undefined,
  context: LookupContext,
): Binding | undefined {
  if (!list) return undefined;
  const found = list.find(
    (c) =>
      c.when === undefined || context.option(c.when.option.name) === c.when.is,
  );
  if (!found) return undefined;
  const count = found.chars;
  if (count === undefined || typeof count === "number") return found.binding;
  const recording = context.recording;
  const need = (got: readonly string[]) => count({ recording, chars: got });
  return found.binding.kind === "operator"
    ? { ...found.binding, charsAfterTarget: need }
    : ({ ...found.binding, chars: need } as Binding);
}

function charCount(chars: CharCount | undefined): number {
  return typeof chars === "number" ? chars : 0;
}

/** The keymap's tables: one per mode, and what follows each operator. */
interface Tables {
  readonly modes: ReadonlyMap<KeymapMode, Table>;
  readonly extras: ReadonlyMap<string, Table>;
}

function lookupIn(
  tables: Tables,
  mode: KeymapMode,
  keys: readonly Key[],
  context: LookupContext,
): Lookup {
  const id = keys.join("\u0000");
  const tablesToSearch: Table[] = [];
  if (mode === "operatorPending" && context.operator !== undefined) {
    const t = tables.extras.get(context.operator);
    if (t) tablesToSearch.push(t);
  }
  if (mode === "insert" && context.menu === true)
    tablesToSearch.push(tables.modes.get("completion") as Table);
  tablesToSearch.push(tables.modes.get(mode) as Table);
  for (const t of tablesToSearch) {
    const binding = choose(t.bindings.get(id), context);
    if (binding) return { kind: "binding", binding };
  }
  if (tablesToSearch.some((t) => t.prefixes.has(id))) return { kind: "prefix" };
  return { kind: "none" };
}

/** The keymap's modes an entry's keys are bound in (`buildKeymap`). */
function entryModes(entry: Entry): readonly KeymapMode[] {
  switch (entry.kind) {
    case "motion":
      return entry.modes ?? ["normal", "visual", "operatorPending"];
    case "textObject":
      return entry.bare === true
        ? ["operatorPending", "visual"]
        : ["textObject"];
    case "operator":
      return entry.modes ?? ["normal", "visual"];
    case "action":
    case "alias":
      return entry.modes ?? ["normal"];
    case "insert":
      return entry.modes ?? ["insert", "replace"];
    default:
      return [];
  }
}

/** The keymap's mode of a place of the Editor's (`model/keybindings.ts`). */
function keymapModeOf(place: EditorMode): KeymapMode {
  return place === "operator" ? "operatorPending" : place;
}

/** A keymap mode as the person's places name it. */
function paneOf(mode: string): string {
  return mode === "operatorPending" ? "operator" : mode;
}

/** The keys that cancel, which never reach the keymap (`engine.ts` `ESCAPE_KEYS`). */
const CANCEL_KEYS: readonly Key[] = ["<Esc>", "<C-[>", "<C-c>"];

/** One of the person's bindings in the Editor's modes (`EditorKeybindingsWire`), read. */
export interface PersonBinding {
  readonly keys: readonly Key[];
  readonly place: EditorMode;
  /** `""` removes what is bound on these keys in this mode. */
  readonly command: string;
  readonly args: readonly string[];
  /** Where it was written: `keybindings[3]`. */
  readonly source: string;
}

/** Keys main's layer takes before the Editor (`global` and the `editor` region). */
export interface TakenKeys {
  readonly keys: readonly Key[];
  readonly command: string;
  /** `keybindings[3]`, or `default`. */
  readonly source: string;
}

/** What a person's binding resolves to: a binding to add, or a removal. */
type Resolved =
  | {
      readonly kind: "add";
      readonly binding: Binding;
      readonly chars?: CharCount;
    }
  | { readonly kind: "remove" };

// ---- the registry --------------------------------------------------------------

function parseEntryKeys(
  entry: { kind: string; id?: string },
  notation: string,
): Key[] {
  const keys = parseKeys(notation);
  if (keys.length === 0 || printKeys(keys) !== notation) {
    throw new Error(
      `registry: ${entry.kind} ${entry.id ?? ""} has the key ${JSON.stringify(notation)}, not in the canonical form (${JSON.stringify(printKeys(keys))}; keys.ts)`,
    );
  }
  return keys;
}

export class Registry {
  readonly entries: readonly Entry[];
  /** The platform its keymap is for: an entry's key for others is left out. */
  readonly platform: Platform;
  readonly keymap: Keymap;
  private readonly byKind = new Map<string, Map<string, Entry>>();
  private readonly exNames: ExEntry[] = [];
  private readonly optionNames = new Map<string, AnyOptionEntry>();
  private readonly hookList: HookEntry[] = [];
  private tables: { name: string; table: Table }[] = [];
  /** The keymap's tables, DevHub's defaults (`withBindings` starts from them). */
  private defaultTables: Tables | undefined;

  constructor(entries: readonly Entry[], platform: Platform) {
    this.entries = entries;
    this.platform = platform;
    for (const entry of entries) {
      if (!isEntry(entry)) {
        throw new Error(`registry: ${JSON.stringify(entry)} is not an entry`);
      }
      const key =
        entry.kind === "ex" || entry.kind === "option" ? entry.name : entry.id;
      const kind = this.byKind.get(entry.kind) ?? new Map<string, Entry>();
      if (kind.has(key)) {
        throw new Error(
          `registry: two ${entry.kind} entries named ${JSON.stringify(key)}`,
        );
      }
      kind.set(key, entry);
      this.byKind.set(entry.kind, kind);
      if (entry.kind === "ex") this.exNames.push(entry);
      if (entry.kind === "option") {
        this.optionNames.set(entry.name, entry);
      }
      if (entry.kind === "hook") this.hookList.push(entry);
    }
    this.keymap = this.buildKeymap();
  }

  /** This registry with `entries` added; one with the kind and id of an entry here replaces it (tests). */
  with(entries: readonly Entry[]): Registry {
    // A registry never changes once made: with nothing added it is this one.
    if (entries.length === 0) return this;
    const keyOf = (e: Entry) =>
      `${e.kind}:${e.kind === "ex" || e.kind === "option" ? e.name : e.id}`;
    const replaced = new Set(entries.map(keyOf));
    return new Registry(
      [...this.entries.filter((e) => !replaced.has(keyOf(e))), ...entries],
      this.platform,
    );
  }

  private get<K extends Entry["kind"]>(
    kind: K,
    id: string,
  ): Extract<Entry, { kind: K }> {
    const entry = this.byKind.get(kind)?.get(id);
    if (!entry) throw new Error(`registry: no ${kind} ${JSON.stringify(id)}`);
    return entry as Extract<Entry, { kind: K }>;
  }

  motion(id: string): MotionEntry {
    return this.get("motion", id);
  }
  textObject(id: string): TextObjectEntry {
    return this.get("textObject", id);
  }
  operator(id: string): OperatorEntry {
    return this.get("operator", id);
  }
  action(id: string): ActionEntry {
    return this.get("action", id);
  }
  insertAction(id: string): InsertActionEntry {
    return this.get("insert", id);
  }

  /** The option of a setting's key (`editor.tab_width`), or `undefined`: there are no short names. */
  option(name: string): AnyOptionEntry | undefined {
    return this.optionNames.get(name);
  }

  options(): readonly AnyOptionEntry[] {
    return [...(this.byKind.get("option")?.values() ?? [])] as AnyOptionEntry[];
  }

  /**
   * The ex command a typed name means: the entry whose name it is, or which
   * it abbreviates (at least the entry's `abbrev`, and a prefix of its name).
   */
  ex(typed: string): ExEntry | undefined {
    return this.exMatches(typed)[0];
  }

  /**
   * Every ex command a typed name may mean: the one whose name it is alone,
   * or each that it abbreviates (two or more: E464, the name is ambiguous).
   */
  exMatches(typed: string): readonly ExEntry[] {
    const exact = this.exNames.find((e) => e.name === typed);
    if (exact) return [exact];
    return this.exNames.filter(
      (e) =>
        typed.length > 0 &&
        e.name.startsWith(typed) &&
        typed.length >= (e.abbrev ?? e.name).length &&
        typed.startsWith(e.abbrev ?? e.name),
    );
  }

  /** Every action (the command line names each, `action:<id>`). */
  actions(): readonly ActionEntry[] {
    return [...(this.byKind.get("action")?.values() ?? [])] as ActionEntry[];
  }

  /** Every alias (the command line names each, `alias:<id>`). */
  aliases(): readonly AliasEntry[] {
    return [...(this.byKind.get("alias")?.values() ?? [])] as AliasEntry[];
  }

  /** The alias of `id`, or `undefined` (a line naming one that is not). */
  findAlias(id: string): AliasEntry | undefined {
    return this.byKind.get("alias")?.get(id) as AliasEntry | undefined;
  }

  /** The action of `id`, or `undefined` (a line naming one that is not). */
  findAction(id: string): ActionEntry | undefined {
    return this.byKind.get("action")?.get(id) as ActionEntry | undefined;
  }

  /** Every ex command (completion, `:help`-like lists). */
  exCommands(): readonly ExEntry[] {
    return this.exNames;
  }

  /**
   * Every binding of the keymap, by table: the six modes' (`normal`,
   * `visual`, `operatorPending`, `textObject`, `insert`, `replace`) and, for
   * each operator, what is looked up first after it
   * (`operatorPending:<id>`: its doubled keys and its continuations).
   */
  bindings(): readonly {
    table: string;
    keys: readonly Key[];
    sources: readonly string[];
    /** Each source's `when`, in the order of `sources`. */
    whens: readonly (When | undefined)[];
  }[] {
    return this.tables.flatMap(({ name, table }) =>
      [...table.bindings].map(([id, list]) => ({
        table: name,
        keys: id.split("\u0000"),
        sources: list.map((c) => c.source),
        whens: list.map((c) => c.when),
      })),
    );
  }

  hooks<E extends HookEvent["type"]>(on: E): readonly HookEntry[] {
    return this.hookList.filter((h) => h.on === on);
  }

  private buildKeymap(): Keymap {
    const tables = new Map<KeymapMode, Table>(
      (
        [
          "normal",
          "visual",
          "operatorPending",
          "textObject",
          "insert",
          "completion",
          "replace",
        ] as const
      ).map((m) => [m, new Table()]),
    );
    const table = (m: KeymapMode) => tables.get(m) as Table;
    const operatorKeys = new Map<string, { id: string; keys: Key[] }>();
    const later: { keys: Key[]; candidate: Candidate; entry: Entry }[] = [];

    for (const entry of this.entries) {
      if (
        entry.kind === "ex" ||
        entry.kind === "option" ||
        entry.kind === "hook"
      )
        continue;
      const source = `${entry.kind} ${entry.id}`;
      for (const one of entry.keys) {
        // Every key is checked, whatever platform it is for.
        const keys = parseEntryKeys(entry, keyNotation(one));
        const only = typeof one === "string" ? undefined : one.in;
        // Every key's modes are checked too, whatever platform it is for.
        const strange = only?.filter((m) => !entryModes(entry).includes(m));
        if (strange !== undefined && strange.length > 0) {
          throw new Error(
            `registry: ${source} has the key ${keyNotation(one)} in ${strange.join(", ")}, not a mode of its (${entryModes(entry).join(", ")})`,
          );
        }
        const here = (mode: KeymapMode) =>
          only === undefined || only.includes(mode);
        if (typeof one !== "string" && !appliesOn(one.on, this.platform))
          continue;
        const add = (mode: KeymapMode, binding: Binding, chars?: CharCount) => {
          if (here(mode))
            table(mode).add(keys, { binding, when: entry.when, chars, source });
        };
        switch (entry.kind) {
          case "motion": {
            const binding: Binding = {
              kind: "motion",
              id: entry.id,
              chars: charCount(entry.chars),
              line: entry.line,
            };
            for (const m of entry.modes ?? [
              "normal",
              "visual",
              "operatorPending",
            ]) {
              add(m, binding, entry.chars);
            }
            break;
          }
          case "textObject": {
            const binding: Binding = { kind: "textObject", id: entry.id };
            if (entry.bare === true) {
              add("operatorPending", binding);
              add("visual", binding);
            } else add("textObject", binding);
            break;
          }
          case "operator": {
            const binding: Binding = {
              kind: "operator",
              id: entry.id,
              charsAfterTarget: charCount(entry.charsAfterTarget),
            };
            const chars = entry.charsAfterTarget;
            const modes = entry.modes ?? ["normal", "visual"];
            if (modes.includes("normal") && here("normal")) {
              later.push({
                keys,
                candidate: { binding, when: entry.when, chars, source },
                entry,
              });
              operatorKeys.set(keys.join("\u0000"), { id: entry.id, keys });
            }
            if (modes.includes("visual")) add("visual", binding, chars);
            break;
          }
          case "action": {
            if (
              entry.repeatable === true &&
              (entry.modes ?? []).includes("visual")
            ) {
              throw new Error(
                `registry: ${source} is repeatable in visual mode; a visual change that . repeats is an operator bound in visual mode`,
              );
            }
            const binding: Binding = {
              kind: "action",
              id: entry.id,
              chars: charCount(entry.chars),
              line: entry.line,
            };
            for (const m of entry.modes ?? ["normal"]) {
              if (m === "normal") {
                if (here(m))
                  later.push({
                    keys,
                    candidate: {
                      binding,
                      when: entry.when,
                      chars: entry.chars,
                      source,
                    },
                    entry,
                  });
              } else add(m, binding, entry.chars);
            }
            break;
          }
          case "insert": {
            if (keys.length === 1 && isPlainChar(keys[0])) {
              throw new Error(
                `keymap: ${source} claims the character ${keys[0]} in insert mode; plain characters are ${CHAR_KEY}'s`,
              );
            }
            const binding: Binding = {
              kind: "insert",
              id: entry.id,
              chars: charCount(entry.chars),
            };
            for (const m of entry.modes ?? ["insert", "replace"])
              add(m, binding, entry.chars);
            break;
          }
          case "alias": {
            const binding: Binding = {
              kind: "alias",
              keys: parseKeys(entry.to),
            };
            for (const m of entry.modes ?? ["normal"]) {
              if (m === "normal") {
                if (here(m))
                  later.push({
                    keys,
                    candidate: { binding, when: entry.when, source },
                    entry,
                  });
              } else add(m, binding);
            }
            break;
          }
        }
      }
    }

    // Normal mode: operators, and what continues an operator's keys.
    const extras = new Map<string, Table>();
    const extrasOf = (id: string) => {
      const t = extras.get(id) ?? new Table();
      extras.set(id, t);
      return t;
    };
    for (const { keys, candidate } of later) {
      // The operator whose keys begin these (at most one: the operators'
      // keys are prefix-free in normal mode), looked up by each prefix.
      let prefix: { id: string; keys: Key[] } | undefined;
      for (let i = 1; i < keys.length && !prefix; i++) {
        prefix = operatorKeys.get(keys.slice(0, i).join("\u0000"));
      }
      if (prefix)
        extrasOf(prefix.id).add(keys.slice(prefix.keys.length), candidate);
      else table("normal").add(keys, candidate);
    }
    // Each operator's own keys again: its linewise target.
    for (const op of operatorKeys.values()) {
      const line: Candidate = {
        binding: { kind: "operatorLine" },
        source: `operator ${op.id} (doubled)`,
      };
      const t = extrasOf(op.id);
      t.add(op.keys, line);
      if (op.keys.length === 2) t.add([op.keys[1]], line);
    }

    for (const [mode, t] of tables) checkTable(mode, t, RESERVED[mode]);
    const base = table("operatorPending");
    for (const [id, t] of extras) {
      const name = `operator-pending (after ${id})`;
      checkTable(name, t, []);
      for (const key of t.bindings.keys()) {
        if (base.prefixes.has(key)) {
          throw new Error(
            `keymap: ${show(key)} after the operator ${id} is a prefix of a motion's key in operator-pending mode`,
          );
        }
      }
      for (const key of base.bindings.keys()) {
        if (t.prefixes.has(key)) {
          throw new Error(
            `keymap: the motion key ${show(key)} is a prefix of a key after the operator ${id}`,
          );
        }
      }
    }

    this.tables = [
      ...[...tables].map(([mode, t]) => ({ name: mode as string, table: t })),
      ...[...extras].map(([id, t]) => ({
        name: `operatorPending:${id}`,
        table: t,
      })),
    ];
    this.defaultTables = { modes: tables, extras };
    const all = this.defaultTables;
    return {
      lookup: (mode, keys, context) => lookupIn(all, mode, keys, context),
    };
  }

  /**
   * The keymap with the person's bindings in the Editor's modes
   * (`docs/keybindings.md`): each replaces what is bound on the same keys
   * in its mode, `""` removes it. A binding the keymap's rules refuse (an
   * unknown entry, a mode it is not bound in, a key the grammar owns, a
   * prefix of another binding or one of its prefixes) is left out, and
   * said in `problems`, as is one whose keys main's layer takes first
   * (`taken`), which never reaches the Editor. Lookups with `noremap`
   * see DevHub's defaults alone.
   */
  withBindings(
    person: readonly PersonBinding[],
    taken: readonly TakenKeys[],
  ): { readonly keymap: Keymap; readonly problems: readonly string[] } {
    const base = this.defaultTables;
    if (base === undefined) throw new Error("registry: no keymap yet");
    const modes = new Map(
      [...base.modes].map(([m, t]) => [m, t.clone()] as const),
    );
    const extras = new Map(
      [...base.extras].map(([id, t]) => [id, t.clone()] as const),
    );
    const problems: string[] = [];
    for (const b of person) {
      const problem = this.bindPerson(b, modes, extras);
      if (problem !== undefined)
        problems.push(
          `${b.source}: ${printKeys(b.keys)} in ${b.place}: ${problem}`,
        );
    }
    // Keys main's layer takes never reach the Editor: what the person
    // bound on one, either side, is said (DevHub's own defaults on both
    // sides are kept apart by a test).
    const takenFirst = new Map<Key, TakenKeys>();
    for (const t of taken)
      if (!takenFirst.has(t.keys[0])) takenFirst.set(t.keys[0], t);
    const named: [string, Table][] = [
      ...[...modes].map(([m, t]) => [paneOf(m), t] as [string, Table]),
      ...[...extras].map(
        ([id, t]) => [`operator (after ${id})`, t] as [string, Table],
      ),
    ];
    for (const [name, t] of named)
      for (const [id, list] of t.bindings) {
        const keys = id.split("\u0000");
        const by = keys.map((k) => takenFirst.get(k)).find((x) => x);
        if (by === undefined) continue;
        const mine = list.find((c) => c.person === true);
        if (mine === undefined && by.source === "default") continue;
        problems.push(
          `${mine?.source ?? by.source}: ${printKeys(keys)} (${list[0].source}) in ${name} never reaches the Editor: DevHub takes ${by.keys[0]} first for ${by.command} (${by.source === "default" ? "DevHub's default" : by.source})`,
        );
      }
    const tables: Tables = { modes, extras };
    return {
      keymap: {
        lookup: (mode, keys, context) =>
          lookupIn(
            context.noremap === true ? base : tables,
            mode,
            keys,
            context,
          ),
      },
      problems,
    };
  }

  /** Put one of the person's bindings in `modes` / `extras`; what is wrong with it, if anything. */
  private bindPerson(
    b: PersonBinding,
    modes: Map<KeymapMode, Table>,
    extras: Map<string, Table>,
  ): string | undefined {
    const mode = keymapModeOf(b.place);
    const resolved = this.resolvePerson(b, mode);
    if (typeof resolved === "string") return resolved;
    const keys = b.keys;
    const pseudo = keys.find((k) => k === CHAR_KEY || k === COMMIT_KEY);
    if (pseudo !== undefined)
      return `${pseudo} names an entry; it is never pressed`;
    const cancel = keys.find((k) => CANCEL_KEYS.includes(k));
    if (cancel !== undefined)
      return `${cancel} is the Editor's own: it cancels what is pending, and is never looked up`;
    if (RESERVED[mode].includes(keys[0]))
      return `${keys[0]} is the grammar's own in ${b.place} mode (a count, a register, a forced motion, a text object's i / a)`;
    if (
      (mode === "insert" || mode === "completion" || mode === "replace") &&
      isPlainChar(keys[0])
    )
      return `a plain character types itself in ${b.place} mode, so no binding starts with one (no key ever waits for a timeout)`;

    // Where it goes: after an operator whose keys begin these (`ds`
    // after `d`), as DevHub's own entries are; a motion's keys stand alone.
    const normal = modes.get("normal") as Table;
    let table = modes.get(mode) as Table;
    let rest = keys;
    let after: string | undefined;
    const continues =
      mode === "normal" &&
      !(resolved.kind === "add" && resolved.binding.kind === "motion");
    if (continues) {
      for (let i = 1; i < keys.length && after === undefined; i++) {
        const op = normal.bindings
          .get(keys.slice(0, i).join("\u0000"))
          ?.find((c) => c.binding.kind === "operator");
        if (op && op.binding.kind === "operator") {
          after = op.binding.id;
          rest = keys.slice(i);
          const t = extras.get(after) ?? new Table();
          extras.set(after, t);
          table = t;
        }
      }
    }
    const removed = table.remove(rest);
    if (resolved.kind === "remove")
      return removed
        ? undefined
        : "removes nothing: nothing is bound on these keys there";

    const where =
      after === undefined ? `${b.place} mode` : `after the operator ${after}`;
    const id = rest.join("\u0000");
    const shorter = table.shorter(rest);
    if (shorter !== undefined)
      return `${shorter} is bound on a prefix of these keys in ${where}, so they could never be typed (remove it with command = "" first)`;
    const longer = table.prefixes.get(id);
    if (longer !== undefined)
      return `these keys are a prefix of ${longer}'s in ${where}, so it could never be typed (remove it with command = "" first)`;
    // While the completion menu shows, its table is looked up before
    // insert mode's: neither may be a prefix of the other (the same keys
    // may be in both).
    if (mode === "completion" || mode === "insert") {
      const other = modes.get(
        mode === "completion" ? "insert" : "completion",
      ) as Table;
      const clash = other.shorter(rest) ?? other.prefixes.get(id);
      if (clash !== undefined)
        return `${clash} is bound on a prefix of these keys, or they on a prefix of its, in ${mode === "completion" ? "insert" : "completion"} mode, which is looked up with ${b.place}`;
    }
    // While an operator waits, what follows it is looked up before the
    // motions: neither may be a prefix of the other.
    if (mode === "operatorPending" || after !== undefined) {
      const others =
        after !== undefined
          ? [modes.get("operatorPending") as Table]
          : [...extras.values()];
      for (const other of others) {
        const clash = other.shorter(rest) ?? other.prefixes.get(id);
        if (clash !== undefined)
          return `${clash} is bound on a prefix of these keys, or they on a prefix of its, while an operator waits`;
      }
    }
    table.add(rest, {
      binding: resolved.binding,
      chars: resolved.chars,
      source: b.source,
      person: true,
    });
    return undefined;
  }

  /** What one of the person's bindings binds, or what is wrong with it. */
  private resolvePerson(b: PersonBinding, mode: KeymapMode): Resolved | string {
    if (b.command === "") return { kind: "remove" };
    if (b.command === KEYS_COMMAND) {
      let parts: readonly FeedPart[];
      try {
        parts = parseFedKeys(b.args[0] ?? "").map(
          (p): FeedPart => (p.kind === "keys" ? { ...p, noremap: true } : p),
        );
      } catch (error) {
        return (error as Error).message;
      }
      return { kind: "add", binding: { kind: "feed", parts } };
    }
    const owner = commandOwner(b.command);
    if (owner === "devhub" || owner === "extension") {
      return {
        kind: "add",
        binding: {
          kind: "feed",
          parts: [{ kind: "command", command: b.command, args: b.args }],
        },
      };
    }
    const named = editorCommandOf(b.command);
    if (named === undefined) return `${b.command} is no command`;
    const entry = this.byKind.get(named.kind)?.get(named.id);
    if (entry === undefined)
      return `the Editor has no ${named.kind} ${named.id}`;
    // An insert mode command is the menu's too (`completion`: insert mode
    // while it shows).
    const misplaced = (modes: readonly string[]) =>
      modes.includes(mode) ||
      (mode === "completion" && modes.includes("insert"))
        ? undefined
        : `${b.command} is bound in ${modes.map(paneOf).join(", ")} mode, not ${b.place}`;
    switch (entry.kind) {
      case "motion": {
        const no = misplaced(
          entry.modes ?? ["normal", "visual", "operatorPending"],
        );
        if (no !== undefined) return no;
        return {
          kind: "add",
          binding: {
            kind: "motion",
            id: entry.id,
            chars: charCount(entry.chars),
            line: entry.line,
          },
          chars: entry.chars,
        };
      }
      case "textObject": {
        // Bound on keys of its own it stands alone, as a bare object does
        // (`gn`): its inner kind.
        const no = misplaced(["operatorPending", "visual"]);
        if (no !== undefined) return no;
        return { kind: "add", binding: { kind: "textObject", id: entry.id } };
      }
      case "operator": {
        const no = misplaced(entry.modes ?? ["normal", "visual"]);
        if (no !== undefined) return no;
        return {
          kind: "add",
          binding: {
            kind: "operator",
            id: entry.id,
            charsAfterTarget: charCount(entry.charsAfterTarget),
          },
          chars: entry.charsAfterTarget,
        };
      }
      case "action": {
        const no = misplaced(entry.modes ?? ["normal"]);
        if (no !== undefined) return no;
        return {
          kind: "add",
          binding: {
            kind: "action",
            id: entry.id,
            chars: charCount(entry.chars),
            line: entry.line,
          },
          chars: entry.chars,
        };
      }
      case "insert": {
        // One of the menu's own is an insert mode command too.
        const no = misplaced([
          ...(entry.modes ?? ["insert", "replace"]),
          ...(entry.modes?.includes("completion") === true ? ["insert"] : []),
        ]);
        if (no !== undefined) return no;
        return {
          kind: "add",
          binding: {
            kind: "insert",
            id: entry.id,
            chars: charCount(entry.chars),
          },
          chars: entry.chars,
        };
      }
      case "alias": {
        const no = misplaced(entry.modes ?? ["normal"]);
        if (no !== undefined) return no;
        return {
          kind: "add",
          binding: { kind: "alias", keys: parseKeys(entry.to) },
        };
      }
      default:
        return `${b.command} is no command of the keymap`;
    }
  }
}
