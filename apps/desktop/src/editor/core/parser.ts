/**
 * The pending-key parser (`docs/editor.md` "Keys and the pending-key
 * parser"): a pure reducer from keys to a resolved `Command`.
 *
 * ```
 * command    := ["x] [count] ( action | motion | operator [count] target )
 * target     := [forced] ( motion | ( i | a ) textobject | operator-again )
 * forced     := v | V | <C-v>
 * char-arg   := the next key (or the first character an IME commits)
 * ```
 *
 * The count and the register come in either order (`"a3dd`, `3"add`); two
 * counts multiply (`2d3w` is `d6w`). The parser owns only the grammar's own
 * keys, which no registry entry may claim (`RESERVED`): the digits (`0`
 * only inside a count), `"` before a command, and, while an operator waits,
 * `v` `V` `<C-v>` (forced motions) and `i` `a` (text objects; also in
 * visual mode). Everything else is looked up in the `Keymap` (built from
 * the registries, `registry.ts`), which is prefix-free in every mode, so no
 * timeout is ever needed. A key that matches nothing cancels what is
 * pending, as in Vim. `<Esc>` never reaches the parser: the engine cancels
 * with it (`engine.ts`).
 *
 * In insert and replace mode there are no counts or registers: a key is
 * looked up as it is, and a plain character no entry claims is given to the
 * entry of the pseudo-key `<Char>` (insert mode's typing).
 */

import type { CmdlineKind } from "./cmdline";
import type { EditorMode } from "../../model/keybindings";
import { absentKeys, type AbsentKey } from "./absentKeys";
import { isTyping, type Key, type VisualMode } from "./types";
import { CHAR_KEY, isPlainChar, keyChar } from "./keys";
import { graphemes } from "./text";

/** The keymap's tables: one per mode, plus the text objects after `i`/`a`. */
export type KeymapMode = EditorMode | "textObject";

/** The table a mode of the engine reads (`modes.ts` `keymapMode`); the others are the parser's own, while a command waits. */
export type EngineKeymapMode = Extract<
  EditorMode,
  "normal" | "visual" | "insert" | "replace"
>;

/**
 * How many character arguments a command takes: a number, or one that
 * depends on a macro being recorded (`q`) and on the characters typed so far
 * (`ds2(` and `ds (` take one more after the count or the blank;
 * `ysiwtdiv>` takes a tag up to `>` or `<CR>`). The parser waits while fewer
 * than it says were typed, asking again after each.
 */
export type CharCount =
  | number
  | ((state: {
      readonly recording: boolean;
      readonly chars: readonly string[];
    }) => number);

/** A `CharCount` as the command began with it: whether a macro is recorded is settled then. */
type CharsNeeded = number | ((got: readonly string[]) => number);

/** How many character arguments `need` asks for once `got` were typed. */
function charsNeeded(need: CharsNeeded, got: readonly string[]): number {
  return typeof need === "number" ? need : need(got);
}

/** What a complete key sequence is bound to. */
export type BoundTo =
  | {
      readonly kind: "motion";
      readonly id: string;
      readonly chars: CharCount;
      readonly line?: CmdlineKind;
    }
  | { readonly kind: "textObject"; readonly id: string }
  | {
      readonly kind: "operator";
      readonly id: string;
      /** Character arguments after the target (vim-surround's `ys{motion}{char}`). */
      readonly charsAfterTarget: CharCount;
    }
  /** The waiting operator's own key again, a linewise target: `dd`, `gUU`, `gUgU`. */
  | { readonly kind: "operatorLine" }
  | {
      readonly kind: "action";
      readonly id: string;
      readonly chars: CharCount;
      readonly line?: CmdlineKind;
    }
  | {
      readonly kind: "insert";
      readonly id: string;
      readonly chars: CharCount;
    }
  /** The keys stand for other keys (`x` is `dl`): they are parsed in their place. */
  | {
      readonly kind: "alias";
      readonly id: string;
      readonly keys: readonly Key[];
    }
  /**
   * A binding of the person's (`model/keybindings.ts`): keys typed as if
   * typed, commands of DevHub's run (`FeedPart`), by the engine.
   */
  | { readonly kind: "feed"; readonly parts: readonly FeedPart[] };

