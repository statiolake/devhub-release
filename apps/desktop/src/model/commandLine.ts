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
 *    `range` may be preceded by a range, read by Vim's addresses
 *    (`rangeLength`). The name is a declared name, or a prefix of one at
 *    least its `abbreviation` (Vim's rule). Only an `ownLine` command's name
 *    may run into its text (`:s/a/b/`, `:w!`), and it gets the rest of the
 *    line as typed.
 * 2. **Lexing** (`lex`) knows no types and no commands. A token is, by its
 *    shape: a word (an untyped scalar: `true`, `4`, `crlf`); a quoted
 *    string (`'…'` literal, `"…"` with `\"` and `\\`; always a string); a
 *    JSON value (a token starting with `{` or `[`, to its balanced end,
 *    JSON's strings inside); or a flag (`main/cli/words.ts`'s shape:
 *    `-s`, `--name`, `--name=value`; `--` ends the flags; `--help` or `-h`
 *    asks for help).
 * 3. **Resolution**: the tokens are matched against each signature. A word
 *    is coerced to the schema it meets (`4` to a number, `crlf` to the enum
 *    it spells, any word to a string), a quoted string is only a string, a
 *    JSON value only a list or an object. A flag that takes a value takes
 *    `--name=value` or the next token. Exactly one signature must accept:
 *    none, and the error is the nearest signature's (what was expected
 *    where); more than one, and the line is ambiguous, naming them. No
 *    signature has precedence and no position decides alone.
 *
 * A binding's `args` are resolved the same way, each one token
 * (`readArgs`). Pure.
 */

import { END_OF_OPTIONS, optionShaped } from "../main/cli/words.js";
import { fuzzyMatch } from "./fuzzy.js";
import {
  coerceJson,
  coerceString,
  coerceWord,
  describeSchema,
  schemaWords,
  sentence,
  type CandidateSource,
  type Checked,
  type Schema,
} from "./schema.js";

export type { CandidateSource } from "./schema.js";

export interface Parameter {
  readonly name: string;
  readonly schema: Schema;
  readonly title?: string;
  /** It may be left out (only the last ones may). */
  readonly optional?: boolean;
  /** It takes every positional left, as a list (the last one only). */
  readonly many?: boolean;
}

export interface FlagParameter {
  /** `persist`: typed `--persist`. */
  readonly name: string;
  /** One letter: `-p`. */
  readonly short?: string;
  /** What it takes; none: a switch. */
  readonly schema?: Schema;
  readonly title?: string;
}

/** One overload: plain data. */
export interface Signature {
  readonly positionals?: readonly Parameter[];
  readonly flags?: readonly FlagParameter[];
  /** What this overload does, when it differs from the command's title. */
  readonly title?: string;
}

export interface CommandDeclaration {
  readonly name: string;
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
  /** The shortest prefix of `name` that names it (Vim's `:s`). */
  readonly abbreviation?: string;
  /** What must be there to run it: an Editor, a Workspace, or nothing. */
  readonly needs: "nothing" | "workspace" | "editor";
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
  readonly why?: string;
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
  /** The line after the name, as typed (what an `ownLine` command reads). */
  readonly text: string;
}

export type ReadResult =
  | { readonly kind: "run"; readonly invocation: Invocation }
  | { readonly kind: "help"; readonly command: CommandDeclaration }
  | {
      readonly kind: "refused";
      readonly message: string;
      /** Where in the line the problem is. */
      readonly at: number;
    };

// ---- the head: a range and a name ------------------------------------------------------

/**
 * How long the range at the start of `s` is (`:help cmdline-ranges`):
 * addresses (`5`, `.`, `$`, `%`, `'a`, `/pat/`, `?pat?`, `\/`), each with
 * `+N`/`-N` after it, joined by `,` or `;`. Read as Vim reads it, so a
 * mark's letter is not taken for a command's name.
 */
