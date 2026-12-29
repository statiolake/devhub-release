/**
 * The registries (`docs/editor.md` "The registries"): every command kind is
 * a table entry, and the keymap of every mode is built from the entries.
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
 * **The keymap** (`Registry.keymap`; `keymapTables.ts`, and with the
 * person's bindings `personBindings.ts`) has one table per mode: normal,
 * visual, operator-pending, the text objects after `i`/`a`, insert,
 * replace, for the platform the registry is made for: an entry's key may
 * name its platforms (`entryKeys.ts` `EntryKey`, read by `appliesOn` as a row of the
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

import { isOneOf } from "../../model/oneOf";
import type { ExNaming } from "../../model/commandLineEntries";
import { isRecord } from "../../model/record";
import type { CmdlineKind } from "./cmdline";
import type { EditorBinding } from "../../model/keybindings";
import { namedBy } from "../../model/lineHead";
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
  StateRef,
  TextObjectContext,
  TypedRange,
} from "./context";
import { entryName, type EntryKey } from "./entryKeys";
import type { CharCount, Keymap, ObjectKind } from "./parser";
import type { Platform } from "../../model/keyNotation";
import {
  EDITOR_SETTINGS,
  editorSetting,
  type EditorSettingKey,
  type EditorSettingValue,
} from "../../model/editorSettings";
import type {
  SettingValue,
  SettingDeclaration,
} from "../../model/settingLayers";
import type { Cursor, Key, Pos } from "./types";
import type { TextBuffer } from "./buffer";
import {
  type Tables,
  lookupIn,
  buildTables,
  namedTables,
  entryModes,
} from "./keymapTables";
import {
  type PersonKeymap,
  type BoundKeys,
  withPersonBindings,
} from "./personBindings";

// ---- entries -------------------------------------------------------------------

/** An entry bound only while a boolean option is on (or off). */
export interface When {
  readonly option: OptionRef<boolean>;
  readonly is: boolean;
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
  readonly modes?: readonly ("normal" | "visual" | "operator")[];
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
  readonly line?: CmdlineKind;
  /** It moved the cursors (never as an operator's target), the primary to `at`: what it shows there. */
  landed?(ctx: MotionContext, at: Pos): void;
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
  readonly modes?: readonly ActionMode[];
  /** `.` repeats it. Default true. */
  readonly repeatable?: boolean;
  /** It starts an insert: what is typed after it is text (`ActionSpec.inserts`). */
  readonly inserts?: boolean;
  /** Character arguments after the target (`ys{motion}{char}`). */
  readonly charsAfterTarget?: CharCount;
  /** Once, with one target per cursor, overlapping ones merged; none where the target failed. */
  run(ctx: ChangeContext, targets: readonly OperatorTarget[]): void;
}

/** The modes an action is bound in. */
export const ACTION_MODES = ["normal", "visual"] as const;

export type ActionMode = (typeof ACTION_MODES)[number];

/** Whether actions are bound in `mode`, a mode or its keys' table. */
export const takesActions = (mode: string): mode is ActionMode =>
  isOneOf(ACTION_MODES, mode);

/** An entry the command line has by its name. */
interface NamedSpec extends Keyed {
  /**
   * What it does, one line, as DevHub's commands' titles say it
   * (`折り畳みを開く`): its entry on the command line, `action:<id>` or
   * `alias:<id>` (`docs/editor.md` "Actions on the command line").
   */
  readonly title: string;
  /** The same in English (`Open Fold`): shown under it and matched as it is. */
  readonly english: string;
  /** Default: normal mode. */
  readonly modes?: readonly ActionMode[];
}