/**
 * What a `feed` binding does, in order: keys typed (`noremap`: looked up
 * in DevHub's defaults alone, not through the person's bindings, Vim's
 * `noremap`), or a command of DevHub's, an extension's or the person's
 * run (`CreateEngine.commands`), the next part waiting for it.
 */
export type FeedPart =
  | {
      readonly kind: "keys";
      readonly keys: readonly Key[];
      readonly noremap: boolean;
    }
  | {
      readonly kind: "command";
      readonly command: string;
      readonly args: readonly string[];
    };

export type Lookup =
  | { readonly kind: "none" }
  | { readonly kind: "prefix" }
  | { readonly kind: "binding"; readonly binding: BoundTo };

/** What a lookup may depend on besides the keys. */
export interface LookupContext {
  /** The waiting operator's id, in `operator` and `textObject` lookups. */
  readonly operator?: string;
  readonly recording: boolean;
  /**
   * Look up DevHub's defaults alone, not the person's bindings: keys a
   * binding of theirs feeds (Vim's `noremap`), an alias's, `.`'s replay.
   */
  readonly noremap?: boolean;
  /** The completion menu shows (in insert mode, the `completion` table is looked up first). */
  readonly menu?: boolean;
  /** An option's value, for entries bound only while an option is on (`editor.tilde_operator`). */
  option(name: string): unknown;
}

export interface Keymap {
  lookup(
    mode: KeymapMode,
    keys: readonly Key[],
    context: LookupContext,
  ): Lookup;
}

/** The keys the grammar owns in each mode, which no entry may claim. */
export const RESERVED: Readonly<Record<KeymapMode, readonly Key[]>> = {
  normal: ['"', "1", "2", "3", "4", "5", "6", "7", "8", "9"],
  visual: ['"', "1", "2", "3", "4", "5", "6", "7", "8", "9", "i", "a"],
  operator: [
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "9",
    "v",
    "V",
    "<C-v>",
    "i",
    "a",
  ],
  textObject: [],
  insert: [],
  completion: [],
  replace: [],
};

export type Forced = "v" | "V" | "<C-v>";
export type ObjectKind = "inner" | "around";

/** What an operator acts on. */
export type Target =
  | {
      readonly kind: "motion";
      readonly id: string;
      readonly chars: readonly string[];
      readonly line?: string;
      readonly forced?: Forced;
    }
  | {
      readonly kind: "textObject";
      readonly id: string;
      readonly objectKind: ObjectKind;
      readonly forced?: Forced;
    }
  /** `dd`: count lines from the cursor's. */
  | { readonly kind: "line"; readonly forced?: Forced }
  /** An operator in visual mode: the selections. */
  | { readonly kind: "selection" }
  /**
   * `.` after an operator in visual mode: the same amount of text from each
   * cursor (Vim's rule): `lines` lines more, and on the last line
   * `columns` graphemes (characterwise, one line), up to that column
   * (characterwise, several lines) or that many cells wide (a block).
   */
  | {
      readonly kind: "amount";
      readonly mode: VisualMode;
      readonly lines: number;
      readonly columns: number;
      /** A block that went to every line's end (`$`). */
      readonly toEol?: boolean;
    };

interface CommandBase {
  /** The keys typed for it, for the pending-keys display and messages. */
  readonly keys: readonly Key[];
  /** `"x`, when given. */
  readonly register?: string;
  /** The count, when one was typed (both counts multiplied); `undefined` is none. */
  readonly count?: number;
}