export function rangeLength(s: string): number {
  let i = 0;
  const offsets = () => {
    while (i < s.length && (s[i] === "+" || s[i] === "-")) {
      i++;
      while (i < s.length && /[0-9]/u.test(s[i])) i++;
    }
  };
  for (;;) {
    const c = s[i];
    if (c === undefined) break;
    if (/[0-9]/u.test(c)) while (i < s.length && /[0-9]/u.test(s[i])) i++;
    else if (c === "." || c === "$" || c === "%") i++;
    else if (c === "'" && i + 1 < s.length) i += 2;
    else if (c === "/" || c === "?") {
      i++;
      while (i < s.length && s[i] !== c) i += s[i] === "\\" ? 2 : 1;
      if (i < s.length) i++;
    } else if (c === "\\" && /[/?&]/u.test(s[i + 1] ?? "")) i += 2;
    else if (c !== "+" && c !== "-") break;
    offsets();
    if (s[i] === "," || s[i] === ";") {
      i++;
      continue;
    }
    break;
  }
  return i;
}
const NAME_WORD = /^[^\s]+/u;
const LETTERS = /^[A-Za-z]+/u;

/** The command `typed` names: its own name, else an abbreviation of exactly one. */
export function findCommand(
  table: CommandTable,
  typed: string,
): CommandDeclaration | undefined {
  const all = table.all();
  const exact = all.find((c) => c.name === typed);
  if (exact !== undefined) return exact;
  const abbreviated = all.filter(
    (c) =>
      c.abbreviation !== undefined &&
      c.name.startsWith(typed) &&
      typed.length >= c.abbreviation.length &&
      typed.startsWith(c.abbreviation),
  );
  return abbreviated.length === 1 ? abbreviated[0] : undefined;
}

interface Head {
  readonly command: CommandDeclaration | undefined;
  readonly range: string | undefined;
  readonly nameStart: number;
  readonly nameEnd: number;
  readonly typed: string;
}

/** The range and the name at the start of `line`. */
export function readHead(table: CommandTable, line: string): Head {
  let i = 0;
  while (i < line.length && /[\s:]/u.test(line[i])) i++;
  const afterBlanks = line.slice(i);
  // A name that is a word of its own: `show_page:o/r`, `ext:o/r:x`.
  const word = NAME_WORD.exec(afterBlanks)?.[0] ?? "";
  const whole = findCommand(table, word);
  if (whole !== undefined)
    return {
      command: whole,
      range: undefined,
      nameStart: i,
      nameEnd: i + word.length,
      typed: word,
    };
  // A range, then a name that is its letters (`5,10d`, `%s/a/b/`, `w!`),
  // or a word of its own (`'<,'>action:visualOtherEnd`).
  const range = afterBlanks.slice(0, rangeLength(afterBlanks));
  const at = i + range.length;
  const after = NAME_WORD.exec(line.slice(at))?.[0] ?? "";
  const named =
    range === "" || !after.includes(":")
      ? undefined
      : findCommand(table, after);
  if (named !== undefined)
    return {
      command: named,
      range,
      nameStart: at,
      nameEnd: at + after.length,
      typed: after,
    };
  const letters = LETTERS.exec(line.slice(at))?.[0] ?? "";
  const command = letters === "" ? undefined : findCommand(table, letters);
  return {
    command,
    range: range === "" ? undefined : range,
    nameStart: at,
    nameEnd:
      at +
      (command === undefined ? word.length - range.length : letters.length),
    typed: command === undefined ? word.slice(range.length) : letters,
  };
}

// ---- lexing: shapes only ----------------------------------------------------------------

/** A value token: a word, a quoted string, or a JSON value. */
export type ValueToken =
  | {
      readonly kind: "word" | "quoted";
      readonly text: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: "json";
      readonly value: unknown;
      readonly text: string;
      readonly start: number;
      readonly end: number;
    };

