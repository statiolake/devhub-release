/**
 * The command line's interpreter (`docs/keybindings.md` "The command line"):
 * one grammar for every command DevHub runs by name, typed on the command line
 * or named by a key binding. Its range and its name are read as the Editor
 * reads them (`lineHead.ts`).
 *
 * What is wrong with a line is data (`Problem`); its words are the asker's.
 * This file's are the command line's (`said`), which says the first of them;
 * `devhub --tell`'s verbs, one signature each, are read by the same walk
 * (`takeArgs`) and refused in `--tell`'s own words (`main/cli/tell/line.ts`).
 */

import { ok, refused, type Result } from "./result.js";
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
  shortestName,
} from "./lineHead.js";
import { noSuchCommand } from "./noSuchCommand.js";
import {
  bestFirst,
  matching,
  movedTo,
  type ListReader,
  nothingTyped,
} from "./picker.js";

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

export interface PaneLine {
  /** The words after `pane`. */
  readonly words: readonly string[];
  /** `!` after the name adds `--force` (a close). */
  readonly force?: true;
}

export interface CommandTable {
  all(): readonly CommandDeclaration[];
}

export interface Invocation {
  readonly command: CommandDeclaration;
  /** The signature that accepted it (none for an `ownLine` command). */
  readonly signature?: Signature;
  /** The range as typed (`%`, `5,10`), when one was. */
  readonly range?: string;
  readonly flags: Readonly<Record<string, unknown>>;
  /** Each positional's value by name (a `many` one's: a list). */
  readonly arguments: Readonly<Record<string, unknown>>;
  /** Its `stdin` parameter was given as `-`. */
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

interface Head
  extends Pick<
    LineHead<CommandDeclaration>,
    "nameStart" | "nameEnd" | "typed"
  > {
  readonly command: CommandDeclaration | undefined;
  readonly range: string | undefined;
  /** Up to here a name is still being typed: `:key` may become one, though `:k` reads it. */
  readonly nameTo: number;
  readonly refused?: string;
}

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

/** An option, taken: its value, when it has one, is the next `value`. */
interface Option extends TextSpan {
  readonly long: boolean;
  readonly name: string;
  /** `--name=`: its value is written on it. */
  readonly assigned: boolean;
}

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
  readonly end: number;
  /** Whether a `--` was taken: what is next is a value, whatever it looks like. */
  readonly optionsOver: boolean;
  over(): boolean;
  /** The next part, taken when it is an option; a `--` before it is taken too. */
  option(): Option | undefined;
  value(schema: Schema): Value;
}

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

function lineAsksForHelp(line: string, from: number): boolean {
  const words: string[] = [];
  for (let i = afterBlanks(line, from); i < line.length; ) {
    const { end, quoted } = wordAt(line, i);
    if (!quoted) words.push(line.slice(i, end));
    i = afterBlanks(line, end);
  }
  return asksForHelp(words);
}

const unclosed = (quote: string | undefined) =>
  refused({ reason: `${quote ?? ""} が閉じていません` });

