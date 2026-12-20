/**
 * Reading an ex command line (`:help cmdline-ranges`, `:help :bar`,
 * `docs/editor.md` "The command line"): pure syntax, nothing resolved
 * against a buffer. `ex/dispatch.ts` resolves the ranges and runs the
 * commands.
 *
 * A line is commands separated by `|`. Each is: blanks and colons, a range,
 * blanks, a name, `!`, and the argument. The name is the letters of an
 * entry's name or of an abbreviation of it (`Registry.exMatches`), or one of
 * Vim's one-character names (`& && ~ < > @ = !`). A command whose argument
 * is the rest of the line (an entry with `args` and no `bar`: `:g`,
 * `:normal`, `:!`) takes the `|` too; for the others `\|` is a `|` in the
 * argument and `|` ends the command.
 *
 * Errors are Vim's, said at the command they are in (the commands before
 * it run first): E492 (no such command), E464 (an ambiguous abbreviation),
 * E477 (`!` it does not take), E481 (a range it does not take), E488
 * (trailing characters), E471 (an argument required), E14 (an address that
 * is not one), E939 (a count of 0).
 */

import type { ExEntry, Registry } from "../registry";

/** Where an address counts from. */
export type AddressBase =
  /** `.`, or nothing before an offset (`+2`). */
  | { readonly kind: "current" }
  | { readonly kind: "line"; readonly line: number }
  /** `$`. */
  | { readonly kind: "last" }
  /** `'a`, `'<`, `''`. */
  | { readonly kind: "mark"; readonly name: string }
  /** `/pat/` (the next line matching), `?pat?` (the previous one). */
  | {
      readonly kind: "pattern";
      readonly pattern: string;
      readonly backwards: boolean;
    }
  /** `\/` `\?` (the last search pattern), `\&` (the last substitute pattern). */
  | {
      readonly kind: "lastPattern";
      readonly backwards: boolean;
      readonly substitute: boolean;
    };

export interface Address {
  readonly base: AddressBase;
  /** The `+N` / `-N` after it, in order (`+` alone is 1). */
  readonly offsets: readonly number[];
  /** `;` before it: the addresses after count from the one before (`2;+3`). */
  readonly semicolon: boolean;
}

/** The range as typed: its addresses, the last two of which are the range. */
export interface ParsedRange {
  readonly addresses: readonly Address[];
}

/** One command of an ex line, as read. */
export interface ParsedCommand {
  /** Where it starts in the line, and where it ends (its `|`, or the line's end). */
  readonly start: number;
  readonly end: number;
  readonly range: ParsedRange | undefined;
  /** Where the name starts, and the name as typed (`""` for none). */
  readonly nameStart: number;
  readonly name: string;
  /** The entry the name is (`""`'s for a line that is only a range). */
  readonly entry: ExEntry | undefined;
  readonly bang: boolean;
  /** `:machine` came before it: a shell command runs on the machine, not in the toolchain. */
  readonly machine: boolean;
  readonly register: string | undefined;
  readonly count: number | undefined;
  /** Where the argument starts, and the argument (`\|` read as `|` where `|` ends the command). */
  readonly argStart: number;
  readonly args: string;
  /** Vim's error for this command: it and the commands after it do not run. */
  readonly error?: string;
}

