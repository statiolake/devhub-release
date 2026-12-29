/**
 * The command line's interpreter (`docs/keybindings.md` "The command
 * line"): one grammar for every command DevHub runs by name, typed on the
 * command line or named by a key binding.
 *
 * **One declaration per command** (`CommandDeclaration`): its name, title,
 * what it needs, whether it takes a range, and either the set of its
 * signatures (overloads, each plain data: positionals and flags with
 * schemas, `model/schema.ts`), or that it interprets its own line
 * (`ownLine`: Vim's `:s`, `:g`, `:normal`, the Editor's ex commands).
 * Signatures may be derived from a registry (one `set` signature per
 * setting), never written twice. Reading, refusing, completing and help
 * all come from the declaration.
 *
 * **Reading a line** (`readLine`):
 *
 * 1. Blanks and `:` before the command are skipped. A command declared
 *    `range` may be preceded by a range of Vim's addresses. The name is a
 *    declared name, or a prefix of one at least its `abbreviation` (Vim's
 *    rule). Range and name are read as the Editor reads them
 *    (`lineHead.ts`). Only an `ownLine` command's name
 *    may run into its text (`:s/a/b/`, `:w!`), and it gets the rest of the
 *    line as typed.
 * 2. **The declaration reads the line** (`walk`): each signature takes what
 *    is next, one part after another. A part shaped as an option
 *    (`argumentWords.ts`: `-s`, `--name`, `--name=value`) is one, in any
 *    place; `--` ends them, and `--help` or `-h` before it asks for help.
 *    Every other part is a value, and the declared type of the parameter or
 *    the flag it is for says how it is written, never what it looks like: a
 *    list or an object is JSON, read to where it balances; anything else is
 *    a word (`true`, `4`, `crlf`, `[x]`), or a quoted string (`'…'`
 *    literal, `"…"` with `\"` and `\\`; always a string).
 * 3. **Resolution**: a word is coerced to the schema it meets (`4` to a
 *    number, `crlf` to the enum it spells, any word to a string), a quoted
 *    string is only a string. A flag that takes a value takes
 *    `--name=value` or the part after it, whatever that looks like. A flag
 *    is given once, but one declared `many`: given again it is refused,
 *    since nothing says which of the two is meant. Exactly
 *    one signature must accept: none, and the error is the nearest
 *    signature's (what was expected where); more than one, and the line is
 *    ambiguous, naming them. No signature has precedence and no position
 *    decides alone.
 *
 * What is wrong with a line is data (`Problem`); its words are the asker's.
 * This file's are the command line's (`said`), which says the first of
 * them; `devhub --tell`'s verbs, one signature each, are read by the same
 * walk (`takeArgs`) and refused in `--tell`'s own words
 * (`main/cli/tell/line.ts`).
 *
 * Arguments given apart (a binding's `args`, the words of `devhub --tell`)
 * are read by the same signatures (`readArgs`). Each is one part and is
 * taken as it is written: the line's quoting is the line's. Pure.
 */

import type { TextSpan } from "./textParts.js";
import { othersWords } from "./cutText.js";
import {
  asksForHelp,
  END_OF_OPTIONS,
  optionShaped,
  STDIN_TEXT,
} from "./argumentWords.js";
import { searchNames } from "./fuzzy.js";
import { displayKeys } from "./keyNotation.js";
import {
  coerceString,
  coerceWord,
  describeSchema,
  isStructured,
  schemaWords,
  type CandidateSource,
  type Checked,
  type Schema,
} from "./schema.js";
import { joined } from "./japaneseSpacing.js";
import {
  type LineHead,
  commandNameRefusal,
  namedBy,
  type NamedCommand,
  readLineHead,
} from "./lineHead.js";
import { noSuchCommand } from "./noSuchCommand.js";
import {
  bestFirst,
  matching,
  movedTo,
  type ListReader,
  nothingTyped,
} from "./picker.js";

/** What a line with no command in it is refused with. */
const NO_COMMAND = "コマンドがありません";

export type { CandidateSource } from "./schema.js";

export interface Parameter {
  readonly name: string;
  readonly schema: Schema;
  readonly title?: string;
  /** It may be left out (only the last ones may). */
  readonly optional?: boolean;
  /** It takes every positional left, as a list (the last one only). */
  readonly many?: boolean;
  /** A lone `-` before any `--` is no text of its own: it stands for what is piped in. */
  readonly stdin?: boolean;
}

export interface FlagParameter {
  /** `persist`: typed `--persist`. */
  readonly name: string;
  /** One letter: `-p`. */
  readonly short?: string;
  /** What it takes; none: a switch. */
  readonly schema?: Schema;
  readonly title?: string;
  /** It may be given again, each time with a value more: a list. */
  readonly many?: boolean;
}

/** One overload: plain data. */
export interface Signature {
  readonly positionals?: readonly Parameter[];
  readonly flags?: readonly FlagParameter[];
  /** What this overload does, when it differs from the command's title. */
  readonly title?: string;
}

export interface CommandDeclaration extends NamedCommand {
  /** What it does. None declared: its help and its completion say its usage only. */
  readonly title?: string;
  /**
   * The same in English, when the title is not: said under it in its help
   * and the completion menu's details, and matched as the title is.
   */
  readonly english?: string;
  /** Where it belongs (`ワークスペース`, `エディタ`): said in its help, beside the completion menu. */
  readonly category?: string;
  /** The keys in effect that reach it, written out (`⌘Q f`): the binding table's. */
  readonly keys?: readonly string[];
  /** Whose it is: DevHub's (`nothing`), the Editor's, or its file tree's. */
  readonly needs: "nothing" | "editor" | "tree";
  /** It may be preceded by a range of lines. */
  readonly range?: boolean;
  /** It interprets its own line (Vim's ex commands): no signatures. */
  readonly ownLine?: boolean;
  /**
   * An Editor's command that is every pane's (`:split`, `:close`,
   * `docs/keybindings.md` "Three ways to open"): where no Editor has the
   * keys, DevHub runs this `pane` line on the focused pane (`whoRuns`).
   */
  readonly pane?: PaneLine;
  /** Its overloads; none: it takes nothing. */
  readonly signatures?: readonly Signature[];
  /**
   * It cannot run here now (nothing for it to act on, no Editor for an
   * Editor's command): still named, its completion item disabled, and a
   * line naming it is refused, saying why, where it runs.
   */
  readonly disabled?: true;
  /** Why it is disabled, when the table knows: said in its help. */
  readonly reason?: string;
}