export type Token =
  | ValueToken
  | {
      readonly kind: "flag";
      readonly long: boolean;
      readonly name: string;
      /** `--name=value`'s value. */
      readonly value?: ValueToken;
      readonly start: number;
      readonly end: number;
    };

interface Lexed {
  readonly tokens: readonly Token[];
  readonly help: boolean;
}

type Refusal = { readonly error: string; readonly at: number };

const isRefusal = (x: object): x is Refusal => "error" in x;

/** Where the JSON value at `i` ends (it starts with `{` or `[`): where it balances. */
function jsonEnd(line: string, i: number): number | Refusal {
  let depth = 0;
  for (let j = i; j < line.length; j++) {
    const c = line[j];
    if (c === '"') {
      j++;
      while (j < line.length && line[j] !== '"') j += line[j] === "\\" ? 2 : 1;
      if (j >= line.length)
        return { error: "JSON の文字列が閉じていません", at: i };
    } else if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth--;
      if (depth === 0) return j + 1;
    }
  }
  return { error: `${line[i]} が閉じていません`, at: i };
}

/** One value token at `i`: JSON, or a word whose quoted parts make it a string. */
function valueToken(line: string, i: number): ValueToken | Refusal {
  if (line[i] === "{" || line[i] === "[") {
    const end = jsonEnd(line, i);
    if (typeof end !== "number") return end;
    const text = line.slice(i, end);
    try {
      return { kind: "json", value: JSON.parse(text), text, start: i, end };
    } catch (error) {
      return {
        error: `JSON として読めません: ${(error as Error).message}`,
        at: i,
      };
    }
  }
  const start = i;
  let text = "";
  let quoted = false;
  while (i < line.length && !/\s/u.test(line[i])) {
    const c = line[i];
    if (c === "'") {
      const close = line.indexOf("'", i + 1);
      if (close < 0) return { error: "' が閉じていません", at: i };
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
      if (j >= line.length) return { error: '" が閉じていません', at: i };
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
  return { kind: quoted ? "quoted" : "word", text, start, end: i };
}

/** The flag-shaped word at `i` (up to a `=`), if the word there is one (unquoted). */
function flagWordAt(line: string, i: number): string | undefined {
  if (line[i] !== "-") return undefined;
  let j = i;
  while (j < line.length && !/\s/u.test(line[j]) && line[j] !== "=") j++;
  const head = line.slice(i, j);
  if (/['"\\]/u.test(head)) return undefined;
  const word = line[j] === "=" ? `${head}=` : head;
  return optionShaped(word) || head === END_OF_OPTIONS ? head : undefined;
}

/** The tokens of `line` from `from`, by shape alone. */
export function lex(line: string, from = 0): Lexed | Refusal {
  const tokens: Token[] = [];
  let flagsOver = false;
  let help = false;
  let i = from;
  for (;;) {
    while (i < line.length && /\s/u.test(line[i])) i++;
    if (i >= line.length) break;
    const flag = flagsOver ? undefined : flagWordAt(line, i);
    if (flag === END_OF_OPTIONS) {
      flagsOver = true;
      i += flag.length;
      continue;
    }
    if (flag !== undefined) {
      if (flag === "--help" || flag === "-h") help = true;
      const long = flag.startsWith("--");
      const name = flag.slice(long ? 2 : 1);
      let end = i + flag.length;
      let value: ValueToken | undefined;
      if (line[end] === "=") {
        const read = valueToken(line, end + 1);
        if (isRefusal(read)) return read;
        value = read;
        end = read.end;
      }
      tokens.push({
        kind: "flag",
        long,
        name,
        ...(value === undefined ? {} : { value }),
        start: i,
        end,
      });
      i = end;
      continue;
    }
    const read = valueToken(line, i);
    if (isRefusal(read)) return read;
    tokens.push(read);
    i = read.end;
  }
  return { tokens, help };
}

// ---- resolution: the signatures ----------------------------------------------------------

function coerce(schema: Schema, token: ValueToken): Checked {
  switch (token.kind) {
    case "word":
      return coerceWord(schema, token.text);
    case "quoted":
      return coerceString(schema, token.text);
    case "json":
      return coerceJson(schema, token.value);
  }
}

const NO_ARGUMENTS: readonly Signature[] = [{}];

function signaturesOf(command: CommandDeclaration): readonly Signature[] {
  return command.signatures ?? NO_ARGUMENTS;
}

/** What one signature made of the tokens. */
type Match =
  | {
      readonly ok: true;
      readonly flags: Record<string, unknown>;
      readonly args: Record<string, unknown>;
    }
  | {
      readonly ok: false;
      /** How many tokens it accepted before it failed. */
      readonly progress: number;
      readonly error: string;
      readonly at: number;
      /** The parameter it failed at and what it wanted, to merge with others'. */
      readonly wanted?: { readonly name: string; readonly what: string };
    };

/** Where a signature stands after the tokens, for completion. */
interface Place {
  /** A flag whose value comes next. */
  readonly flagValue?: FlagParameter;
  /** The positional that comes next. */
  readonly next?: Parameter;
  readonly usedFlags: ReadonlySet<string>;
}

function walk(
  command: CommandDeclaration,
  signature: Signature,
  tokens: readonly Token[],
  end: number,
  partial: boolean,
): { readonly match: Match; readonly place: Place } {
  const flags: Record<string, unknown> = {};
  const args: Record<string, unknown> = {};
  const declared = signature.flags ?? [];
  const positional = signature.positionals ?? [];
  let index = 0;
  let progress = 0;
  const used = new Set<string>();
  const nextParameter = (): Parameter | undefined => {
    const last = positional.at(-1);
    if (index < positional.length) return positional[index];
    return last?.many === true ? last : undefined;
  };
  const place = (flagValue?: FlagParameter): Place => {
    const next = flagValue === undefined ? nextParameter() : undefined;
    return {
      ...(flagValue === undefined ? {} : { flagValue }),
      ...(next === undefined ? {} : { next }),
      usedFlags: used,
    };
  };
  const fail = (
    error: string,
    at: number,
    wanted?: { name: string; what: string },
  ) => ({
    match: {
      ok: false as const,
      progress,
      error,
      at,
      ...(wanted === undefined ? {} : { wanted }),
    },
    place: place(),
  });
  for (let t = 0; t < tokens.length; t++) {
    const token = tokens[t];
    if (token.kind === "flag") {
      const flag = declared.find((f) =>
        token.long ? f.name === token.name : f.short === token.name,
      );
      const spelled = `${token.long ? "--" : "-"}${token.name}`;
      if (flag === undefined)
        return fail(
          `${command.name} に ${spelled} というフラグはありません${
            declared.length === 0
              ? ""
              : ` (あるのは ${declared.map((f) => `--${f.name}`).join(", ")})`
          }`,
          token.start,
        );
      used.add(flag.name);
      if (flag.schema === undefined) {
        if (token.value !== undefined)
          return fail(`--${flag.name} は値を取りません`, token.start);
        flags[flag.name] = true;
        progress++;
        continue;
      }
      let value = token.value;
      if (value === undefined) {
        const following = tokens[t + 1] as Token | undefined;
        if (following === undefined || following.kind === "flag") {
          if (partial && following === undefined)
            return { match: { ok: true, flags, args }, place: place(flag) };
          return fail(
            sentence(
              `--${flag.name}`,
              "に",
              describeSchema(flag.schema),
              "を指定してください",
            ),
            token.end,
          );
        }
        value = following;
        t++;
      }
      const read = coerce(flag.schema, value);
      if ("error" in read)
        return fail(`--${flag.name}: ${read.error}`, value.start, {
          name: `--${flag.name}`,
          what: describeSchema(flag.schema),
        });
      flags[flag.name] = read.value;
      progress++;
      continue;
    }
    const parameter = nextParameter();
    if (parameter === undefined)
      return fail(
        `${command.name} がここで取る引数は ${String(positional.length)} 個までです: ${token.text} は多すぎます`,
        token.start,
      );
    const read = coerce(parameter.schema, token);
    if ("error" in read)
      return fail(`${parameter.name}: ${read.error}`, token.start, {
        name: parameter.name,
        what: describeSchema(parameter.schema),
      });
    if (parameter.many === true)
      args[parameter.name] = [
        ...((args[parameter.name] as unknown[] | undefined) ?? []),
        read.value,
      ];
    else {
      args[parameter.name] = read.value;
      index++;
    }
    progress++;
  }
  if (!partial)
    for (const parameter of positional.slice(index))
      if (parameter.optional !== true && !(parameter.name in args))
        return fail(
          sentence(
            command.name,
            "の",
            parameter.name,
            `（${describeSchema(parameter.schema)}）を指定してください`,
          ),
          end,
        );
  return { match: { ok: true, flags, args }, place: place() };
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
      f.schema === undefined
        ? `[--${f.name}]`
        : `[--${f.name}=<${describeSchema(f.schema)}>]`,
    );
  return parts.join(" ");
}

const LISTED = 4;

function listed(items: readonly string[]): string {
  const unique = [...new Set(items)];
  return unique.length <= LISTED
    ? unique.join("、")
    : `${unique.slice(0, LISTED).join("、")} ほか ${String(unique.length - LISTED)} 個`;
}

type Accepted = {
  readonly signature: Signature;
  readonly match: Extract<Match, { ok: true }>;
};

/** The tokens resolved against the command's signatures: exactly one must accept. */
function resolve(
  command: CommandDeclaration,
  tokens: readonly Token[],
  end: number,
): Accepted | Refusal {
  const results = signaturesOf(command).map((signature) => ({
    signature,
    match: walk(command, signature, tokens, end, false).match,
  }));
  const accepted = results.filter((r): r is Accepted => r.match.ok);
  if (accepted.length === 1) return accepted[0];
  if (accepted.length > 1)
    return {
      error: `どの形か決まりません: この行は ${command.name} の ${String(accepted.length)} 通りの形に当てはまります: ${accepted
        .map((r) => signatureText(command, r.signature))
        .join("; ")}`,
      at: 0,
    };
  const failed = results.map((r) => r.match as Extract<Match, { ok: false }>);
  const best = Math.max(...failed.map((m) => m.progress));
  const nearest = failed.filter((m) => m.progress === best);
  // Those that reached a parameter say more than those that had none for
  // the token (`:set` alone against `:set key value`).
  const reached = nearest.filter((m) => m.wanted !== undefined);
  const candidates = reached.length > 0 ? reached : nearest;
  const first = candidates[0];
  const wanted = candidates.flatMap((m) =>
    m.wanted !== undefined && m.at === first.at ? [m.wanted] : [],
  );
  if (candidates.length > 1 && wanted.length === candidates.length) {
    const token = tokens.find(
      (t) =>
        t.start === first.at ||
        (t.kind === "flag" && t.value?.start === first.at),
    );
    const text =
      token === undefined
        ? ""
        : token.kind === "flag"
          ? (token.value?.text ?? "")
          : token.text;
    const names = [...new Set(wanted.map((w) => w.name))].join(" / ");
    return {
      error: `${names}: ${sentence(
        ...(text === "" ? [] : [text, "は"]),
        listed(wanted.map((w) => w.what)),
        "のいずれでもありません",
      )}`,
      at: first.at,
    };
  }
  return { error: first.error, at: first.at };
}

/** A typed line, read. */
export function readLine(table: CommandTable, line: string): ReadResult {
  const head = readHead(table, line);
  if (head.command === undefined)
    return {
      kind: "refused",
      message:
        head.typed === ""
          ? "コマンドがありません"
          : `${head.typed} というコマンドはありません`,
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
      message: `${head.typed}${text.split(/\s/u)[0]} というコマンドはありません`,
      at: head.nameStart,
    };
  return readTokens(command, lex(line, head.nameEnd), line.length, {
    range: head.range,
    text,
  });
}

/**
 * What a line DevHub ran says back, nothing when it ran: refused, with why
 * (the line opens again with it), or a command's usage (`--help`), the
 * output of `:{name} --help`. Where it shows is where the line was opened
 * (`docs/keybindings.md` "Where it is typed").
 */
export type LineAnswer =
  | { readonly kind: "refused"; readonly why: string }
  | { readonly kind: "help"; readonly command: string; readonly text: string };

/**
 * Who runs a typed line: what its head names decides, the same wherever the
 * line was typed. A command that needs no Editor is DevHub's, and main runs
 * it through the path its key takes. Any other line is the Editor's: the
 * Editor it was typed in reads it (an ex command, a range alone, `:!`),
 * and where there is no Editor it is refused, saying why — but a command
 * that is every pane's (`CommandDeclaration.pane`), which DevHub runs
 * there as its `pane` line (`line`), on the focused pane.
 */
export type LineRunner =
  | { readonly kind: "devhub"; readonly line?: string }
  | { readonly kind: "editor" }
  | { readonly kind: "refused"; readonly message: string };

export function whoRuns(
  table: CommandTable,
  line: string,
  editor: boolean,
): LineRunner {
  const head = readHead(table, line);
  const command = head.command;
  if (command !== undefined && command.needs !== "editor")
    return { kind: "devhub" };
  if (editor) return { kind: "editor" };
  if (command?.pane !== undefined) {
    // Its count, its file and its other arguments are the Editor's.
    const rest = line.slice(head.nameEnd).trim();
    const forced = command.pane.force === true && rest === "!";
    if (head.range !== undefined || (rest !== "" && !forced))
      return {
        kind: "refused",
        message: `${command.name} の範囲と引数はエディタのものです: ここにエディタはありません`,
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
    return { kind: "refused", message: needsAnEditor(command.name) };
  const read = readLine(table, line);
  return {
    kind: "refused",
    message: read.kind === "refused" ? read.message : "コマンドがありません",
  };
}

/** Why an Editor's command is refused where there is no Editor. */
export function needsAnEditor(name: string): string {
  return `${name} はエディタのコマンドです: ここにエディタはありません`;
}

function readTokens(
  command: CommandDeclaration,
  lexed: Lexed | Refusal,
  end: number,
  rest: { readonly range?: string; readonly text: string },
): ReadResult {
  if (isRefusal(lexed))
    return { kind: "refused", message: lexed.error, at: lexed.at };
  if (lexed.help) return { kind: "help", command };
  const resolved = resolve(command, lexed.tokens, end);
  if (isRefusal(resolved))
    return { kind: "refused", message: resolved.error, at: resolved.at };
  return run({
    command,
    signature: resolved.signature,
    range: rest.range,
    flags: resolved.match.flags,
    arguments: resolved.match.args,
    text: rest.text,
  });
}

function run(invocation: {
  command: CommandDeclaration;
  signature?: Signature;
  range: string | undefined;
  flags: Record<string, unknown>;
  arguments: Record<string, unknown>;
  text: string;
}): ReadResult {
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
 * A key binding's arguments (`[[keybindings]] args`) read against its
 * command: each is one token by the same shapes (a flag, a JSON value when
 * it starts with `{` or `[`, else a word, blanks and all), then resolved as
 * a line is. An `ownLine` command gets them joined by blanks.
 */
export function readArgs(
  command: CommandDeclaration,
  args: readonly string[],
): ReadResult {
  const text = args.join(" ");
  if (command.ownLine === true)
    return run({ command, range: undefined, flags: {}, arguments: {}, text });
  const tokens: Token[] = [];
  let help = false;
  let flagsOver = false;
  for (const arg of args) {
    if (!flagsOver && arg === END_OF_OPTIONS) {
      flagsOver = true;
      continue;
    }
    if (!flagsOver && flagWordAt(arg, 0) !== undefined) {
      const lexed = lex(arg);
      if (isRefusal(lexed))
        return { kind: "refused", message: `${arg}: ${lexed.error}`, at: 0 };
      if (lexed.tokens.length !== 1)
        return {
          kind: "refused",
          message: `${arg}: 1 つの引数に書けるフラグは 1 つです`,
          at: 0,
        };
      help ||= lexed.help;
      tokens.push(...lexed.tokens);
      continue;
    }
    if (arg.startsWith("{") || arg.startsWith("[")) {
      const read = valueToken(arg, 0);
      if (isRefusal(read))
        return { kind: "refused", message: `${arg}: ${read.error}`, at: 0 };
      if (read.end !== arg.length)
        return {
          kind: "refused",
          message: `${arg}: JSON の値の後に余分な文字があります`,
          at: 0,
        };
      tokens.push(read);
      continue;
    }
    tokens.push({ kind: "word", text: arg, start: 0, end: 0 });
  }
  return readTokens(command, { tokens, help }, 0, { text });
}

// ---- help -------------------------------------------------------------------------

/** What a command is: what it does and the keys that reach it, from its declaration. */
function aboutLines(command: CommandDeclaration): readonly string[] {
  return [
    ...(command.title === undefined ? [] : [command.title]),
    ...(command.english === undefined ? [] : [command.english]),
    ...(command.keys === undefined || command.keys.length === 0
      ? []
      : [`キー: ${command.keys.join(", ")}`]),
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
    ...(command.keys === undefined || command.keys.length === 0
      ? []
      : [`キー: ${command.keys.map((key) => `\`${key}\``).join(", ")}`]),
  ];
  return [
    ...(command.title === undefined ? [] : [command.title]),
    ...(command.english === undefined ? [] : [command.english]),
    ...(facts.length === 0 ? [] : [facts.join(" · ")]),
    ...(command.why === undefined
      ? []
      : [`ここでは使えません: ${command.why}`]),
  ].join("\n\n");
}

// ---- completion -------------------------------------------------------------------

export interface CompletionItem {
  /** What replaces the part being typed. */
  readonly insert: string;
  /** What the row reads: what it inserts (a command's name), as an Editor completion's label. */
  readonly label: string;
  /** What typing is matched against (none: the label): a command's name and its words. */
  readonly match?: string;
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

export interface Completions {
  /** The part of the line the items replace. */
  readonly from: number;
  readonly to: number;
  readonly items: readonly CompletionItem[];
}

/** The values a dynamic set has now (files, buffers, …), given what is typed. */
export type CandidateLookup = (
  source: CandidateSource,
  typed: string,
) => readonly CompletionItem[];

function ranked(
  items: readonly CompletionItem[],
  typed: string,
  text: (item: CompletionItem) => string = (item) => item.match ?? item.label,
): readonly CompletionItem[] {
  const seen = new Set<string>();
  return items
    .filter((item) => {
      if (seen.has(item.insert)) return false;
      seen.add(item.insert);
      return true;
    })
    .flatMap((item) => {
      const match = fuzzyMatch(typed, text(item), { path: true });
      return match === undefined ? [] : [{ item, s: match.score }];
    })
    .sort((a, b) => b.s - a.s)
    .map((x) => x.item);
}

function valueItems(
  schema: Schema,
  typed: string,
  candidates: CandidateLookup,
): readonly CompletionItem[] {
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
): { readonly offset: number; readonly items: readonly CompletionItem[] } {
  if (schema.type !== "object") return { offset: partial.length, items: [] };
  const present = new Set(
    [...partial.matchAll(/"([^"\\]*)"\s*:/gu)].map((m) => m[1]),
  );
  const last = Math.max(partial.lastIndexOf("{"), partial.lastIndexOf(","));
  let offset = last + 1;
  while (offset < partial.length && /\s/u.test(partial[offset])) offset++;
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
 * the tokens before the part expects there: a flag, a flag's value, the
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
  const typingName = head.command === undefined || caret <= head.nameEnd;
  if (typingName) {
    // A row is an Editor completion's: its name as inserted, then what it
    // does (its title) small and dim at the right; its usage and help
    // (where it belongs, its keys) in the details beside the menu.
    // Matched by name, what it does and where it belongs.
    const items = table.all().map((c): CompletionItem => {
      const description = helpMarkdown(c);
      return {
        insert: c.name,
        label: c.name,
        match: `${c.name} ${c.title ?? ""} ${c.english ?? ""} ${c.category ?? ""}`,
        kind: c.needs === "editor" ? "method" : "function",
        ...(c.title === undefined ? {} : { detail: c.title }),
        signature: helpUsage(c),
        ...(description === "" ? {} : { description }),
        ...(c.disabled === true ? { disabled: true } : {}),
      };
    });
    return {
      from: head.nameStart,
      to: caret,
      items: ranked(items, before.slice(head.nameStart)),
    };
  }
  const command = head.command;
  const none = { from: caret, to: caret, items: [] };
  if (command === undefined || command.ownLine === true) return none;
  // The part being typed: the last token when it runs to the caret, or an
  // open quote or bracket.
  const whole = lex(before, head.nameEnd);
  let partStart = caret;
  let done: readonly Token[];
  if (isRefusal(whole)) {
    partStart = whole.at;
    const earlier = lex(before.slice(0, partStart), head.nameEnd);
    if (isRefusal(earlier)) return none;
    done = earlier.tokens;
  } else {
    const last = whole.tokens.at(-1);
    done = whole.tokens;
    if (last !== undefined && last.end === caret && !/\s$/u.test(before)) {
      partStart = last.start;
      done = whole.tokens.slice(0, -1);
    }
  }
  const typed = before.slice(partStart);
  const places = signaturesOf(command).flatMap((signature) => {
    const r = walk(command, signature, done, partStart, true);
    return r.match.ok ? [{ signature, place: r.place }] : [];
  });
  const items: CompletionItem[] = [];
  // `--name=` being typed: the flag's value.
  const equals = typed.indexOf("=");
  if (typed.startsWith("-") && equals > 0) {
    const name = typed.slice(2, equals);
    const value = typed.slice(equals + 1);
    for (const { signature } of places) {
      const flag = signature.flags?.find((f) => f.name === name);
      if (flag?.schema !== undefined)
        items.push(...valueItems(flag.schema, value, candidates));
    }
    return {
      from: partStart + equals + 1,
      to: caret,
      items: ranked(items, value),
    };
  }
  if (typed.startsWith("{")) {
    let offset = typed.length;
    for (const { place } of places) {
      const schema = place.flagValue?.schema ?? place.next?.schema;
      if (schema === undefined) continue;
      const keys = keyItems(schema, typed);
      offset = keys.offset;
      items.push(...keys.items);
    }
    return {
      from: partStart + offset,
      to: caret,
      items: ranked(items, typed.slice(offset).replace(/^"/u, "")),
    };
  }
  for (const { signature, place } of places) {
    if (typed.startsWith("-") && place.flagValue === undefined) {
      for (const f of signature.flags ?? [])
        if (!place.usedFlags.has(f.name))
          items.push({
            insert: `--${f.name}`,
            label: `--${f.name}`,
            kind: "keyword",
            ...(f.title === undefined ? {} : { description: f.title }),
          });
      continue;
    }
    const schema = place.flagValue?.schema ?? place.next?.schema;
    if (schema !== undefined)
      items.push(...valueItems(schema, typed, candidates));
  }
  return {
    from: partStart,
    to: caret,
    items: ranked(items, typed.replace(/^-+/u, "")),
  };
}