/** A resolved command, as the engine runs it and `.` repeats it. */
export type Command = CommandBase &
  (
    | {
        readonly kind: "motion";
        readonly id: string;
        readonly chars: readonly string[];
        readonly line?: string;
      }
    /** A text object in visual mode: it extends the selections. */
    | {
        readonly kind: "textObject";
        readonly id: string;
        readonly objectKind: ObjectKind;
      }
    | {
        readonly kind: "operator";
        readonly id: string;
        readonly target: Target;
        readonly chars: readonly string[];
      }
    | {
        readonly kind: "action";
        readonly id: string;
        readonly chars: readonly string[];
        readonly line?: string;
      }
    | {
        readonly kind: "insert";
        readonly id: string;
        readonly chars: readonly string[];
      }
    /** A binding of the person's: what it does, in order (`FeedPart`). */
    | { readonly kind: "feed"; readonly parts: readonly FeedPart[] }
  );

interface PendingOperator {
  readonly id: string;
  readonly count?: number;
  readonly charsAfterTarget: CharsNeeded;
}

/** A command that is complete but for its character arguments or its line. */
type Unfinished =
  | {
      readonly kind: "chars";
      readonly need: CharsNeeded;
      readonly got: readonly string[];
      /** Whose characters they are: the operator's target, or the command's own. */
      readonly into: "target" | "command";
      readonly command: Command;
    }
  | {
      readonly kind: "line";
      readonly line: CmdlineKind;
      readonly into: "target" | "command";
      readonly command: Command;
    };

export interface ParserState {
  /** Every key of the command so far. */
  readonly typed: readonly Key[];
  readonly register?: string;
  /** `"` was typed: the next key names the register. */
  readonly awaitingRegister?: boolean;
  /** The count being typed (before the operator, or after it). */
  readonly count?: number;
  readonly operator?: PendingOperator;
  readonly forced?: Forced;
  readonly objectKind?: ObjectKind;
  /** The keys of the entry being looked up (`g` of `gg`). */
  readonly keys: readonly Key[];
  readonly unfinished?: Unfinished;
  /** A key DevHub does not have, whose argument is being typed (`settled`). */
  readonly absent?: AbsentKey;
  /** The shell command after an absent `!{motion}`: every key to its `<CR>`. */
  readonly filter?: boolean;
}

export const INITIAL: ParserState = { typed: [], keys: [] };

export interface StepResult {
  readonly state: ParserState;
  /** The command the key completed. */
  readonly command?: Command;
  /** The key matched nothing (or was not a character where one was needed): what was pending is dropped. */
  readonly cancelled?: boolean;
  /** It is a key of Neovim's that DevHub does not have: what to say of it (`absentKeys.ts`). */
  readonly absent?: string;
}

/** Whether anything is pending (an action run by name may wait for its characters with no key typed). */
export function isPending(state: ParserState): boolean {
  return (
    state.typed.length > 0 ||
    state.unfinished !== undefined ||
    state.awaitingRegister === true
  );
}

/** The command line the parser waits for, if any (`:`, `/`, `?`, `d/`). */
export function awaitedLine(state: ParserState): CmdlineKind | undefined {
  return state.unfinished?.kind === "line" ? state.unfinished.line : undefined;
}

/** Whether the parser waits for a character argument (or a register name). */
export function awaitsChar(state: ParserState): boolean {
  return (
    state.awaitingRegister === true ||
    state.unfinished?.kind === "chars" ||
    state.filter === true
  );
}

const CANCELLED: StepResult = { state: INITIAL, cancelled: true };

/** Stands for what an absent key would run, while its argument is typed: never run (`settled`). */
const ABSENT_ID = "absent";