/** A `pane` line an Editor's command stands for where there is no Editor. */
export interface PaneLine {
  /** The words after `pane`. */
  readonly words: readonly string[];
  /** `!` after the name adds `--force` (a close). */
  readonly force?: true;
}

/** The commands a line can name. */
export interface CommandTable {
  all(): readonly CommandDeclaration[];
}

/** A line, read. */
export interface Invocation {
  readonly command: CommandDeclaration;
  /** The signature that accepted it (none for an `ownLine` command). */
  readonly signature?: Signature;
  /** The range as typed (`%`, `5,10`), when one was. */
  readonly range?: string;
  readonly flags: Readonly<Record<string, unknown>>;
  /** Each positional's value by name (a `many` one's: a list). */
  readonly arguments: Readonly<Record<string, unknown>>;
  /** Its `stdin` parameter was given as `-`: its text is what is piped in. */
  readonly stdin?: true;
  /** The line after the name, as typed (what an `ownLine` command reads). */
  readonly text: string;
}

export type ReadResult =
  | { readonly kind: "run"; readonly invocation: Invocation }
  | { readonly kind: "help"; readonly command: CommandDeclaration }
  | {
      readonly kind: "refused";
      readonly message: string;
      /** Where in the line the problem is (which argument, where they are given apart). */
      readonly at: number;
    };

// ---- the head: a range and a name ------------------------------------------------------

/** A name that is a word of its own: `show_page:o/r`, `ext:o/r:x`, `files:copy`. */
const NAME_WORD = /^[^\s]+/u;

/** How a line begins, over the table. */
interface Head
  extends Pick<
    LineHead<CommandDeclaration>,
    "nameStart" | "nameEnd" | "typed"
  > {
  readonly command: CommandDeclaration | undefined;
  readonly range: string | undefined;
  /** Up to here a name is still being typed: `:key` may become one, though `:k` reads it. */
  readonly nameTo: number;
  /** Why no command is named: no such one, more than one, a range that is none. */
  readonly refused?: string;
}

/** The range and the name at the start of `line`. */
export function readHead(table: CommandTable, line: string): Head {
  const all = table.all();
  const { machine, rangeText, nameStart, error, ...named } = readLineHead(
    line,
    (typed) => namedBy(all, typed),
  );
  const range = rangeText === "" ? undefined : rangeText;
  // A name that is a word of its own comes first (`new_workspace` is no
  // `:new`); else its letters are the name and may run into its text
  // (`5,10d`, `%s/a/b/`, `w!`).
  const start = error === undefined ? nameStart : line.search(/[^\s:]/u);
  const word = NAME_WORD.exec(line.slice(start))?.[0] ?? "";
  const whole = namedBy(all, word);
  const [matches, typed] =
    whole.length > 0 ? [whole, word] : [named.matches, named.typed];
  const command = matches.length === 1 ? matches[0] : undefined;
  // `:machine` is the Editor's modifier: DevHub's commands take none.
  if (command !== undefined && (!machine || command.needs === "editor"))
    return {
      command,
      range,
      nameStart: start,
      nameEnd: start + typed.length,
      nameTo: whole.length > 0 ? start + word.length : named.lettersEnd,
      typed,
    };
  return {
    command: undefined,
    range,
    nameStart: start,
    nameEnd: start + word.length,
    nameTo: start + word.length,
    typed: word,
    refused:
      error?.words ??
      (word === ""
        ? NO_COMMAND
        : commandNameRefusal(
            matches.length > 1 ? typed : word,
            matches.length,
          )),
  };
}

/**
 * Whether `line` may name a command `table` lacks and another table has:
 * its name is a word none here is, or one here run into what no text of a
 * command begins with (`new_workspace` is no `:new` of `_workspace`).
 */
export function mayNameAnother(table: CommandTable, line: string): boolean {
  const { command, typed, nameEnd } = readHead(table, line);
  return command === undefined
    ? /^[a-z]/iu.test(typed)
    : /^[a-z]/iu.test(typed) && /^[_:]/u.test(line.slice(nameEnd));
}

// ---- parts: what stands next, one after another ----------------------------------------------

type Refusal = Omit<Extract<ReadResult, { kind: "refused" }>, "kind">;

const isRefusal = (x: object): x is Refusal => "message" in x;

/** An option, taken: its value, when it has one, is the next `value`. */
interface Option extends TextSpan {
  readonly long: boolean;
  readonly name: string;
  /** `--name=`: its value is written on it. */
  readonly assigned: boolean;
}

/** A value, taken as its schema writes one. */
export interface Value extends TextSpan {
  readonly read: Checked;
  /** As a message quotes it. */
  readonly text: string;
}

/**
 * What a command is given, taken part by part by one signature. Nothing
 * says what a value is before `value` is asked for one of a schema.
 */
interface Parts {
  /** Where they end. */
  readonly end: number;
  /** Whether a `--` was taken: what is next is a value, whatever it looks like. */
  readonly optionsOver: boolean;
  /** Whether nothing is left. */
  over(): boolean;
  /** The next part, taken when it is an option; a `--` before it is taken too. */
  option(): Option | undefined;
  /** The next part, taken as a value of `schema`. */
  value(schema: Schema): Value;
}

/** Arguments given apart: each is one part, as it is written. */
class ArgumentParts implements Parts {
  readonly end: number;
  optionsOver = false;
  private next = 0;
  /** What an option taken last has after its `=`. */
  private assigned: string | undefined;

  constructor(private readonly args: readonly string[]) {
    this.end = args.length;
  }

  over(): boolean {
    return this.next >= this.args.length;
  }

  option(): Option | undefined {
    if (this.optionsOver || this.over()) return undefined;
    const arg = this.args[this.next];
    if (arg === END_OF_OPTIONS) {
      this.optionsOver = true;
      this.next++;
      return undefined;
    }
    if (!optionShaped(arg)) return undefined;
    const equals = arg.indexOf("=");
    this.assigned = equals < 0 ? undefined : arg.slice(equals + 1);
    const start = this.next++;
    return {
      ...optionNamed(equals < 0 ? arg : arg.slice(0, equals)),
      assigned: equals >= 0,
      start,
      end: this.next,
    };
  }

  value(schema: Schema): Value {
    const written = this.assigned;
    this.assigned = undefined;
    const start = written === undefined ? this.next++ : this.next - 1;
    const text = written ?? this.args[start];
    return { read: coerceWord(schema, text), text, start, end: this.next };
  }
}

