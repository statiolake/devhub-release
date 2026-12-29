/**
 * How a command line begins (`:help cmdline-ranges`, `docs/editor.md` "The
 * command line"): blanks and colons, `:machine`, a range of Vim's
 * addresses, blanks and colons again, and a name. One reading for every
 * command that is run by name, whoever runs it: the ex commands' parser
 * (`editor/core/ex/parse.ts`) and the command line's table
 * (`commandLine.ts` `readHead`) both start here, so what is completed,
 * helped and refused is what runs.
 *
 * Syntax only: nothing is resolved against a buffer (`ex/dispatch.ts`
 * does that). Pure.
 */

import { vimError } from "./vimErrors.js";
import { noSuchCommand } from "./noSuchCommand.js";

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
  /** The `+N` / `-N` after it, in order (`+` alone is 1, a bare number is `+N`). */
  readonly offsets: readonly number[];
  /** `;` before it: the addresses after count from the one before (`2;+3`). */
  readonly semicolon: boolean;
  /** The pattern right before it, whose line it is searched from (`/pat1//pat2/`). */
  readonly from?: Address;
}

/** The range as typed: its addresses, the last two of which are the range. */
export interface ParsedRange {
  readonly addresses: readonly Address[];
}

/** Whether a command's name is `:k` with its mark glued on (`:ka`). */
export const markGlued = (name: string): boolean => /^k[A-Za-z]/u.test(name);