const DIGIT = /[0-9]/u;
/** `machine`, whole: a name followed by a blank, a colon, a range's start or the line's end. */
const MACHINE = /^machine(?=[\s:!.$%'/?\\*,;+\-0-9]|$)/u;
const BLANK = /[ \t]/u;

/** A command ends at `|` unless its argument is the rest of the line. */
function endsAtBar(entry: ExEntry | undefined): boolean {
  if (!entry) return true;
  return (entry.args ?? "none") === "none" || entry.bar === true;
}

class Reader {
  i: number;
  constructor(
    readonly s: string,
    from: number,
  ) {
    this.i = from;
  }

  get c(): string | undefined {
    return this.s[this.i];
  }

  skipBlanks(): void {
    while (this.i < this.s.length && BLANK.test(this.s[this.i])) this.i++;
  }

  digits(): number | undefined {
    const from = this.i;
    while (this.i < this.s.length && DIGIT.test(this.s[this.i])) this.i++;
    return this.i > from ? Number(this.s.slice(from, this.i)) : undefined;
  }

  /** A `/pat/` or `?pat?`'s pattern after its first delimiter (a missing last one is fine at the line's end). */
  pattern(delimiter: string): string {
    let out = "";
    while (this.i < this.s.length && this.s[this.i] !== delimiter) {
      if (this.s[this.i] === "\\" && this.i + 1 < this.s.length) {
        // `\/` in `/…/` is the delimiter itself; any other escape is the pattern's
        if (this.s[this.i + 1] !== delimiter) out += "\\";
        out += this.s[this.i + 1];
        this.i += 2;
        continue;
      }
      out += this.s[this.i];
      this.i++;
    }
    if (this.i < this.s.length) this.i++;
    return out;
  }
}

/** One address at the reader, or `undefined` when none is there; a string is an error. */
function readAddress(
  r: Reader,
  semicolon: boolean,
): Address | string | undefined {
  let base: AddressBase | undefined;
  const c = r.c;
  if (c !== undefined && DIGIT.test(c)) {
    base = { kind: "line", line: r.digits() as number };
  } else if (c === ".") {
    r.i++;
    base = { kind: "current" };
  } else if (c === "$") {
    r.i++;
    base = { kind: "last" };
  } else if (c === "'") {
    const name = r.s[r.i + 1];
    if (name === undefined) return "E14: 行の指定が正しくありません";
    r.i += 2;
    base = { kind: "mark", name };
  } else if (c === "/" || c === "?") {
    r.i++;
    base = { kind: "pattern", pattern: r.pattern(c), backwards: c === "?" };
  } else if (c === "\\") {
    const next = r.s[r.i + 1];
    if (next !== "/" && next !== "?" && next !== "&") {
      return "E10: \\ の後には / か ? か & を書いてください";
    }
    r.i += 2;
    base = {
      kind: "lastPattern",
      backwards: next === "?",
      substitute: next === "&",
    };
  }
  const offsets: number[] = [];
  for (;;) {
    // blanks may stand between an address and its offsets (`:3 +2`)
    const at = r.i;
    r.skipBlanks();
    const sign = r.c;
    if (sign !== "+" && sign !== "-") {
      r.i = at;
      break;
    }
    r.i++;
    const n = r.digits() ?? 1;
    offsets.push(sign === "+" ? n : -n);
  }
  // A number right after an address adds to it (`:.5` is `:.+5`).
  if (base !== undefined && base.kind !== "line") {
    const n = r.digits();
    if (n !== undefined) offsets.push(n);
  }
  if (base === undefined && offsets.length === 0) return undefined;
  return { base: base ?? { kind: "current" }, offsets, semicolon };
}

const CURRENT: Address = {
  base: { kind: "current" },
  offsets: [],
  semicolon: false,
};

/** The range at the reader (after blanks and colons), or an error. */
function readRange(r: Reader): ParsedRange | string | undefined {
  if (r.c === "%") {
    r.i++;
    return {
      addresses: [
        { base: { kind: "line", line: 1 }, offsets: [], semicolon: false },
        { base: { kind: "last" }, offsets: [], semicolon: false },
      ],
    };
  }
  if (r.c === "*") {
    r.i++;
    return {
      addresses: [
        { base: { kind: "mark", name: "<" }, offsets: [], semicolon: false },
        { base: { kind: "mark", name: ">" }, offsets: [], semicolon: false },
      ],
    };
  }
  const addresses: Address[] = [];
  const first = readAddress(r, false);
  if (typeof first === "string") return first;
  if (first) addresses.push(first);
  for (;;) {
    r.skipBlanks();
    const sep = r.c;
    if (sep !== "," && sep !== ";") break;
    r.i++;
    r.skipBlanks();
    // `,5` counts from the current line; `5,` ends there too
    if (addresses.length === 0) addresses.push(CURRENT);
    const next = readAddress(r, sep === ";");
    if (typeof next === "string") return next;
    addresses.push(next ?? { ...CURRENT, semicolon: sep === ";" });
  }
  return addresses.length === 0 ? undefined : { addresses };
}

/** The name at the reader: one of Vim's one-character names, or letters. */
function readName(r: Reader): string {
  const rest = r.s.slice(r.i);
  const special = /^(?:&&|[&~<>@=!#])/u.exec(rest);
  if (special) {
    r.i += special[0].length;
    return special[0];
  }
  const letters = /^[A-Za-z]+/u.exec(rest);
  if (!letters) return "";
  r.i += letters[0].length;
  return letters[0];
}

/** The argument from the reader to the command's end. */
function readArgs(r: Reader, bar: boolean): { args: string; end: number } {
  if (!bar) return { args: r.s.slice(r.i), end: r.s.length };
  let out = "";
  for (; r.i < r.s.length; r.i++) {
    const c = r.s[r.i];
    if (c === "\\" && r.s[r.i + 1] === "|") {
      out += "|";
      r.i++;
      continue;
    }
    if (c === "|") return { args: out, end: r.i };
    out += c;
  }
  return { args: out, end: r.s.length };
}

/** A register name after a command's name: any character but a digit or a blank. */
const REGISTER = /^[^0-9\s|"]|^"/u;

/** The command of `line` that starts at `from`. */
export function parseExCommand(
  line: string,
  registry: Registry,
  from = 0,
): ParsedCommand {
  const r = new Reader(line, from);
  while (r.i < line.length && (BLANK.test(line[r.i]) || line[r.i] === ":")) {
    r.i++;
  }
  // The command modifier `:machine` (`container-workspaces.md`).
  let machine = false;
  while (MACHINE.test(line.slice(r.i))) {
    machine = true;
    r.i += "machine".length;
    while (r.i < line.length && (BLANK.test(line[r.i]) || line[r.i] === ":")) {
      r.i++;
    }
  }
  const failed = (error: string, end = line.length): ParsedCommand => ({
    start: from,
    end,
    range: undefined,
    nameStart: r.i,
    name: "",
    entry: undefined,
    bang: false,
    machine,
    register: undefined,
    count: undefined,
    argStart: r.i,
    args: "",
    error,
  });
  const range = readRange(r);
  if (typeof range === "string") return failed(range);
  r.skipBlanks();
  // colons may follow a range too (`:3:d`)
  while (r.c === ":") {
    r.i++;
    r.skipBlanks();
  }
  const nameStart = r.i;
  let name = readName(r);
  const typedCommand = () =>
    line
      .slice(from, readArgs(new Reader(line, r.i), true).end)
      .replace(/^[\s:]+/u, "")
      .trimEnd();

  if (name === "" && machine && range === undefined) {
    return failed("E471: 引数が必要です");
  }
  if (name === "") {
    // A line that is only a range (or empty): `:3`, `:3|…`.
    const rest = readArgs(r, true);
    if (rest.args.trim() !== "") {
      return {
        ...failed(
          `E492: そのコマンドはありません: ${typedCommand()}`,
          rest.end,
        ),
        range,
      };
    }
    return {
      start: from,
      end: rest.end,
      range,
      nameStart,
      name: "",
      entry: range ? registry.ex("") : undefined,
      bang: false,
      machine,
      register: undefined,
      count: undefined,
      argStart: nameStart,
      args: "",
    };
  }

  let matches = registry.exMatches(name);
  if (matches.length === 0 && /^k[A-Za-z]/u.test(name)) {
    // `:ka`: `:k` with its mark glued on
    const k = registry.exMatches("k");
    if (k.length === 1) {
      name = "k";
      r.i = nameStart + 1;
      matches = k;
    }
  }
  if (matches.length === 0) {
    return {
      ...failed(`E492: そのコマンドはありません: ${typedCommand()}`),
      range,
      nameStart,
      name,
    };
  }
  if (matches.length > 1) {
    return {
      ...failed(`E464: コマンド名があいまいです: ${name}`),
      range,
      nameStart,
      name,
    };
  }
  const entry = matches[0];
  let bang = false;
  if (r.c === "!" && name !== "!") {
    bang = true;
    r.i++;
  }
  r.skipBlanks();
  let register: string | undefined;
  let count: number | undefined;
  const bar = endsAtBar(entry);
  if (entry.register === true) {
    const c = line[r.i];
    if (c !== undefined && REGISTER.test(c) && !(bar && c === "|")) {
      register = c;
      r.i++;
      r.skipBlanks();
    }
  }
  if (entry.count === true && r.c !== undefined && DIGIT.test(r.c)) {
    count = r.digits();
    r.skipBlanks();
  }
  const argStart = r.i;
  const { args, end } = readArgs(r, bar);
  const parsed: ParsedCommand = {
    start: from,
    end,
    range,
    nameStart,
    name,
    entry,
    bang,
    machine,
    register,
    count,
    argStart,
    args,
  };
  const kind = entry.args ?? "none";
  let error: string | undefined;
  if (bang && entry.bang !== true)
    error = "E477: このコマンドには ! を付けられません";
  else if (range && (entry.range ?? false) === false)
    error = "E481: このコマンドには範囲を付けられません";
  else if (count === 0) error = "E939: 回数には正の数を指定してください";
  else if (kind === "none" && args.trim() !== "")
    error = `E488: 余分な文字があります: ${args.trim()}`;
  else if (kind === "required" && args.trim() === "")
    error = "E471: 引数が必要です";
  return error === undefined ? parsed : { ...parsed, error };
}

/**
 * Every command of an ex line, split at `|` where the commands take it. A
 * command with an error is the last one: what follows it is not read.
 */
export function parseExLine(
  line: string,
  registry: Registry,
): readonly ParsedCommand[] {
  const out: ParsedCommand[] = [];
  let from = 0;
  for (;;) {
    const command = parseExCommand(line, registry, from);
    out.push(command);
    if (command.error !== undefined || command.end >= line.length) return out;
    from = command.end + 1;
  }
}

/** A line naming one of the Editor's actions or aliases (`actionLine`): which, and the count its range gives. */
export type ActionLine =
  | {
      readonly kind: "action" | "alias";
      readonly id: string;
      readonly count?: number;
    }
  | { readonly error: string };

/**
 * A line that names one of the Editor's actions or aliases, `action:<id>`
 * or `alias:<id>` (the name a binding gives it; `docs/editor.md` "Actions on the command line"), or
 * `undefined` for any other line. It takes no argument, and of ranges only
 * those the line itself starts with (`lineStart`): `'<,'>` from visual
 * mode (it runs there, on the selection), and `.` or `.,.+{n}` from a
 * count, which is its count as its key's would be.
 */
export function actionLine(line: string): ActionLine | undefined {
  const m =
    /^[\s:]*([0-9.,;$%'<>+*-]*)\s*(action|alias):([A-Za-z0-9_]+)(.*)$/su.exec(
      line,
    );
  if (m === null) return undefined;
  const [, range, kind, id, rest] = m;
  const named = { kind: kind as "action" | "alias", id };
  if (rest.trim() !== "")
    return { error: `E488: 余分な文字があります: ${rest.trim()}` };
  if (range === "" || range === "'<,'>") return named;
  if (range === ".") return { ...named, count: 1 };
  const counted = /^\.,\.\+(\d+)$/u.exec(range);
  if (counted !== null) return { ...named, count: Number(counted[1]) + 1 };
  return { error: "E481: このコマンドには範囲を付けられません" };
}

/**
 * The text a command line starts with (`docs/editor.md` "The command
 * line"): `'<,'>` for `:` in visual mode, `.,.+{count-1}` for `{count}:`
 * (`.` for 1), nothing otherwise.
 */
export function lineStart(
  kind: ":" | "/" | "?",
  visual: boolean,
  count: number | undefined,
): string {
  if (kind !== ":") return "";
  if (visual) return "'<,'>";
  if (count === undefined) return "";
  return count <= 1 ? "." : `.,.+${String(count - 1)}`;
}