/** A typed line from `next`: its parts stand apart by blanks and are quoted. */
class LineParts implements Parts {
  readonly end: number;
  optionsOver = false;
  /** What is next is what an option taken last has after its `=`. */
  private assigned = false;

  constructor(
    private readonly line: string,
    private next: number,
  ) {
    this.end = line.length;
  }

  over(): boolean {
    this.next = afterBlanks(this.line, this.next);
    return this.next >= this.end;
  }

  option(): Option | undefined {
    if (this.optionsOver || this.over()) return undefined;
    const start = this.next;
    const word = optionAt(this.line, start);
    if (word === undefined) return undefined;
    const after = start + word.length;
    if (word === END_OF_OPTIONS) {
      this.optionsOver = true;
      this.next = after;
      return undefined;
    }
    this.assigned = this.line[after] === "=";
    this.next = this.assigned ? after + 1 : after;
    return {
      ...optionNamed(word),
      assigned: this.assigned,
      start,
      end: this.assigned ? wordAt(this.line, after + 1).end : after,
    };
  }

  value(schema: Schema): Value {
    const start = this.assigned ? this.next : afterBlanks(this.line, this.next);
    this.assigned = false;
    const value = valueAt(this.line, start, schema);
    this.next = value.end;
    return value;
  }
}

function optionNamed(word: string): Pick<Option, "long" | "name"> {
  const long = word.startsWith("--");
  return { long, name: word.slice(long ? 2 : 1) };
}

function afterBlanks(line: string, i: number): number {
  while (i < line.length && /\s/u.test(line[i])) i++;
  return i;
}

