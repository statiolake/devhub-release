/**
 * Reading an ex command line (`:help :bar`, `docs/editor.md` "The command
 * line"): pure syntax, nothing resolved against a buffer. `ex/dispatch.ts`
 * resolves the ranges and runs the commands.
 *
 * A line is commands separated by `|`. Each is: a range and a name, read as
 * every line's are (`model/lineHead.ts`), `!`, and the argument. A command
 * whose argument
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

import type { ExCommand } from "../context";
import type { CmdlineKind } from "../cmdline";
import { vimError } from "../../../model/vimErrors";
import { readActionName } from "../entryKeys";
import type { ExEntry, Registry } from "../registry";
import {
  LineReader,
  commandNameRefusal,
  readLineHead,
  type ParsedRange,
} from "../../../model/lineHead";

/** One command of an ex line, as read. */
export interface ParsedCommand
  extends Pick<ExCommand, "name" | "bang" | "args"> {
  /** Where it starts in the line, and where it ends (its `|`, or the line's end). */
  readonly start: number;
  readonly end: number;
  readonly range: ParsedRange | undefined;
  /** Where the name starts, and the name as typed (`""` for none). */
  readonly nameStart: number;
  /** The entry the name is (`""`'s for a line that is only a range). */
  readonly entry: ExEntry | undefined;
  /** `:machine` came before it: a shell command runs on the machine, not in the toolchain. */
  readonly machine: boolean;
  readonly register: string | undefined;
  readonly count: number | undefined;
  /** Where the argument starts, and the argument (`\|` read as `|` where `|` ends the command). */
  readonly argStart: number;
  /** Vim's error for this command: it and the commands after it do not run. */
  readonly error?: string;
}

const DIGIT = /[0-9]/u;

/** A command ends at `|` unless its argument is the rest of the line. */
function endsAtBar(entry: ExEntry | undefined): boolean {
  if (!entry) return true;
  return (entry.args ?? "none") === "none" || entry.bar === true;
}

/** The argument from the reader to the command's end. */
function readArgs(r: LineReader, bar: boolean): { args: string; end: number } {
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
  registry: Pick<Registry, "ex" | "exMatches">,
  from = 0,
): ParsedCommand {
  const {
    machine,
    range,
    error: refused,
    ...head
  } = readLineHead(line, (typed) => registry.exMatches(typed), from);
  const { nameStart, typed: name, matches } = head;
  const r = new LineReader(line, head.nameEnd);
  const failed = (error: string, end = line.length): ParsedCommand => ({
    start: from,
    end,
    range,
    nameStart,
    name,
    entry: undefined,
    bang: false,
    machine,
    register: undefined,
    count: undefined,
    argStart: r.i,
    args: "",
    error,
  });
  if (refused !== undefined) return failed(refused);
  const typedCommand = () =>
    line
      .slice(from, readArgs(new LineReader(line, r.i), true).end)
      .replace(/^[\s:]+/u, "")
      .trimEnd();

  if (name === "" && machine && range === undefined) {
    return failed(vimError.argumentRequired);
  }
  if (name === "") {
    // A line that is only a range (or empty): `:3`, `:3|…`.
    const rest = readArgs(r, true);
    if (rest.args.trim() !== "")
      return failed(
        vimError.notACommand(commandNameRefusal(typedCommand(), 0)),
        rest.end,
      );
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
  if (matches.length === 0)
    return failed(vimError.notACommand(commandNameRefusal(typedCommand(), 0)));
  if (matches.length > 1)
    return failed(`E464: ${commandNameRefusal(name, matches.length)}`);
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
  else if (range && (entry.range ?? false) === false) error = vimError.noRange;
  else if (count === 0) error = vimError.count;
  else if (kind === "none" && args.trim() !== "")
    error = vimError.trailing(args.trim());
  else if (kind === "required" && args.trim() === "")
    error = vimError.argumentRequired;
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

/** A line naming one of the Editor's actions or aliases: which, and the count its range gives. */
export type ActionLine =
  | {
      readonly kind: "action" | "alias";
      readonly id: string;
      readonly count?: number;
    }
  | { readonly error: string };

/** What a line typed after `:` is, read once for everyone who asks (`readExLine`). */
export type ExLine =
  /** DevHub's, or the file tree's (`DevHubLines.owns`). */
  | { readonly kind: "devhub" }
  | { readonly kind: "action"; readonly action: ActionLine }
  | { readonly kind: "ex"; readonly commands: readonly ParsedCommand[] };

/**
 * Whose line it is and what it says, in the one order: DevHub's (`owns`;
 * none where every line is the Editor's), one of the Editor's actions or
 * aliases, the ex commands.
 */
export function readExLine(
  line: string,
  registry: Registry,
  owns?: (line: string) => boolean,
): ExLine {
  if (owns?.(line) === true) return { kind: "devhub" };
  const action = actionLine(line);
  return action === undefined
    ? { kind: "ex", commands: parseExLine(line, registry) }
    : { kind: "action", action };
}

/** A line that is an address alone (`:m {address}`): no command is looked for after it. */
export function parseAddress(address: string): ParsedCommand {
  return parseExCommand(address, { ex: () => undefined, exMatches: () => [] });
}

/**
 * A line that names one of the Editor's actions or aliases, `action:<id>`
 * or `alias:<id>` (the name a binding gives it; `docs/editor.md` "Actions on the command line"), or
 * `undefined` for any other line. It takes no argument, and of ranges only
 * those the line itself starts with (`lineStart`): `'<,'>` from visual
 * mode (it runs there, on the selection), and `.` or `.,.+{n}` from a
 * count, which is its count as its key's would be.
 */
export function actionLine(line: string): ActionLine | undefined {
  const { machine, rangeText, nameStart } = readLineHead(line, () => []);
  const read = readActionName(line.slice(nameStart));
  if (read === undefined || machine) return undefined;
  const { rest, ...named } = read;
  if (rest.trim() !== "") return { error: vimError.trailing(rest.trim()) };
  if (rangeText === "" || rangeText === "'<,'>") return named;
  if (rangeText === ".") return { ...named, count: 1 };
  const counted = /^\.,\.\+(\d+)$/u.exec(rangeText);
  if (counted !== null) return { ...named, count: Number(counted[1]) + 1 };
  return { error: vimError.noRange };
}

/**
 * The text a command line starts with (`docs/editor.md` "The command
 * line"): `'<,'>` for `:` in visual mode, `.,.+{count-1}` for `{count}:`
 * (`.` for 1), nothing otherwise.
 */
export function lineStart(
  kind: CmdlineKind,
  visual: boolean,
  count: number | undefined,
): string {
  if (kind !== ":") return "";
  if (visual) return "'<,'>";
  if (count === undefined) return "";
  return count <= 1 ? "." : `.,.+${String(count - 1)}`;
}