export interface ActionSpec extends NamedSpec {
  /**
   * `.` repeats it. Default false. Only in normal mode: a visual-mode change
   * that `.` repeats is an operator bound in visual mode (`.` gives it the
   * same amount of text), and an action that is both throws.
   */
  readonly repeatable?: boolean;
  /**
   * It is apart from the text: it acts on the windows, the tabs, the
   * buffers or opens a list, and reads and writes nothing of the buffer it
   * is run in. So it runs at once on a file still being read, where a
   * command on the text waits for it (`unread.ts`).
   */
  readonly apart?: boolean;
  /** It starts an insert: what is typed after it is text until `<Esc>` (`unread.ts`). */
  readonly inserts?: boolean;
  readonly chars?: CharCount;
  /** It takes a command line (`:`). */
  readonly line?: CmdlineKind;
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

export interface AliasSpec extends NamedSpec {
  /** The keys it stands for, as notation (`"dl"`); the count and register are kept. */
  readonly to: string;
}

export interface ExSpec extends ExNaming {
  /**
   * Line 0 is a line of its range (`:0put`, `:0r`); otherwise a 0 is taken
   * as 1, as Vim's ranges are.
   */
  readonly zero?: boolean;
  /** It takes `!`. */
  /** `"argument"`: a `!` right after its name is no bang, it begins the argument (`:s!a!b!`). */
  readonly bang?: boolean | "argument";
  /**
   * `:machine` may come before it (a command that runs a shell command; the
   * command itself refuses the modifier when it runs a file instead).
   */
  readonly machine?: boolean;
  /** It is apart from the text (`ActionSpec.apart`): `:q`, `:e other`, `:bn`. */
  readonly apart?: boolean;
  /**
   * `|` ends it and starts another command (otherwise `|` is part of its
   * argument; `\|` is a `|` in it either way). A command with no argument
   * (`args: "none"`) always ends at `|`. `"afterPattern"`: a `|` between
   * the delimiters of its pattern is the pattern's (`:sort /a|b/ | w`).
   */
  readonly bar?: boolean | "afterPattern";
  /**
   * Its argument: none (E488 for one), the rest of the line
   * (`"raw"`, maybe empty), or the same but not empty (`"required"`, E471).
   */
  readonly args?: "none" | "raw" | "required";
  /**
   * Its argument is a text (keys, a replacement, a shell's line): the blanks
   * it ends with are its own. Any other's are dropped (`ex/parse.ts`).
   */
  readonly text?: boolean;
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
export interface OptionSpec<K extends EditorSettingKey>
  extends OptionParts<EditorSettingValue<K>> {
  /** The setting it is: `editor.tab_width`. */
  readonly setting: K;
}

/** The Editor's own of an option whose values are `T`. */
interface OptionParts<T extends SettingValue> {
  /**
   * A fact of the buffer (`editor.line_ending`, `editor.bom`): the
   * buffer's value is read from it (or from what the page provides,
   * `OptionStore.provide`), and setting it is refused.
   */
  readonly info?: (buffer: TextBuffer) => T;
  /** The value is the buffer's own indent option (`tabSize` …), not a stored one. */
  readonly backing?: "tabSize" | "indentSize" | "insertSpaces";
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
/** The setting's declaration, and the Editor's own parts of it. */
export type OptionEntry<T extends SettingValue = SettingValue> =
  SettingDeclaration & OptionParts<T> & OptionRef<T> & { readonly default: T };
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

/** An entry no key is bound to: a command of the command line, an option, a hook. */
export type KeylessEntry = ExEntry | AnyOptionEntry | HookEntry;

/** What an entry is found by among those of its kind. */
function keyOf(entry: Entry): string {
  switch (entry.kind) {
    case "ex":
      return entry.name;
    case "option":
      return entry.key;
    default:
      return entry.id;
  }
}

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

/** What an operation of normal mode says in another. */
export const NORMAL_ONLY = "ノーマルモードで使う操作です";

/**
 * Why `action` cannot run from a command line opened in `mode`, or
 * `undefined` when it can: it runs as its key would in that mode, so one
 * bound only in another mode is refused (and its entry on the line is
 * disabled), saying which.
 */
export function actionRefusal(
  action: ActionEntry | AliasEntry,
  mode: ActionMode,
): string | undefined {
  const modes = entryModes(action);
  if (modes.includes(mode)) return undefined;
  return modes.includes("visual")
    ? "ビジュアルモードで使う操作です"
    : NORMAL_ONLY;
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
/** `entry` under another name of it (`:close` of `:quit`), which its title says. */
export function defineExAs(
  entry: ExEntry,
  name: string,
  abbreviation?: string,
): ExEntry {
  const { abbreviation: _own, ...same } = entry;
  return {
    ...same,
    name,
    title: `${entry.title}（:${entry.name} と同じ）`,
    english: `${entry.english} (same as :${entry.name})`,
    ...(abbreviation === undefined ? {} : { abbreviation }),
  };
}
/** The option of a setting: the values it takes are the setting's own. */
export function defineOption<K extends EditorSettingKey>(
  spec: OptionSpec<K>,
): OptionEntry<EditorSettingValue<K>> {
  const setting = editorSetting(spec.setting);
  if (setting === undefined)
    throw new Error(`defineOption: no setting ${spec.setting}`);
  const { setting: key, ...own } = spec;
  return {
    ...setting,
    ...own,
    key,
    default: setting.default as OptionEntry<EditorSettingValue<K>>["default"],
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

const KINDS: Readonly<Record<Entry["kind"], true>> = {
  motion: true,
  textObject: true,
  operator: true,
  action: true,
  insert: true,
  alias: true,
  ex: true,
  option: true,
  hook: true,
};

/** Whether a value is an entry (`define*`'s result). */
export function isEntry(value: unknown): value is Entry {
  return (
    isRecord(value) &&
    Object.hasOwn(KINDS, String((value as { kind?: unknown }).kind))
  );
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
  /** The keymap's tables, DevHub's defaults (`withBindings` starts from them). */
  private readonly defaultTables: Tables;

  constructor(entries: readonly Entry[], platform: Platform) {
    this.entries = entries;
    this.platform = platform;
    for (const entry of entries) {
      if (!isEntry(entry)) {
        throw new Error(`registry: ${JSON.stringify(entry)} is not an entry`);
      }
      const key = keyOf(entry);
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
        this.optionNames.set(entry.key, entry);
      }
      if (entry.kind === "hook") this.hookList.push(entry);
    }
    const tables = buildTables(entries, platform);
    this.defaultTables = tables;
    this.keymap = {
      lookup: (mode, keys, context) => lookupIn(tables, mode, keys, context),
    };
  }

  /** This registry with `entries` added; one with the kind and id of an entry here replaces it (tests). */
  with(entries: readonly Entry[]): Registry {
    // A registry never changes once made: with nothing added it is this one.
    if (entries.length === 0) return this;
    const idOf = (e: Entry) => entryName({ kind: e.kind, id: keyOf(e) });
    const replaced = new Set(entries.map(idOf));
    return new Registry(
      [...this.entries.filter((e) => !replaced.has(idOf(e))), ...entries],
      this.platform,
    );
  }

  /** Every entry of a kind, by its id. */
  private of<K extends Entry["kind"]>(
    kind: K,
  ): ReadonlyMap<string, Extract<Entry, { kind: K }>> {
    return (this.byKind.get(kind) ?? new Map()) as ReadonlyMap<
      string,
      Extract<Entry, { kind: K }>
    >;
  }

  private get<K extends Entry["kind"]>(
    kind: K,
    id: string,
  ): Extract<Entry, { kind: K }> {
    const entry = this.of(kind).get(id);
    if (!entry) throw new Error(`registry: no ${kind} ${JSON.stringify(id)}`);
    return entry;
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

  /** Every option, in the order the settings are declared, whichever file defines it. */
  options(): readonly AnyOptionEntry[] {
    return EDITOR_SETTINGS.flatMap(({ key }) => this.option(key) ?? []);
  }

  /**
   * The ex command a typed name means: the entry whose name it is, or which
   * it abbreviates (at least the entry's `abbreviation`, and a prefix of its name).
   */
  ex(typed: string): ExEntry | undefined {
    return this.exMatches(typed)[0];
  }

  /** Every ex command a typed name may mean (`namedBy`): two or more, and it is ambiguous (E464). */
  exMatches(typed: string): readonly ExEntry[] {
    return namedBy(this.exNames, typed);
  }

  /** Every action (the command line names each, `action:<id>`). */
  actions(): readonly ActionEntry[] {
    return [...this.of("action").values()];
  }

  /** Every alias (the command line names each, `alias:<id>`). */
  aliases(): readonly AliasEntry[] {
    return [...this.of("alias").values()];
  }

  /** The alias of `id`, or `undefined` (a line naming one that is not). */
  findAlias(id: string): AliasEntry | undefined {
    return this.of("alias").get(id);
  }

  /** The action of `id`, or `undefined` (a line naming one that is not). */
  findAction(id: string): ActionEntry | undefined {
    return this.of("action").get(id);
  }

  /** Every ex command (completion, `:help`-like lists). */
  exCommands(): readonly ExEntry[] {
    return this.exNames;
  }

  /**
   * Every binding of the keymap, by table: the six modes' (`normal`,
   * `visual`, `operator`, `textObject`, `insert`, `replace`) and, for
   * each operator, what is looked up first after it
   * (`operator:<id>`: its doubled keys and its continuations).
   */
  bindings(): readonly {
    table: string;
    keys: readonly Key[];
    sources: readonly string[];
    /** Each source's `when`, in the order of `sources`. */
    whens: readonly (When | undefined)[];
  }[] {
    return namedTables(this.defaultTables).flatMap(({ name, table }) =>
      [...table.bindings.values()].map(({ keys, list }) => ({
        table: name,
        keys,
        sources: list.map((c) => c.source),
        whens: list.map((c) => c.when),
      })),
    );
  }

  hooks<E extends HookEvent["type"]>(on: E): readonly HookEntry[] {
    return this.hookList.filter((h) => h.on === on);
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
    person: readonly EditorBinding[],
    taken: readonly BoundKeys[],
  ): PersonKeymap {
    return withPersonBindings(
      this.defaultTables,
      (kind, id) => this.byKind.get(kind)?.get(id),
      person,
      taken,
    );
  }
}