/** An absent key, typed whole: it waits for what it takes, or says so at once. */
function pressAbsent(
  state: ParserState,
  absent: AbsentKey,
  visual: boolean,
): StepResult {
  const waiting: ParserState = { ...state, keys: [], count: undefined, absent };
  switch (absent.takes) {
    case "mark":
      return needs(
        waiting,
        { kind: "action", id: ABSENT_ID, chars: [], keys: state.typed },
        1,
        undefined,
        "command",
      );
    case "motion":
    case "filter":
      if (!visual) {
        return {
          state: {
            ...waiting,
            operator: { id: ABSENT_ID, charsAfterTarget: 0 },
          },
        };
      }
      if (absent.takes === "filter")
        return { state: { ...waiting, filter: true } };
  }
  return { ...CANCELLED, absent: absent.say };
}

/**
 * What `result` is when `before` was an absent key's argument: that argument
 * typed on, or the key's end, which runs nothing and says what it says.
 */
function settled(before: ParserState, result: StepResult): StepResult {
  const { absent } = before;
  if (absent === undefined) return result;
  if (result.command === undefined && result.cancelled !== true) return result;
  if (
    absent.takes === "filter" &&
    before.filter !== true &&
    result.command !== undefined
  )
    return { state: { typed: before.typed, keys: [], absent, filter: true } };
  return { ...CANCELLED, absent: absent.say };
}

function multiply(a: number | undefined, b: number | undefined) {
  return a === undefined && b === undefined ? undefined : (a ?? 1) * (b ?? 1);
}

/** Fill in what a finished part gave, then wait for what is still missing. */
function complete(state: ParserState, command: Command): StepResult {
  if (
    command.kind === "operator" &&
    state.operator &&
    charsNeeded(state.operator.charsAfterTarget, command.chars) >
      command.chars.length
  ) {
    return {
      state: {
        ...state,
        keys: [],
        unfinished: {
          kind: "chars",
          need: state.operator.charsAfterTarget,
          got: command.chars,
          into: "command",
          command,
        },
      },
    };
  }
  return { state: INITIAL, command };
}

/** Wait for `binding`'s characters or line, or complete it. */
function needs(
  state: ParserState,
  command: Command,
  chars: CharsNeeded,
  line: CmdlineKind | undefined,
  into: "target" | "command",
): StepResult {
  if (charsNeeded(chars, []) > 0) {
    return {
      state: {
        ...state,
        keys: [],
        unfinished: { kind: "chars", need: chars, got: [], into, command },
      },
    };
  }
  if (line !== undefined) {
    return {
      state: {
        ...state,
        keys: [],
        unfinished: { kind: "line", line, into, command },
      },
    };
  }
  return complete(state, command);
}

function withChars(
  command: Command,
  into: "target" | "command",
  chars: readonly string[],
): Command {
  if (into === "target") {
    if (command.kind !== "operator" || command.target.kind !== "motion") {
      throw new Error("parser: target characters for a command with no motion");
    }
    return { ...command, target: { ...command.target, chars } };
  }
  if (command.kind === "textObject" || command.kind === "feed") {
    throw new Error(`parser: characters for a ${command.kind}`);
  }
  return { ...command, chars };
}

function withLine(
  command: Command,
  into: "target" | "command",
  line: string,
): Command {
  if (into === "target") {
    if (command.kind !== "operator" || command.target.kind !== "motion") {
      throw new Error("parser: a target line for a command with no motion");
    }
    return { ...command, target: { ...command.target, line } };
  }
  if (command.kind !== "motion" && command.kind !== "action") {
    throw new Error(`parser: a line for a ${command.kind}`);
  }
  return { ...command, line };
}

/** One character argument: a key's character, or the first an IME committed. */
function giveChar(state: ParserState, char: string | undefined): StepResult {
  const unfinished = state.unfinished;
  if (state.awaitingRegister) {
    if (char === undefined || graphemes(char).length !== 1) return CANCELLED;
    return { state: { ...state, awaitingRegister: false, register: char } };
  }
  if (unfinished?.kind !== "chars") {
    throw new Error("parser: a character argument with none awaited");
  }
  if (char === undefined) return CANCELLED;
  const got = [...unfinished.got, char];
  if (got.length < charsNeeded(unfinished.need, got)) {
    return { state: { ...state, unfinished: { ...unfinished, got } } };
  }
  const command = withChars(unfinished.command, unfinished.into, got);
  const rest: ParserState = { ...state, unfinished: undefined };
  if (unfinished.into === "target") return complete(rest, command);
  return { state: INITIAL, command };
}

