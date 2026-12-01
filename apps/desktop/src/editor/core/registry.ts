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
 * replace. It is checked when the registry is made, and any of these throws:
 *
 * - a key that is not in the canonical form (`keys.ts`);
 * - two entries on one key in one table, unless both are bound only while
 *   one boolean option is on and off (`when`, `'tildeop'`'s `~`);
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
import { CHAR_KEY, isPlainChar, parseKeys, printKeys } from "./keys";
import type {
  Binding,
  Keymap,
  KeymapMode,
  LineKind,
  Lookup,
  LookupContext,
  ObjectKind,
} from "./parser";
import { RESERVED } from "./parser";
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

interface Keyed {
  readonly id: string;
  /** Key sequences in Vim notation, each in the canonical form: `"w"`, `"gg"`, `"<C-w>j"`. */
  readonly keys: readonly string[];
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
  /** Default: insert and replace mode. */
  readonly modes?: readonly ("insert" | "replace")[];
  readonly chars?: CharCount;
  run(ctx: InsertContext): void;
}

export interface AliasSpec extends Keyed {
  /** Default: normal mode. */
  readonly modes?: readonly ("normal" | "visual")[];
  /** The keys it stands for, as notation (`"dl"`); the count and register are kept. */
  readonly to: string;
}

export interface ExSpec {
  /** The full name (`"substitute"`); `""` is the command of a line that is only a range (`:5`). */
  readonly name: string;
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
  readonly complete?: "file" | "option" | "buffer" | "extension";
  run(ctx: ExContext, command: ExCommand): void;
}

export interface OptionSpec<T extends OptionValue> {
  readonly name: string;
  readonly short?: string;
  readonly type: T extends boolean
    ? "boolean"
    : T extends number
      ? "number"
      : "string";
  readonly default: T;
  /** `"buffer"` options have a value per buffer; `"window"` ones per window (copied to a split). */
  readonly scope: "global" | "buffer" | "window";
  /**
   * Information, not a setting (`ff`, `bomb`): the value is read from the
   * buffer (or what the page provides, `OptionStore.provide`), and `:set`
   * refuses to change it.
   */
  readonly info?: (buffer: TextBuffer) => T;
  /** The value is the buffer's own indent option (`:set ts sw et`), not a stored one. */
  readonly backing?: "tabSize" | "indentSize" | "insertSpaces";
  /** Why a value is refused (`:set` says it as E474 / E521), or `undefined`. */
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
export type OptionEntry<T extends OptionValue = OptionValue> = OptionSpec<T> &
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
  return { ...spec, kind: "option" };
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
  readonly keymap: Keymap;
  private readonly byKind = new Map<string, Map<string, Entry>>();
  private readonly exNames: ExEntry[] = [];
  private readonly optionNames = new Map<string, AnyOptionEntry>();
  private readonly hookList: HookEntry[] = [];
  private tables: { name: string; table: Table }[] = [];

  constructor(entries: readonly Entry[]) {
    this.entries = entries;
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
        for (const name of [entry.name, entry.short]) {
          if (name === undefined) continue;
          if (this.optionNames.has(name)) {
            throw new Error(
              `registry: two options named ${JSON.stringify(name)}`,
            );
          }
          this.optionNames.set(name, entry);
        }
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
    return new Registry([
      ...this.entries.filter((e) => !replaced.has(keyOf(e))),
      ...entries,
    ]);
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

  /** The option of a name or short name, or `undefined`. */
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
      for (const notation of entry.keys) {
        const keys = parseEntryKeys(entry, notation);
        const add = (mode: KeymapMode, binding: Binding, chars?: CharCount) =>
          table(mode).add(keys, { binding, when: entry.when, chars, source });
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
            if (modes.includes("normal")) {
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
    return {
      lookup(
        mode: KeymapMode,
        keys: readonly Key[],
        context: LookupContext,
      ): Lookup {
        const id = keys.join("\u0000");
        const tablesToSearch: Table[] = [];
        if (mode === "operatorPending" && context.operator !== undefined) {
          const t = extras.get(context.operator);
          if (t) tablesToSearch.push(t);
        }
        tablesToSearch.push(table(mode));
        for (const t of tablesToSearch) {
          const binding = choose(t.bindings.get(id), context);
          if (binding) return { kind: "binding", binding };
        }
        if (tablesToSearch.some((t) => t.prefixes.has(id)))
          return { kind: "prefix" };
        return { kind: "none" };
      },
    };
  }
}