const DIGIT = /[0-9]/u;
const BLANK = /[ \t]/u;
/** `machine`, whole: a name followed by a blank, a colon, a range's start or the line's end. */
const MACHINE = /^machine(?=[\s:!.$%'/?\\*,;+\-0-9]|$)/u;

/**
 * Whether `c` may stand around a pattern (`:s#a#b#`, `:g+a+d`, `:sort /a/`):
 * no letter, digit or blank, nor what starts a comment or ends the command.
 */
export function mayDelimit(c: string | undefined): c is string {
  return c !== undefined && !/[A-Za-z0-9\s"|]/u.test(c);
}

/** A line being read, and how far. */
export class LineReader {
  i: number;
  constructor(
    readonly s: string,
    from = 0,
  ) {
    this.i = from;
  }

  get c(): string | undefined {
    return this.s[this.i];
  }

  skipBlanks(): void {
    while (this.i < this.s.length && BLANK.test(this.s[this.i])) this.i++;
  }

  skipBlanksAndColons(): void {
    for (;;) {
      this.skipBlanks();
      if (this.c !== ":") return;
      this.i++;
    }
  }

  digits(): number | undefined {
    const from = this.i;
    while (this.i < this.s.length && DIGIT.test(this.s[this.i])) this.i++;
    return this.i > from ? Number(this.s.slice(from, this.i)) : undefined;
  }

  /** What stands before the next `delimiter`, which is read too, and whether there is one before the line's end. */
  delimited(delimiter: string): {
    readonly text: string;
    readonly closed: boolean;
  } {
    let out = "";
    while (this.i < this.s.length && this.s[this.i] !== delimiter) {
      if (this.s[this.i] === "\\" && this.i + 1 < this.s.length) {
        // `\/` in `/…/` is the delimiter itself; any other escape stays one
        if (this.s[this.i + 1] !== delimiter) out += "\\";
        out += this.s[this.i + 1];
        this.i += 2;
        continue;
      }
      out += this.s[this.i];
      this.i++;
    }
    const closed = this.i < this.s.length;
    if (closed) this.i++;
    return { text: out, closed };
  }

  /** A `/pat/` or `?pat?`'s pattern after its first delimiter (a missing last one is fine at the line's end). */
  pattern(delimiter: string): string {
    return this.delimited(delimiter).text;
  }
}

/** One address at the reader, or `undefined` when none is there; a string is an error. */
function readAddress(
  r: LineReader,
  semicolon: boolean,
  from?: Address,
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
    if (name === undefined) return vimError.lineRange;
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
    // Blanks may stand between an address and its offsets (`:3 +2`), and a
    // bare number after an address adds to it (`:.5`, `:3 5`).
    const at = r.i;
    r.skipBlanks();
    const sign = r.c;
    if (sign === "+" || sign === "-") {
      r.i++;
      const n = r.digits() ?? 1;
      offsets.push(sign === "+" ? n : -n);
      continue;
    }
    const n =
      base === undefined && offsets.length === 0 ? undefined : r.digits();
    if (n === undefined) {
      r.i = at;
      break;
    }
    offsets.push(n);
  }
  if (base === undefined && offsets.length === 0) return undefined;
  const address: Address = {
    base: base ?? { kind: "current" },
    offsets,
    semicolon,
    ...(from === undefined ? {} : { from }),
  };
  if (base?.kind !== "pattern" && base?.kind !== "lastPattern") return address;
  // A pattern right after a pattern is searched from the line that one found.
  const at = r.i;
  r.skipBlanks();
  if (r.c === "/" || r.c === "?" || r.c === "\\")
    return readAddress(r, semicolon, address);
  r.i = at;
  return address;
}

const at = (base: AddressBase, semicolon = false): Address => ({
  base,
  offsets: [],
  semicolon,
});

/** The range at the reader (after blanks and colons), or an error. */
export function readRange(r: LineReader): ParsedRange | string | undefined {
  if (r.c === "*") {
    r.i++;
    return {
      addresses: [
        at({ kind: "mark", name: "<" }),
        at({ kind: "mark", name: ">" }),
      ],
    };
  }
  const addresses: Address[] = [];
  let semicolon = false;
  for (;;) {
    if (r.c === "%") {
      r.i++;
      addresses.push(
        at({ kind: "line", line: 1 }, semicolon),
        at({ kind: "last" }),
      );
    } else {
      const next = readAddress(r, semicolon);
      if (typeof next === "string") return next;
      if (next !== undefined) addresses.push(next);
      // `,5` counts from the current line; `5,` ends there too
      else if (addresses.length > 0 || startsSeparated(r))
        addresses.push(at({ kind: "current" }, semicolon));
    }
    const end = r.i;
    r.skipBlanks();
    if (r.c !== "," && r.c !== ";") {
      r.i = end;
      break;
    }
    semicolon = r.c === ";";
    r.i++;
    r.skipBlanks();
  }
  return addresses.length === 0 ? undefined : { addresses };
}

const startsSeparated = (r: LineReader) => r.c === "," || r.c === ";";

/** What a command is named by. */
export interface NamedCommand {
  readonly name: string;
  /** The shortest prefix of `name` that names it (Vim's `:s`); none: its whole name alone. */
  readonly abbreviation?: string;
}

/**
 * Every one of `all` that `typed` may mean: the one whose name it is alone,
 * or each it abbreviates (at least its `abbreviation`, and a prefix of its
 * name). Two or more: the name is ambiguous.
 */
export function namedBy<T extends NamedCommand>(
  all: readonly T[],
  typed: string,
): readonly T[] {
  const exact = all.find((one) => one.name === typed);
  if (exact !== undefined) return [exact];
  return all.filter(
    ({ name, abbreviation = name }) =>
      typed !== "" && name.startsWith(typed) && typed.startsWith(abbreviation),
  );
}

/** Why a name of a line is no command (Vim's E492 and E464). */
export function commandNameRefusal(typed: string, matches: number): string {
  return matches === 0
    ? noSuchCommand(typed)
    : `コマンド名があいまいです: ${typed}`;
}

/** How a line begins, as read. */
export interface LineHead<T> {
  /** `:machine` came first: a shell command runs on the machine, not in the toolchain. */
  readonly machine: boolean;
  readonly range: ParsedRange | undefined;
  /** The range as typed (`%`, `5,10`). */
  readonly rangeText: string;
  /** Why what stands where a range does is none. */
  readonly error?: string;
  /** Where the name starts, the name as typed (`""` for none), and where it ends. */
  readonly nameStart: number;
  readonly typed: string;
  readonly nameEnd: number;
  /** Where the letters there end: after the name in `:ka`, which is `:k` and its mark. */
  readonly lettersEnd: number;
  /** What the name may mean (`namedBy`). */
  readonly matches: readonly T[];
}

/** One of Vim's one-character names, or letters. */
const NAME = /(?:&&|[&~<>@=!#])|[A-Za-z]+/uy;

/** How `line` begins from `from` on; `named` is what a typed name may mean. */
export function readLineHead<T>(
  line: string,
  named: (typed: string) => readonly T[],
  from = 0,
): LineHead<T> {
  const r = new LineReader(line, from);
  r.skipBlanksAndColons();
  // The command modifier `:machine` (`container-workspaces.md`).
  let machine = false;
  while (MACHINE.test(line.slice(r.i))) {
    machine = true;
    r.i += "machine".length;
    r.skipBlanksAndColons();
  }
  const rangeStart = r.i;
  const range = readRange(r);
  if (typeof range === "string")
    return {
      machine,
      range: undefined,
      rangeText: "",
      error: range,
      nameStart: r.i,
      typed: "",
      nameEnd: r.i,
      lettersEnd: r.i,
      matches: [],
    };
  const rangeText = line.slice(rangeStart, r.i).trimEnd();
  r.skipBlanksAndColons();
  const nameStart = r.i;
  NAME.lastIndex = nameStart;
  let typed = NAME.exec(line)?.[0] ?? "";
  const lettersEnd = nameStart + typed.length;
  let matches = typed === "" ? [] : named(typed);
  if (matches.length === 0 && markGlued(typed)) {
    // `:ka`: `:k` with its mark glued on
    const k = named("k");
    if (k.length === 1) {
      typed = "k";
      matches = k;
    }
  }
  return {
    machine,
    range,
    rangeText,
    nameStart,
    typed,
    nameEnd: nameStart + typed.length,
    lettersEnd,
    matches,
  };
}