function valueAt(line: string, i: number, schema: Schema): Value {
  if (isStructured(schema) && (line[i] === "{" || line[i] === "[")) {
    const end = jsonEnd(line, i);
    if (end.kind === "refused")
      return {
        read: end,
        text: line.slice(i),
        start: i,
        end: line.length,
      };
    const text = line.slice(i, end.value);
    return { read: coerceWord(schema, text), text, start: i, end: end.value };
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
function jsonEnd(
  line: string,
  i: number,
): Result<number, { readonly reason: string }> {
  let depth = 0;
  for (let j = i; j < line.length; j++) {
    const c = line[j];
    if (c === '"') {
      j++;
      while (j < line.length && line[j] !== '"') j += line[j] === "\\" ? 2 : 1;
      if (j >= line.length)
        return refused({ reason: "JSON の文字列が閉じていません" });
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return ok(j + 1);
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

export type Problem = {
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
  | { readonly kind: "takes-no-value"; readonly flag: FlagParameter }
  | { readonly kind: "wants-value"; readonly flag: FlagParameter }
  | { readonly kind: "given-twice"; readonly flag: FlagParameter }
  | {
      readonly kind: "wrong-value";
      /** The parameter's name, or `--name`. */
      readonly name: string;
      readonly schema: Schema;
      readonly value: Value;
      readonly reason: string;
    }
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
  readonly stdin: boolean;
  readonly problems: readonly Problem[];
}

/** Where a signature stands at the part being typed, for completion. */
interface Place {
  readonly start: number;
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
  const judge = (name: string, schema: Schema, value: Value) => {
    if (value.read.kind === "refused")
      wrong({
        kind: "wrong-value",
        name,
        schema,
        value,
        reason: value.read.refusal.reason,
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

export function givenTwice(flag: FlagParameter): string {
  return moreThanOnce(
    `--${flag.name}`,
    flag.schema === undefined ? "" : "どの値を使うのか決められないので、",
  );
}

export function moreThanOnce(given: string, why = ""): string {
  return `${given} が 2 回以上あります。${why}1 回にしてください`;
}

function wantedOf({ schema }: Parameter): string {
  return schema.type === "string" && schema.candidates === undefined
    ? (schema.description ?? describeSchema(schema))
    : describeSchema(schema);
}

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

const startOf = (command: CommandDeclaration): string =>
  command.range === true ? ":[range]" : ":";

export function signatureText(
  command: CommandDeclaration,
  signature: Signature,
): string {
  const parts = [`${startOf(command)}${command.name}`];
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
): Result<Accepted, Refusal> {
  const results = signaturesOf(command).map((signature) => ({
    signature,
    given: walk(signature, parts(), false).given,
  }));
  const accepted = results.filter((r) => r.given.problems.length === 0);
  if (accepted.length === 1) return ok(accepted[0]);
  if (accepted.length > 1)
    return refused({
      message: `どの形か決まりません: この行は ${command.name} の ${String(accepted.length)} 通りの形に当てはまります: ${accepted
        .map((r) => signatureText(command, r.signature))
        .join("; ")}`,
      at: 0,
    });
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
    return refused({
      message: `${names}: ${joined(
        ...(text === "" ? [] : [text, "は"]),
        listed(wanted.map((w) => describeSchema(w.schema))),
        "のいずれでもありません",
      )}`,
      at: first.problem.at,
    });
  }
  const absent = candidates.flatMap(({ problem }) =>
    problem.kind === "missing" ? [problem.parameter] : [],
  );
  if (candidates.length > 1 && absent.length === candidates.length) {
    const names = [...new Set(absent.map((p) => p.name))].join(" / ");
    return refused({
      message: joined(
        command.name,
        "の",
        names,
        `（${listed(absent.map(wantedOf))}）を指定してください`,
      ),
      at: first.problem.at,
    });
  }
  return refused({
    message: said(command, first.signature, first.problem),
    at: first.problem.at,
  });
}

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

export interface CommandOutput {
  /** The command (`:ls`); a message no command named is `メッセージ`'s. */
  readonly command: string;
  readonly text: string;
}

/**
 * What a line DevHub ran says back, nothing when it ran. Where it shows is
 * where the line was opened (`docs/keybindings.md` "Where it is typed").
 */
export type LineAnswer =
  | { readonly kind: "refused"; readonly reason: string }
  | ({ readonly kind: "help" } & CommandOutput);

/**
 * Who runs a typed line: what its head names decides, the same wherever the
 * line was typed. A line that names no command of DevHub's or of the file
 * tree's is the Editor's, which reads it itself (an ex command, a range alone,
 * `:!`). `line`: the `pane` line DevHub runs in its place, for a command that
 * is every pane's (`CommandDeclaration.pane`).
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

const NO_EDITOR_HERE = "ここにエディタはありません";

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
        reason: `${command.name} の範囲と引数はエディタのものです: ${NO_EDITOR_HERE}`,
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

export function needsAnEditor(name: string): string {
  return `${name} はエディタのコマンドです: ${NO_EDITOR_HERE}`;
}

function readParts(
  command: CommandDeclaration,
  parts: () => Parts,
  rest: Pick<Invocation, "range" | "text">,
): ReadResult {
  const resolved = resolve(command, parts);
  if (resolved.kind === "refused")
    return { kind: "refused", ...resolved.refusal };
  const accepted = resolved.value;
  return run({
    command,
    signature: accepted.signature,
    range: rest.range,
    ...byName(accepted),
    ...(accepted.given.stdin ? { stdin: true } : {}),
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
 * Arguments given apart (a key binding's `args`, the words of `devhub --tell`,
 * an extension's), read against their command as a line is, but for the
 * quoting. A refusal's `at` is the argument it is about. An `ownLine` command
 * gets them joined by blanks.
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

/**
 * A command's English name where it says more than its title does: a title
 * already in English says it once.
 */
export function englishBeside({
  title,
  english,
}: {
  readonly title?: string;
  readonly english?: string;
}): string | undefined {
  return english === title ? undefined : english;
}

const doingLines = (command: CommandDeclaration): readonly string[] =>
  [command.title, englishBeside(command)].filter((one) => one !== undefined);

function aboutLines(command: CommandDeclaration): readonly string[] {
  return [...doingLines(command), ...keysLine(command, (keys) => keys)];
}

/** `tabN[ext]`: the name with what may be left out in brackets, as Vim's help writes it. */
function abbreviated(command: CommandDeclaration): string {
  const short = shortestName(command);
  return short === command.name
    ? command.name
    : `${short}[${command.name.slice(short.length)}]`;
}

function usageLines(command: CommandDeclaration): readonly string[] {
  if (command.ownLine === true)
    return [`${startOf(command)}${abbreviated(command)} …`];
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

export function helpText(command: CommandDeclaration): string {
  return [...aboutLines(command), ...usageLines(command)].join("\n");
}

/**
 * A command's usage, as the code line of the menu's details (an LSP item's
 * `detail` is its signature).
 */
export function helpUsage(command: CommandDeclaration): string {
  return usageLines(command).join("\n");
}

/**
 * What stands under `helpUsage` in the menu's details, as an LSP item's
 * documentation (Markdown).
 */
export function helpMarkdown(command: CommandDeclaration): string {
  const facts = [
    ...(command.category === undefined ? [] : [command.category]),
    ...keysLine(command, (keys) => `\`${keys}\``),
  ];
  return [
    ...doingLines(command),
    ...(facts.length === 0 ? [] : [facts.join(" · ")]),
    ...(command.reason === undefined
      ? []
      : [`ここでは使えません: ${command.reason}`]),
  ].join("\n\n");
}

// ---- completion -------------------------------------------------------------------

export interface LineCompletion {
  readonly insert: string;
  readonly label: string;
  /** What typing is matched against (none: the label): a command's name and its words. */
  readonly names?: readonly string[];
  /**
   * What it is, as LSP names a completion's kind (`function`, `enummember`,
   * `folder`, …): the menu's icon.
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
  readonly disabled?: true;
}

export interface Completions extends LineOffer {
  /** Where the part of the line the items replace ends; it starts at `from`. */
  readonly to: number;
}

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
  readonly line: string;
  readonly title?: string;
  readonly keys?: string;
  readonly disabled?: true;
}

/** The most rows drawn for something typed: more typing finds the rest. */
const MAX_ROWS = 100;

/**
 * The rows under a `:` line as `typed` stands in it (`docs/keybindings.md`
 * "Where it is typed"). `history`: oldest first, those that run here
 * (`lineRuns`). Of two that match alike, a line run before leads, the newer
 * first.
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
 * What completes the part at `caret`: a command's name, or the union of what
 * every signature still consistent with what is before the part expects there.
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

interface LineOffer {
  readonly from: number;
  readonly items: readonly LineCompletion[];
}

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

/** The words a command is given: the line after its name, split at blanks. */
export function lineWords(text: string): readonly string[] {
  const trimmed = text.trim();
  return trimmed === "" ? [] : trimmed.split(/\s+/u);
}