/**
 * The commit of an IME while the parser waits for a character: its first
 * grapheme is the argument (`f` then `あ`). With nothing awaited it is
 * dropped, and what was pending is cancelled.
 */
export function commit(state: ParserState, text: string): StepResult {
  if (!awaitsChar(state)) return CANCELLED;
  if (state.filter === true) return { state };
  const first = graphemes(text)[0]?.text;
  const result = giveChar(
    {
      ...state,
      typed: first === undefined ? state.typed : [...state.typed, first],
    },
    first,
  );
  return settled(state, result);
}

/** The line typed for `awaitedLine` (the text after `:`, `/`, `?`). */
export function submitLine(state: ParserState, line: string): StepResult {
  const unfinished = state.unfinished;
  if (unfinished?.kind !== "line") {
    throw new Error("parser: a command line with none awaited");
  }
  const command = withLine(unfinished.command, unfinished.into, line);
  const rest: ParserState = { ...state, unfinished: undefined };
  return settled(
    state,
    unfinished.into === "target"
      ? complete(rest, command)
      : { state: INITIAL, command },
  );
}

const MAX_ALIAS_DEPTH = 16;

/**
 * One key. `mode` is the engine's keymap mode (`normal`, `visual`, `insert`
 * or `replace`; `operator` and `textObject` are the parser's own).
 */
export function step(
  state: ParserState,
  key: Key,
  mode: EngineKeymapMode,
  keymap: Keymap,
  context: Omit<LookupContext, "operator">,
): StepResult {
  if (state.filter === true)
    return key === "<CR>" ? settled(state, CANCELLED) : { state };
  return settled(
    state,
    feed(
      { ...state, typed: [...state.typed, key] },
      key,
      mode,
      keymap,
      context,
      0,
    ),
  );
}

function feed(
  state: ParserState,
  key: Key,
  mode: EngineKeymapMode,
  keymap: Keymap,
  context: Omit<LookupContext, "operator">,
  depth: number,
): StepResult {
  if (state.unfinished?.kind === "line") {
    throw new Error(
      "parser: a key while the command line is open; it is the command line's",
    );
  }
  if (awaitsChar(state)) return giveChar(state, keyChar(key));

  const insertLike = isTyping(mode);
  const lookupContext: LookupContext = {
    ...context,
    operator: state.operator?.id,
  };
  if (insertLike) {
    const keys = [...state.keys, key];
    let found = keymap.lookup(mode, keys, lookupContext);
    let chars: string[] = [];
    if (found.kind === "none" && keys.length === 1 && isPlainChar(key)) {
      found = keymap.lookup(mode, [CHAR_KEY], lookupContext);
      chars = [key];
    }
    if (found.kind === "none") return CANCELLED;
    if (found.kind === "prefix") return { state: { ...state, keys } };
    return bound({ ...state, keys }, found.binding, mode, keymap, context, {
      chars,
      depth,
    });
  }

  if (state.keys.length === 0 && state.objectKind === undefined) {
    const digit = /^[0-9]$/u.test(key) ? Number(key) : undefined;
    if (digit !== undefined && (digit > 0 || state.count !== undefined)) {
      return { state: { ...state, count: (state.count ?? 0) * 10 + digit } };
    }
    if (key === '"' && state.operator === undefined) {
      return { state: { ...state, awaitingRegister: true } };
    }
    if (state.operator !== undefined && state.forced === undefined) {
      if (key === "v" || key === "V" || key === "<C-v>") {
        return { state: { ...state, forced: key } };
      }
    }
    if (state.operator !== undefined || mode === "visual") {
      if (key === "i" || key === "a") {
        return {
          state: { ...state, objectKind: key === "i" ? "inner" : "around" },
        };
      }
    }
  }

  const keys = [...state.keys, key];
  const table: KeymapMode =
    state.objectKind !== undefined
      ? "textObject"
      : state.operator !== undefined
        ? "operator"
        : mode;
  const found = keymap.lookup(table, keys, lookupContext);
  if (found.kind === "none") {
    const own = state.absent?.keys;
    if (table === "operator" && own !== undefined) {
      // Its own keys again: the lines, as an operator's.
      if (keys.some((one, i) => one !== own[i])) return CANCELLED;
      if (keys.length < own.length) return { state: { ...state, keys } };
      const command: Command = {
        kind: "operator",
        id: ABSENT_ID,
        target: { kind: "line" },
        chars: [],
        keys: state.typed,
      };
      return { state: INITIAL, command };
    }
    if (table !== mode) return CANCELLED;
    const absent = absentKeys(keys);
    if (absent.kind === "prefix") return { state: { ...state, keys } };
    return absent.kind === "none"
      ? CANCELLED
      : pressAbsent(state, absent.key, mode === "visual");
  }
  if (found.kind === "prefix") return { state: { ...state, keys } };
  return bound({ ...state, keys }, found.binding, mode, keymap, context, {
    chars: [],
    depth,
  });
}