/** The option-shaped word at `i` (up to a `=`), or a `--`, if the word there is one (unquoted). */
function optionAt(line: string, i: number): string | undefined {
  if (line[i] !== "-") return undefined;
  let j = i;
  while (j < line.length && !/\s/u.test(line[j]) && line[j] !== "=") j++;
  const head = line.slice(i, j);
  if (/['"\\]/u.test(head)) return undefined;
  const word = line[j] === "=" ? `${head}=` : head;
  return optionShaped(word) || head === END_OF_OPTIONS ? head : undefined;
}

/** Whether the line asks for help from `from` on, as words given apart do (`asksForHelp`). */
function lineAsksForHelp(line: string, from: number): boolean {
  const words: string[] = [];
  for (let i = afterBlanks(line, from); i < line.length; ) {
    const { end, quoted } = wordAt(line, i);
    if (!quoted) words.push(line.slice(i, end));
    i = afterBlanks(line, end);
  }
  return asksForHelp(words);
}

const unclosed = (quote: string | undefined) => ({
  error: `${quote ?? ""} が閉じていません`,
});

/** The value at `i` of the line, written as `schema` is. */
function valueAt(line: string, i: number, schema: Schema): Value {
  if (isStructured(schema) && (line[i] === "{" || line[i] === "[")) {
    const end = jsonEnd(line, i);
    if (typeof end !== "number")
      return {
        read: end,
        text: line.slice(i),
        start: i,
        end: line.length,
      };
    const text = line.slice(i, end);
    return { read: coerceWord(schema, text), text, start: i, end };
  }
  const word = wordAt(line, i);
  return {
    read:
      word.open !== undefined
        ? unclosed(word.open)
        : word.quoted
          ? coerceString(schema, word.text)
          : coerceWord(schema, word.text),
    text: word.text,
    start: i,
    end: word.end,
  };
}

/** Where the JSON value at `i` ends (it starts with `{` or `[`): where it balances. */
function jsonEnd(line: string, i: number): number | { error: string } {
  let depth = 0;
  for (let j = i; j < line.length; j++) {
    const c = line[j];
    if (c === '"') {
      j++;
      while (j < line.length && line[j] !== '"') j += line[j] === "\\" ? 2 : 1;
      if (j >= line.length) return { error: "JSON の文字列が閉じていません" };
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return unclosed(line[i]);
}

interface Word {
  readonly text: string;
  /** Some of it is quoted: it is a string. */
  readonly quoted: boolean;
  /** The quote that is not closed: it runs to the line's end. */
  readonly open?: string;
  readonly end: number;
}

/** The word at `i`, to the next blank outside its quotes. */
function wordAt(line: string, i: number): Word {
  let text = "";
  let quoted = false;
  while (i < line.length && !/\s/u.test(line[i])) {
    const c = line[i];
    if (c === "'") {
      const close = line.indexOf("'", i + 1);
      if (close < 0) return { text, quoted: true, open: c, end: line.length };
      text += line.slice(i + 1, close);
      quoted = true;
      i = close + 1;
    } else if (c === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') {
        if (line[j] === "\\" && (line[j + 1] === '"' || line[j + 1] === "\\"))
          j++;
        text += line[j];
        j++;
      }
      if (j >= line.length)
        return { text, quoted: true, open: c, end: line.length };
      quoted = true;
      i = j + 1;
    } else if (c === "\\" && i + 1 < line.length) {
      text += line[i + 1];
      quoted = true;
      i += 2;
    } else {
      text += c;
      i++;
    }
  }
  return { text, quoted, end: i };
}

// ---- resolution: the signatures ----------------------------------------------------------

const NO_ARGUMENTS: readonly Signature[] = [{}];

function signaturesOf(command: CommandDeclaration): readonly Signature[] {
  return command.signatures ?? NO_ARGUMENTS;
}

/** What is wrong with what a signature was given, and where; its words are the asker's. */
export type Problem = {
  /** Where in the line it is (which argument, where they are given apart). */
  readonly at: number;
  /** How many arguments were taken before the first problem there is. */
  readonly progress: number;
} & (
  | {
      readonly kind: "unknown-option";
      /** `--name` or `-n`. */
      readonly option: string;
      /** The parameter a text there would have been. */
      readonly next: Parameter | undefined;
    }
  /** A switch, given `=value`. */
  | { readonly kind: "takes-no-value"; readonly flag: FlagParameter }
  /** Nothing stands after a flag that takes a value. */
  | { readonly kind: "wants-value"; readonly flag: FlagParameter }
  /** A flag that is given once, given again. */
  | { readonly kind: "given-twice"; readonly flag: FlagParameter }
  /** What stands there is no value of the parameter's or the flag's type. */
  | {
      readonly kind: "wrong-value";
      /** The parameter's name, or `--name`. */
      readonly name: string;
      readonly schema: Schema;
      readonly value: Value;
      readonly reason: string;
    }
  /** Past the last parameter. */
  | { readonly kind: "too-many"; readonly value: Value }
  | { readonly kind: "missing"; readonly parameter: Parameter }
);

/** A problem as it is met, before how far the line got is known. */
type Met<P> = P extends Problem ? Omit<P, "progress"> : never;

/** What one signature was given, and everything wrong with it, in the line's order. */
export interface GivenArguments {
  /** Each flag given, with its values in order (a switch has none). */
  readonly flags: ReadonlyMap<string, readonly Value[]>;
  /** The values that are no flag's, in order, past the last parameter too. */
  readonly positionals: readonly Value[];
  /** The `stdin` parameter was given as `-`: its text is what is piped in. */
  readonly stdin: boolean;
  readonly problems: readonly Problem[];
}

/** Where a signature stands at the part being typed, for completion. */
interface Place {
  /** Where that part starts. */
  readonly start: number;
  /** A flag whose value it is. */
  readonly flagValue?: FlagParameter;
  /** The positional it is, when it is no flag. */
  readonly next?: Parameter;
  readonly usedFlags: ReadonlySet<string>;
}

/**
 * One signature's reading of `parts`, to their end whatever is wrong with
 * them. `partial`: they are a line up to the caret, and the last part, when
 * it runs to the caret, is still being typed: it is left out, and `place`
 * says where the signature stands there.
 */
function walk(
  signature: Signature,
  parts: Parts,
  partial: boolean,
): { readonly given: GivenArguments; readonly place: Place } {
  const flags = new Map<string, Value[]>();
  const positionals: Value[] = [];
  const problems: Problem[] = [];
  const declared = signature.flags ?? [];
  const parameters = signature.positionals ?? [];
  let taken = 0;
  let stdin = false;
  const parameterAt = (index: number): Parameter | undefined => {
    const last = parameters.at(-1);
    return parameters[index] ?? (last?.many === true ? last : undefined);
  };
  const wrong = (problem: Met<Problem>) => {
    problems.push({ ...problem, progress: problems[0]?.progress ?? taken });
  };
  const stand = (start: number, flagValue?: FlagParameter) => {
    const next =
      flagValue === undefined ? parameterAt(positionals.length) : undefined;
    return {
      given: { flags, positionals, stdin, problems },
      place: {
        start,
        ...(flagValue === undefined ? {} : { flagValue }),
        ...(next === undefined ? {} : { next }),
        usedFlags: new Set(flags.keys()),
      },
    };
  };
  const typing = (part: { readonly end: number }) =>
    partial && part.end === parts.end;
  /** The value taken, or what is wrong with it. */
  const judge = (name: string, schema: Schema, value: Value) => {
    if ("error" in value.read)
      wrong({
        kind: "wrong-value",
        name,
        schema,
        value,
        reason: value.read.error,
        at: value.start,
      });
    else taken++;
  };
  for (;;) {
    const option = parts.option();
    if (option !== undefined) {
      const flag = declared.find((f) =>
        option.long ? f.name === option.name : f.short === option.name,
      );
      // One with a value on it is being typed as far as the value is.
      const valued = option.assigned && flag?.schema !== undefined;
      if (!valued && typing(option)) return stand(option.start);
      if (flag === undefined) {
        wrong({
          kind: "unknown-option",
          option: `${option.long ? "--" : "-"}${option.name}`,
          next: parameterAt(positionals.length),
          at: option.start,
        });
        if (option.assigned) parts.value({ type: "string" });
        continue;
      }
      if (flags.has(flag.name) && flag.many !== true)
        wrong({ kind: "given-twice", flag, at: option.start });
      if (flag.schema === undefined) {
        if (option.assigned) {
          wrong({ kind: "takes-no-value", flag, at: option.start });
          parts.value({ type: "string" });
          continue;
        }
        flags.set(flag.name, []);
        taken++;
        continue;
      }
      if (!option.assigned && parts.over()) {
        if (partial) return stand(parts.end, flag);
        wrong({ kind: "wants-value", flag, at: parts.end });
        break;
      }
      const value = parts.value(flag.schema);
      if (typing(value))
        return option.assigned ? stand(option.start) : stand(value.start, flag);
      flags.set(flag.name, [...(flags.get(flag.name) ?? []), value]);
      judge(`--${flag.name}`, flag.schema, value);
      continue;
    }
    if (parts.over()) break;
    const parameter = parameterAt(positionals.length);
    // Past the last one, what is there is no value of any type: a word.
    const value = parts.value(parameter?.schema ?? { type: "string" });
    if (typing(value)) return stand(value.start);
    if (parameter === undefined)
      wrong({ kind: "too-many", value, at: value.start });
    else {
      if (parameter.stdin === true)
        stdin =
          value.text === STDIN_TEXT &&
          !parts.optionsOver &&
          positionals.length < parameters.length;
      judge(parameter.name, parameter.schema, value);
    }
    positionals.push(value);
  }
  if (!partial)
    for (const parameter of parameters.slice(positionals.length))
      if (parameter.optional !== true)
        wrong({ kind: "missing", parameter, at: parts.end });
  return stand(parts.end);
}

/**
 * Arguments given apart, as the one signature takes them: for a caller that
 * says itself what is wrong with them (`devhub --tell`'s verbs).
 */
export function takeArgs(
  signature: Signature,
  args: readonly string[],
): GivenArguments {
  return walk(signature, new ArgumentParts(args), false).given;
}

/** Why a flag given again is refused, for whoever reads a line by these signatures. */
export function givenTwice(flag: FlagParameter): string {
  return moreThanOnce(
    `--${flag.name}`,
    flag.schema === undefined ? "" : "どの値を使うのか決められないので、",
  );
}

/** What is given again where it goes once. */
export function moreThanOnce(given: string, why = ""): string {
  return `${given} が 2 回以上あります。${why}1 回にしてください`;
}

/** What a parameter that was not given takes: what it is said to be, where its type says only that it is text. */
function wantedOf({ schema }: Parameter): string {
  return schema.type === "string" && schema.candidates === undefined
    ? (schema.description ?? describeSchema(schema))
    : describeSchema(schema);
}

/** A problem, in the command line's words. */
function said(
  command: CommandDeclaration,
  signature: Signature,
  problem: Problem,
): string {
  switch (problem.kind) {
    case "unknown-option": {
      const flags = signature.flags ?? [];
      return `${command.name} に ${problem.option} というフラグはありません${
        flags.length === 0
          ? ""
          : ` (あるのは ${flags.map((f) => `--${f.name}`).join(", ")})`
      }${
        problem.next?.schema.type === "string"
          ? `。文字として渡すなら ${END_OF_OPTIONS} の後に書いてください`
          : ""
      }`;
    }
    case "takes-no-value":
      return `--${problem.flag.name} は値を取りません`;
    case "wants-value":
      return joined(
        `--${problem.flag.name}`,
        "に",
        describeSchema(problem.flag.schema!),
        "を指定してください",
      );
    case "given-twice":
      return givenTwice(problem.flag);
    case "wrong-value":
      return `${problem.name}: ${problem.reason}`;
    case "too-many":
      return `${command.name} がここで取る引数は ${String((signature.positionals ?? []).length)} 個までです: ${problem.value.text} は多すぎます`;
    case "missing":
      return joined(
        command.name,
        "の",
        problem.parameter.name,
        `（${wantedOf(problem.parameter)}）を指定してください`,
      );
  }
}

/** One line per signature, as help and an ambiguity say it. */
export function signatureText(
  command: CommandDeclaration,
  signature: Signature,
): string {
  const parts = [`:${command.range === true ? "[range]" : ""}${command.name}`];
  for (const p of signature.positionals ?? []) {
    const what =
      p.schema.type === "literal"
        ? p.schema.value
        : `<${p.name}: ${describeSchema(p.schema)}>`;
    const many = p.many === true ? "…" : "";
    parts.push(p.optional === true ? `[${what}${many}]` : `${what}${many}`);
  }
  for (const f of signature.flags ?? [])
    parts.push(
      `${
        f.schema === undefined
          ? `[--${f.name}]`
          : `[--${f.name}=<${describeSchema(f.schema)}>]`
      }${f.many === true ? "…" : ""}`,
    );
  return parts.join(" ");
}

/** The most words a refusal names in full: every action of a command, never every setting's key. */
const LISTED_WHOLE = 24;
/** How many it names of more than that. */
const LISTED = 4;

function listed(items: readonly string[]): string {
  const unique = [...new Set(items)];
  return unique.length <= LISTED_WHOLE
    ? unique.join("、")
    : `${unique.slice(0, LISTED).join("、")} ${othersWords(unique.length - LISTED, "個")}`;
}

type Accepted = {
  readonly signature: Signature;
  readonly given: GivenArguments;
};

/** The parts (read afresh by each) resolved against the command's signatures: exactly one must accept. */
function resolve(
  command: CommandDeclaration,
  parts: () => Parts,
): Accepted | Refusal {
  const results = signaturesOf(command).map((signature) => ({
    signature,
    given: walk(signature, parts(), false).given,
  }));
  const accepted = results.filter((r) => r.given.problems.length === 0);
  if (accepted.length === 1) return accepted[0];
  if (accepted.length > 1)
    return {
      message: `どの形か決まりません: この行は ${command.name} の ${String(accepted.length)} 通りの形に当てはまります: ${accepted
        .map((r) => signatureText(command, r.signature))
        .join("; ")}`,
      at: 0,
    };
  const failed = results.map(({ signature, given }) => ({
    signature,
    problem: given.problems[0],
  }));
  const best = Math.max(...failed.map((f) => f.problem.progress));
  const nearest = failed.filter((f) => f.problem.progress === best);
  // Those that reached a parameter say more than those that had none for
  // the part (`:set` alone against `:set key value`).
  const reached = nearest.filter((f) => f.problem.kind === "wrong-value");
  const candidates = reached.length > 0 ? reached : nearest;
  const first = candidates[0];
  const wanted = candidates.flatMap(({ problem }) =>
    problem.kind === "wrong-value" && problem.at === first.problem.at
      ? [problem]
      : [],
  );
  if (candidates.length > 1 && wanted.length === candidates.length) {
    const { text } = wanted[0].value;
    const names = [...new Set(wanted.map((w) => w.name))].join(" / ");
    return {
      message: `${names}: ${joined(
        ...(text === "" ? [] : [text, "は"]),
        listed(wanted.map((w) => describeSchema(w.schema))),
        "のいずれでもありません",
      )}`,
      at: first.problem.at,
    };
  }
  const absent = candidates.flatMap(({ problem }) =>
    problem.kind === "missing" ? [problem.parameter] : [],
  );
  if (candidates.length > 1 && absent.length === candidates.length) {
    const names = [...new Set(absent.map((p) => p.name))].join(" / ");
    return {
      message: joined(
        command.name,
        "の",
        names,
        `（${listed(absent.map(wantedOf))}）を指定してください`,
      ),
      at: first.problem.at,
    };
  }
  return {
    message: said(command, first.signature, first.problem),
    at: first.problem.at,
  };
}

/** What a signature that accepts was given, by name: one value, or a list for `many`. */
function byName({
  signature,
  given,
}: Accepted): Pick<Invocation, "flags" | "arguments"> {
  const read = (value: Value) => (value.read as { value: unknown }).value;
  const flags: Record<string, unknown> = {};
  for (const flag of signature.flags ?? []) {
    const values = given.flags.get(flag.name);
    if (values === undefined) continue;
    flags[flag.name] =
      flag.schema === undefined
        ? true
        : flag.many === true
          ? values.map(read)
          : read(values[0]);
  }
  const args: Record<string, unknown> = {};
  for (const [index, parameter] of (signature.positionals ?? []).entries()) {
    if (index >= given.positionals.length) break;
    args[parameter.name] =
      parameter.many === true
        ? given.positionals.slice(index).map(read)
        : read(given.positionals[index]);
  }
  return { flags, arguments: args };
}

/** A typed line, read. */
export function readLine(table: CommandTable, line: string): ReadResult {
  const head = readHead(table, line);
  if (head.command === undefined)
    return {
      kind: "refused",
      message: head.refused ?? noSuchCommand(head.typed),
      at: head.nameStart,
    };
  const command = head.command;
  if (head.range !== undefined && command.range !== true)
    return {
      kind: "refused",
      message: `${command.name} は範囲を取りません`,
      at: 0,
    };
  const text = line.slice(head.nameEnd);
  if (command.ownLine === true)
    return run({ command, range: head.range, flags: {}, arguments: {}, text });
  if (text !== "" && !/^\s/u.test(text))
    return {
      kind: "refused",
      message: noSuchCommand(`${head.typed}${text.split(/\s/u)[0]}`),
      at: head.nameStart,
    };
  if (lineAsksForHelp(line, head.nameEnd)) return { kind: "help", command };
  return readParts(command, () => new LineParts(line, head.nameEnd), {
    range: head.range,
    text,
  });
}

/** Output of more than one line. */
export interface CommandOutput {
  /** The command (`:ls`); a message no command named is `メッセージ`'s. */
  readonly command: string;
  readonly text: string;
}

/**
 * What a line DevHub ran says back, nothing when it ran: refused, with why
 * (the line opens again with it), or a command's usage (`--help`), the
 * output of `:{name} --help`. Where it shows is where the line was opened
 * (`docs/keybindings.md` "Where it is typed").
 */
export type LineAnswer =
  | { readonly kind: "refused"; readonly reason: string }
  | ({ readonly kind: "help" } & CommandOutput);

/**
 * Who runs a typed line: what its head names decides, the same wherever the
 * line was typed. A command that needs no Editor is DevHub's, and main runs
 * it through the path its key takes; one of the file tree's (`files:<id>`)
 * is the tree's, as read. Any other line is the Editor's: the
 * Editor it was typed in reads it (an ex command, a range alone, `:!`),
 * and where there is no Editor it is refused, saying why — but a command
 * that is every pane's (`CommandDeclaration.pane`), which DevHub runs
 * there as its `pane` line (`line`), on the focused pane.
 */
export type LineRunner =
  | { readonly kind: "devhub"; readonly line?: string }
  | { readonly kind: "editor" }
  | {
      readonly kind: "tree";
      readonly command: CommandDeclaration;
      readonly read: ReadResult;
    }
  | Extract<LineAnswer, { kind: "refused" }>;

export function whoRuns(
  table: CommandTable,
  line: string,
  editor: boolean,
): LineRunner {
  const head = readHead(table, line);
  const command = head.command;
  if (command?.needs === "nothing") return { kind: "devhub" };
  if (editor && command?.needs === "tree") {
    return { kind: "tree", command, read: readLine(table, line) };
  }
  if (editor) return { kind: "editor" };
  if (command?.pane !== undefined) {
    // Its count, its file and its other arguments are the Editor's.
    const rest = line.slice(head.nameEnd).trim();
    const forced = command.pane.force === true && rest === "!";
    if (head.range !== undefined || (rest !== "" && !forced))
      return {
        kind: "refused",
        reason: `${command.name} の範囲と引数はエディタのものです: ここにエディタはありません`,
      };
    return {
      kind: "devhub",
      line: [
        "pane",
        ...command.pane.words,
        ...(forced ? ["--force"] : []),
      ].join(" "),
    };
  }
  if (command !== undefined)
    return { kind: "refused", reason: needsAnEditor(command.name) };
  return { kind: "refused", reason: head.refused ?? NO_COMMAND };
}

/**
 * Whether `line` runs where the line it would be typed on is: read by the
 * reader that runs it (`whoRuns`), over the same table. `reads` is the
 * Editor's own reading of a line of its (`LineTarget.reads`); none: there
 * is no Editor.
 */
export function lineRuns(
  table: CommandTable,
  line: string,
  reads?: (line: string) => boolean,
): boolean {
  if (readHead(table, line).command?.disabled === true) return false;
  const who = whoRuns(table, line, reads !== undefined);
  if (who.kind === "devhub")
    return readLine(table, who.line ?? line).kind !== "refused";
  if (who.kind === "tree") return who.read.kind !== "refused";
  return who.kind === "editor" && reads?.(line) === true;
}

/** Why an Editor's command is refused where there is no Editor. */
export function needsAnEditor(name: string): string {
  return `${name} はエディタのコマンドです: ここにエディタはありません`;
}

function readParts(
  command: CommandDeclaration,
  parts: () => Parts,
  rest: Pick<Invocation, "range" | "text">,
): ReadResult {
  const resolved = resolve(command, parts);
  if (isRefusal(resolved)) return { kind: "refused", ...resolved };
  return run({
    command,
    signature: resolved.signature,
    range: rest.range,
    ...byName(resolved),
    ...(resolved.given.stdin ? { stdin: true } : {}),
    text: rest.text,
  });
}

function run(
  invocation: Omit<Invocation, "range"> & { range: string | undefined },
): ReadResult {
  const { range, signature, ...rest } = invocation;
  return {
    kind: "run",
    invocation: {
      ...rest,
      ...(signature === undefined ? {} : { signature }),
      ...(range === undefined ? {} : { range }),
    },
  };
}

/**
 * Arguments given apart (a key binding's `args`, the words of
 * `devhub --tell`, an extension's), read against their command as a line
 * is, but for the quoting: each is one part, and what it says is taken as
 * it is written, blanks, quotes and brackets and all. A refusal's `at` is
 * the argument it is about. An `ownLine` command gets them joined by blanks.
 */
export function readArgs(
  command: CommandDeclaration,
  args: readonly string[],
): ReadResult {
  const text = args.join(" ");
  if (command.ownLine === true)
    return run({ command, range: undefined, flags: {}, arguments: {}, text });
  if (asksForHelp(args)) return { kind: "help", command };
  return readParts(command, () => new ArgumentParts(args), { text });
}

// ---- help -------------------------------------------------------------------------

/** The keys that reach a command, as the machine's own keyboard names them. */
function keysLine(
  command: CommandDeclaration,
  mark: (keys: string) => string,
): readonly string[] {
  return command.keys === undefined || command.keys.length === 0
    ? []
    : [
        `キー: ${command.keys.map((keys) => mark(displayKeys(keys))).join(", ")}`,
      ];
}

/** What a command is: what it does and the keys that reach it, from its declaration. */
function aboutLines(command: CommandDeclaration): readonly string[] {
  return [
    ...(command.title === undefined ? [] : [command.title]),
    ...(command.english === undefined ? [] : [command.english]),
    ...keysLine(command, (keys) => keys),
  ];
}

/** `tabN[ext]`: the name with what may be left out in brackets, as Vim's help writes it. */
function abbreviated(command: CommandDeclaration): string {
  const short = command.abbreviation;
  return short === undefined || short === command.name
    ? command.name
    : `${short}[${command.name.slice(short.length)}]`;
}

/** How it is typed: one line per signature, or an own line's one. */
function usageLines(command: CommandDeclaration): readonly string[] {
  if (command.ownLine === true)
    return [
      `:${command.range === true ? "[range]" : ""}${abbreviated(command)} …`,
    ];
  const lines: string[] = [];
  for (const signature of signaturesOf(command)) {
    lines.push(
      `${signatureText(command, signature)}${
        signature.title === undefined ? "" : `  — ${signature.title}`
      }`,
    );
    for (const f of signature.flags ?? [])
      if (f.title !== undefined)
        lines.push(
          `    --${f.name}${f.short === undefined ? "" : `, -${f.short}`}: ${f.title}`,
        );
    for (const p of signature.positionals ?? [])
      if (p.title !== undefined) lines.push(`    ${p.name}: ${p.title}`);
  }
  return lines;
}

/** A command's help (`--help`): what it is, then its usage, from its declaration. */
export function helpText(command: CommandDeclaration): string {
  return [...aboutLines(command), ...usageLines(command)].join("\n");
}

/**
 * The same help as completion's details: its usage, the details panel's
 * code line (as an LSP item's `detail` is its signature) ...
 */
export function helpUsage(command: CommandDeclaration): string {
  return usageLines(command).join("\n");
}

/**
 * ... and, under it, what it does, where it belongs and the keys that reach
 * it (Markdown, as an LSP item's documentation), in the UI's type.
 */
export function helpMarkdown(command: CommandDeclaration): string {
  const facts = [
    ...(command.category === undefined ? [] : [command.category]),
    ...keysLine(command, (keys) => `\`${keys}\``),
  ];
  return [
    ...(command.title === undefined ? [] : [command.title]),
    ...(command.english === undefined ? [] : [command.english]),
    ...(facts.length === 0 ? [] : [facts.join(" · ")]),
    ...(command.reason === undefined
      ? []
      : [`ここでは使えません: ${command.reason}`]),
  ].join("\n\n");
}

// ---- completion -------------------------------------------------------------------

export interface LineCompletion {
  /** What replaces the part being typed. */
  readonly insert: string;
  /** What the row reads: what it inserts (a command's name), as an Editor completion's label. */
  readonly label: string;
  /** What typing is matched against (none: the label): a command's name and its words. */
  readonly names?: readonly string[];
  /**
   * What it is, as LSP names a completion's kind (`function`, `property`,
   * `enummember`, `field`, `keyword`, `file`, `folder`, ...): the menu's
   * icon, as an Editor completion's.
   */
  readonly kind?: string;
  /**
   * A short second column at the row's right, small and dim (a command's
   * title, a value's type), as an Editor completion's detail: what tells
   * the rows apart, never what every row would say alike.
   */
  readonly detail?: string;
  /** The details panel's first line, as code: a usage, a signature. */
  readonly signature?: string;
  /** What it does or means, at length (Markdown): the details panel under the signature. */
  readonly description?: string;
  /**
   * It is offered but cannot be taken now: the menu draws it disabled,
   * moving passes over it and accepting it types nothing.
   */
  readonly disabled?: true;
}

export interface Completions extends LineOffer {
  /** Where the part of the line the items replace ends; it starts at `from`. */
  readonly to: number;
}

/** Nothing to offer at `caret`. */
export const noCompletions = (caret: number): Completions => ({
  from: caret,
  to: caret,
  items: [],
});

/** The values a dynamic set has now (files, buffers, …), given what is typed. */
export type CandidateLookup = (
  source: CandidateSource,
  typed: string,
) => readonly LineCompletion[];

/** A name is measured by itself, whatever else it is matched by. */
const OF_COMPLETIONS: ListReader<LineCompletion> = {
  names: (item) => item.names ?? [item.label],
  name: (item) => item.label,
};

/** The items `typed` matches, each once, best first (`bestFirst`). */
function ranked(
  items: readonly LineCompletion[],
  typed: string,
): readonly LineCompletion[] {
  const once = new Map<string, LineCompletion>();
  for (const item of items)
    if (!once.has(item.insert)) once.set(item.insert, item);
  return bestFirst(matching(typed, [...once.values()], OF_COMPLETIONS)).map(
    (one) => one.item,
  );
}

/**
 * The commands, as they are completed. A row is an Editor completion's: its name as
 * inserted, then what it does (its title) small and dim at the right; its
 * usage and help (where it belongs, its keys) in the details beside the
 * menu. Matched by its names (`searchNames`): its name, the shortest it may
 * be typed as, what it does, the same in English, and where it belongs.
 */
function commandItems(table: CommandTable): readonly LineCompletion[] {
  return table.all().map((c): LineCompletion => {
    const description = helpMarkdown(c);
    return {
      insert: c.name,
      label: c.name,
      names: searchNames([
        c.name,
        c.abbreviation ?? "",
        c.title ?? "",
        c.english ?? "",
        c.category ?? "",
      ]),
      kind: c.needs === "nothing" ? "function" : "method",
      ...(c.title === undefined ? {} : { detail: c.title }),
      signature: helpUsage(c),
      ...(description === "" ? {} : { description }),
      ...(c.disabled === true ? { disabled: true } : {}),
    };
  });
}

/** A row under the command line: a line it can be (`docs/keybindings.md` "The command line"). */
export interface LineRow {
  /** The line, whole. */
  readonly line: string;
  /** What the command it is does, when it is one alone. */
  readonly title?: string;
  /** The first of the keys that reach it. */
  readonly keys?: string;
  /** The command would do nothing here now. */
  readonly disabled?: true;
}

/** The most rows drawn for something typed: more typing finds the rest. */
const MAX_ROWS = 100;

/**
 * The rows under a `:` line as `typed` stands in it: with nothing typed the
 * lines typed before that run here (`history`, oldest first, those that
 * `lineRuns`), newest first, each once. Then
 * the ones it matches and, while a command's name is being typed, the
 * commands it matches, in one ranking; of two alike, a line run before
 * leads, the newer first.
 */
export function lineRows(
  history: readonly string[],
  table: CommandTable,
  typed: string,
): readonly LineRow[] {
  const commands = new Map(table.all().map((one) => [one.name, one]));
  const row = (line: string, named = line): LineRow => {
    const command = commands.get(named);
    const keys = command?.keys?.[0];
    return {
      line,
      ...(command?.title === undefined ? {} : { title: command.title }),
      ...(keys === undefined ? {} : { keys: displayKeys(keys) }),
      ...(command?.disabled === true ? { disabled: true } : {}),
    };
  };
  const newest = [...new Set([...history].reverse())].filter(
    (line) => line !== "",
  );
  if (nothingTyped(typed)) return newest.map((line) => row(line));
  const head = readHead(table, typed);
  const before = typed.slice(0, head.nameStart);
  const run = new Set(newest);
  const naming = head.command === undefined || typed.length <= head.nameTo;
  return bestFirst<{ readonly line: string; readonly named: string }>([
    ...matching(
      typed,
      newest.map((line) => ({ line, named: line })),
      { names: (one) => [one.line], standing: () => "recent" },
    ),
    ...(naming
      ? matching(
          typed.slice(head.nameStart),
          commandItems(table)
            .map((item) => ({
              line: `${before}${item.insert}`,
              named: item.insert,
              item,
            }))
            .filter((one) => !run.has(one.line)),
          {
            names: ({ item }) => OF_COMPLETIONS.names(item),
            name: (one) => one.named,
          },
        )
      : []),
  ])
    .slice(0, MAX_ROWS)
    .map(({ item }) => row(item.line, item.named));
}

/**
 * Where the highlight goes from row `at` (-1: none has it) by `by`. Only a
 * row that runs here takes it, as the menu passes over its disabled items:
 * up from the first is the field, down from the last the first. A page is of
 * the rows drawn, to the farthest in it that runs, else the next that does.
 */
export function lineRowTo(
  rows: readonly LineRow[],
  at: number,
  by: number,
): number {
  const go = rows.flatMap((row, index) => (row.disabled ? [] : [index]));
  if (Math.abs(by) === 1)
    return go[movedTo(go.indexOf(at), go.length, by, { field: true })] ?? -1;
  const to = movedTo(at, rows.length, by, { field: true });
  const ahead =
    by > 0
      ? go.filter((row) => row > at)
      : go.filter((row) => row < at).reverse();
  const within = ahead.filter((row) => (by > 0 ? row <= to : row >= to));
  return within.at(-1) ?? ahead[0] ?? at;
}

function valueItems(
  schema: Schema,
  typed: string,
  candidates: CandidateLookup,
): readonly LineCompletion[] {
  if (schema.type === "string" && schema.candidates !== undefined)
    return candidates(schema.candidates, typed);
  return schemaWords(schema).map((v) => ({
    insert: v,
    label: v,
    kind: "enummember",
    ...(schema.description === undefined
      ? {}
      : { description: schema.description }),
  }));
}

/** An object literal being typed: the keys its schema declares that are not there yet. */
function keyItems(
  schema: Schema,
  partial: string,
): { readonly offset: number; readonly items: readonly LineCompletion[] } {
  if (schema.type !== "object") return { offset: partial.length, items: [] };
  const present = new Set(
    [...partial.matchAll(/"([^"\\]*)"\s*:/gu)].map((m) => m[1]),
  );
  const last = Math.max(partial.lastIndexOf("{"), partial.lastIndexOf(","));
  const offset = afterBlanks(partial, last + 1);
  return {
    offset,
    items: Object.entries(schema.keys)
      .filter(([key]) => !present.has(key))
      .map(([key, p]) => ({
        insert: `"${key}": `,
        label: key,
        kind: "field",
        detail: `${describeSchema(p.schema)}${p.optional === true ? "（省略可）" : ""}`,
      })),
  };
}

/**
 * What completes the part at `caret`: a command's name (fuzzy, by name
 * and title), or the union of what every signature still consistent with
 * what is before the part expects there: a flag, a flag's value, the
 * next positional's literal, enumeration, boolean or set, or a key of the
 * object literal being typed.
 */
export function complete(
  table: CommandTable,
  line: string,
  caret: number,
  candidates: CandidateLookup,
): Completions {
  const before = line.slice(0, caret);
  const head = readHead(table, before);
  const typingName = head.command === undefined || caret <= head.nameTo;
  if (typingName)
    return {
      from: head.nameStart,
      to: caret,
      items: ranked(commandItems(table), before.slice(head.nameStart)),
    };
  const command = head.command;
  if (command === undefined || command.ownLine === true)
    return noCompletions(caret);
  const offers = signaturesOf(command).flatMap((signature) => {
    const parts = new LineParts(before, head.nameEnd);
    const { given, place } = walk(signature, parts, true);
    return given.problems.length === 0
      ? [offered(signature, place, before, candidates)]
      : [];
  });
  // Signatures that read the line otherwise may see another part being
  // typed (a word of what is an object to another): the widest is replaced.
  const from = Math.min(...offers.map((one) => one.from), caret);
  return {
    from,
    to: caret,
    items: ranked(
      offers.flatMap((one) => (one.from === from ? one.items : [])),
      before.slice(from).replace(/^(?:-+|")/u, ""),
    ),
  };
}

/** What the text from `from` on may be completed to. */
interface LineOffer {
  readonly from: number;
  readonly items: readonly LineCompletion[];
}

/** What one signature expects where it stands, and what of the line that replaces. */
function offered(
  signature: Signature,
  place: Place,
  before: string,
  candidates: CandidateLookup,
): LineOffer {
  const typed = before.slice(place.start);
  if (typed.startsWith("-") && place.flagValue === undefined) {
    const equals = typed.indexOf("=");
    if (equals < 0)
      return {
        from: place.start,
        items: (signature.flags ?? [])
          .filter((f) => f.many === true || !place.usedFlags.has(f.name))
          .map((f) => ({
            insert: `--${f.name}`,
            label: `--${f.name}`,
            kind: "keyword",
            ...(f.title === undefined ? {} : { description: f.title }),
          })),
      };
    const flag = signature.flags?.find(
      (f) => `--${f.name}` === typed.slice(0, equals),
    );
    return valueOffered(
      flag?.schema,
      before,
      place.start + equals + 1,
      candidates,
    );
  }
  return valueOffered(
    place.flagValue?.schema ?? place.next?.schema,
    before,
    place.start,
    candidates,
  );
}

/** What completes a value of `schema` typed from `start`: its words, or an object's keys. */
function valueOffered(
  schema: Schema | undefined,
  before: string,
  start: number,
  candidates: CandidateLookup,
): LineOffer {
  const typed = before.slice(start);
  if (schema === undefined) return { from: start, items: [] };
  if (schema.type === "object" && typed.startsWith("{")) {
    const { offset, items } = keyItems(schema, typed);
    return { from: start + offset, items };
  }
  return { from: start, items: valueItems(schema, typed, candidates) };
}