/**
 * An entry asked for by itself, no key looked up (`Engine.act`,
 * `:action:<id>`): what its `binding` does where the parser is, after a
 * count, a register or an operator typed before it; what else waits (the
 * start of a longer key, a character to come) is given up. `keys` are the keys
 * DevHub has for it, for what keeps what was typed.
 */
export function press(
  before: ParserState,
  binding: BoundTo,
  keys: readonly Key[],
  mode: EngineKeymapMode,
  keymap: Keymap,
  context: Omit<LookupContext, "operator">,
): StepResult {
  const state =
    awaitsChar(before) ||
    before.keys.length > 0 ||
    before.objectKind !== undefined ||
    before.absent !== undefined
      ? INITIAL
      : before;
  return bound(
    { ...state, typed: [...state.typed, ...keys], keys },
    binding,
    mode,
    keymap,
    context,
    { chars: [], depth: 0 },
  );
}

/** What `binding`, which `state.keys` came to, does. */
function bound(
  state: ParserState,
  binding: BoundTo,
  mode: EngineKeymapMode,
  keymap: Keymap,
  context: Omit<LookupContext, "operator">,
  at: { readonly chars: readonly string[]; readonly depth: number },
): StepResult {
  const { keys } = state;
  const { depth } = at;
  const needOf = (count: CharCount): CharsNeeded =>
    typeof count === "number"
      ? count
      : (chars) => count({ recording: context.recording, chars });
  if (isTyping(mode)) {
    if (binding.kind === "feed") {
      return {
        state: INITIAL,
        command: { kind: "feed", parts: binding.parts, keys: state.typed },
      };
    }
    if (binding.kind !== "insert") {
      throw new Error(`parser: a ${binding.kind} in ${mode} mode`);
    }
    const command: Command = {
      kind: "insert",
      id: binding.id,
      chars: at.chars,
      keys: state.typed,
    };
    return needs(state, command, needOf(binding.chars), undefined, "command");
  }

  const register = state.register;
  const operator = state.operator;

  switch (binding.kind) {
    case "alias": {
      if (depth >= MAX_ALIAS_DEPTH) {
        throw new Error(
          `parser: aliases nest more than ${String(MAX_ALIAS_DEPTH)} deep at ${keys.join("")}`,
        );
      }
      let next: StepResult = { state: { ...state, keys: [] } };
      for (const k of binding.keys) {
        if (next.command !== undefined || next.cancelled) {
          throw new Error(
            `parser: the alias ${keys.join("")} → ${binding.keys.join("")} completes before its last key`,
          );
        }
        // An alias stands for DevHub's own keys, whatever the person bound.
        next = feed(
          next.state,
          k,
          mode,
          keymap,
          { ...context, noremap: true },
          depth + 1,
        );
      }
      return next;
    }
    case "operator": {
      if (operator === undefined && mode === "visual") {
        const command: Command = {
          kind: "operator",
          id: binding.id,
          target: { kind: "selection" },
          chars: [],
          keys: state.typed,
          register,
          count: state.count,
        };
        return needs(
          {
            ...state,
            operator: {
              id: binding.id,
              charsAfterTarget: needOf(binding.charsAfterTarget),
            },
          },
          command,
          needOf(binding.charsAfterTarget),
          undefined,
          "command",
        );
      }
      // A new operator, or one continuing the waiting one's keys (`ys`).
      return {
        state: {
          ...state,
          keys: [],
          count: undefined,
          operator: {
            id: binding.id,
            count: operator
              ? multiply(operator.count, state.count)
              : state.count,
            charsAfterTarget: needOf(binding.charsAfterTarget),
          },
        },
      };
    }
    case "operatorLine":
    case "motion":
    case "textObject": {
      if (binding.kind === "textObject" && operator === undefined) {
        if (mode !== "visual") {
          throw new Error(
            "parser: a text object outside visual mode with no operator",
          );
        }
        return {
          state: INITIAL,
          command: {
            kind: "textObject",
            id: binding.id,
            objectKind: state.objectKind ?? "inner",
            keys: state.typed,
            register,
            count: state.count,
          },
        };
      }
      if (operator === undefined) {
        if (binding.kind !== "motion") {
          throw new Error(
            `parser: an ${binding.kind} with no operator waiting`,
          );
        }
        const command: Command = {
          kind: "motion",
          id: binding.id,
          chars: [],
          keys: state.typed,
          register,
          count: state.count,
        };
        return needs(
          state,
          command,
          needOf(binding.chars),
          binding.line,
          "command",
        );
      }
      const forced = state.forced;
      const target: Target =
        binding.kind === "operatorLine"
          ? { kind: "line", forced }
          : binding.kind === "textObject"
            ? {
                kind: "textObject",
                id: binding.id,
                objectKind: state.objectKind ?? "inner",
                forced,
              }
            : { kind: "motion", id: binding.id, chars: [], forced };
      const command: Command = {
        kind: "operator",
        id: operator.id,
        target,
        chars: [],
        keys: state.typed,
        register,
        count: multiply(operator.count, state.count),
      };
      if (binding.kind === "motion") {
        return needs(
          state,
          command,
          needOf(binding.chars),
          binding.line,
          "target",
        );
      }
      return complete(state, command);
    }
    case "action": {
      const command: Command = {
        kind: "action",
        id: binding.id,
        chars: [],
        keys: state.typed,
        register,
        count: operator ? multiply(operator.count, state.count) : state.count,
      };
      return needs(
        state,
        command,
        needOf(binding.chars),
        binding.line,
        "command",
      );
    }
    case "feed": {
      // What was typed before it (a count, a register, an operator waiting
      // for its target) goes on into its keys, looked up as typed (Vim's
      // typeahead); a command takes none of it.
      const before = state.typed.slice(0, state.typed.length - keys.length);
      const [first] = binding.parts;
      const parts: readonly FeedPart[] =
        before.length > 0 && first.kind === "keys"
          ? [{ kind: "keys", keys: before, noremap: false }, ...binding.parts]
          : binding.parts;
      return {
        state: INITIAL,
        command: { kind: "feed", parts, keys: state.typed },
      };
    }
    case "insert":
      throw new Error(`parser: an insert-mode entry in ${mode} mode`);
  }
}
