/**
 * The shell (`docs/editor.md` "The command line"): `:!cmd`, `:{range}!cmd`
 * (a filter), `:r !cmd` and `:[range]w !cmd`, in the Workspace's toolchain.
 *
 * - **Where it runs**: through `ctx.shell` (`ExShell`), a port; main's
 *   `main/editorHost/shell.ts` runs `sh -c` in the Workspace's toolchain (its
 *   container, else its machine), in its folder as the toolchain names it,
 *   and the tests' fake answers by hand. The modifier `:machine {cmd}`
 *   (`:machine !ls`, `:machine r !git log -1`, `:machine 1,3!sort`) runs the
 *   command on the machine instead (`container-workspaces.md`);
 *   before anything else than a shell command it is an error. The command's output
 *   is stdout and stderr as written. The engine waits for the answer
 *   (`Engine.waiting`): keys are dropped, CTRL-C cancels (`:help CTRL-C`).
 *   The answer is applied as one undo step on the text as it is then; if
 *   that text changed while the command ran, nothing is applied.
 * - **Expansion** (`expandShellBang`, then `expandShellPercent`): `!` is the
 *   previous command (`:!!`, E34 without one), `%` the file (with its
 *   modifiers, E499 without one), `\!` and `\%` themselves. The file's name is
 *   one word whatever is in it, in quotes or out of them: the command gets a
 *   variable in its place (`model/shellPaths.ts`), never the name's text.
 * - **`:!cmd`**: the output (and `shell returned N`) in the `:!` output buffer.
 * - **Filter** (`:{range}!cmd`): the range's lines are the command's input;
 *   its output replaces them, but only when it exits with 0 (Vim replaces
 *   them with its error text as well; here the output goes to the `:!` output buffer and
 *   the command fails). One process per span (N cursors: `:.!cmd` filters
 *   each cursor's line), all applied together.
 * - **`:r !cmd`**: one process; its lines go below each span's last line
 *   (line 0: the top).
 * - **`:[range]w !cmd`**: one process, the lines of the spans (default the
 *   whole buffer) as its input; its output in the `:!` output buffer.
 *
 * `:r` and `:w` themselves are `ex/commands/files.ts`'s, which calls
 * `readShellCommand` / `readFromShell` and `writeShellCommand` /
 * `writeToShell` when its argument is a command.
 */

import { withoutIndent } from "../../text";
import { lineWithin } from "../../buffer";
import { programEnded } from "../../../../model/endedWords";
import type { LineSpan } from "../../lineSpans";
import type { ShellRequest, ShellResult } from "../../../../model/shellRequest";
import { type EditorFailure, vimError } from "../../../../model/vimErrors";
import type {
  AfterEdits,
  CommandContext,
  ExCommand,
  ExContext,
  AfterChange,
  Placement,
} from "../../context";
import { shellPathVariable } from "../../../../model/shellPaths";
import { readableShellWord } from "../../../../model/shellQuote";
import { defineEx, defineState } from "../../registry";
import { nameAt } from "../../fileNames";
import { splitLines } from "../../../../model/lineDiff";
import { MACHINE_SHELL_ONLY, exSpans, primarySpan } from "../dispatch";
import { firstNonBlankOf, insertLines, replaceLines } from "../../targets";

/** `:machine` before a command that runs a file, not a shell command: said, and `true`. */
export function refuseMachine(ctx: ExContext, command: ExCommand): boolean {
  if (command.machine !== true) return false;
  ctx.error(MACHINE_SHELL_ONLY);
  return true;
}

/** The last `:!` command, as `!` expands it (after its own `!` was; `%` unexpanded). */
export const lastShell = defineState<string | undefined>({
  id: "shell.last",
  scope: "engine",
  init: () => undefined,
});

// ---- expansion ----------------------------------------------------------------------

/**
 * A `:!` command as Vim reads it, first step: `!` is the previous command
 * (`:!!` runs it again; E34 without one), `\!` a `!`. `%` and `\%` are left
 * for `expandShellPercent`.
 */
export function expandShellBang(
  cmd: string,
  previous: string | undefined,
): { readonly cmd: string } | EditorFailure {
  let out = "";
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "\\" && cmd[i + 1] === "!") {
      out += "!";
      i++;
      continue;
    }
    if (c === "\\" && cmd[i + 1] === "%") {
      out += "\\%";
      i++;
      continue;
    }
    if (c === "!") {
      if (previous === undefined)
        return { error: vimError.noPreviousShellCommand };
      out += previous;
      continue;
    }
    out += c;
  }
  return { cmd: out };
}

/** A command with its `%` expanded. */
export interface Expanded {
  /** What `sh` is given: a variable where each file name goes. */
  readonly cmd: string;
  /** What the person is shown: the names themselves, quoted where they need it. */
  readonly shown: string;
  /** The names, in the order of their variables. */
  readonly paths?: readonly string[];
}

/** What of a command `sh` reads a place in: nothing around it, quotes, or a command inside (`$(…)`, `(…)`, backquotes). */
type Around = "command" | "`" | "'" | '"';

/**
 * How `sh` reads a command, up to a place in it: told each character as it is
 * passed, it says what the place after it is in. It is only for putting a
 * variable where it is read as one word: a command it misreads has a name
 * split or left unread, never a name that is run.
 */
class ShellReader {
  private readonly inside: Around[] = ["command"];

  get around(): Around {
    return this.inside[this.inside.length - 1];
  }

  /** Pass `cmd[i]`; how many characters it takes with it. */
  pass(cmd: string, i: number): number {
    const c = cmd[i];
    const { around } = this;
    if (around === "'") {
      if (c === "'") this.inside.pop();
      return 1;
    }
    if (c === "\\") return i + 1 < cmd.length ? 2 : 1;
    if (c === "$" && cmd[i + 1] === "(") {
      this.inside.push("command");
      return 2;
    }
    if (c === '"' || c === "`") {
      if (around === c) this.inside.pop();
      else this.inside.push(c);
    } else if (around !== '"') {
      if (c === "'") this.inside.push(c);
      else if (c === "(") this.inside.push("command");
      else if (c === ")" && around === "command" && this.inside.length > 1)
        this.inside.pop();
    }
    return 1;
  }
}

/**
 * The second step: `%` is the current file (`current`, absolute), relative
 * to `cwd` when it is under it, with Vim's modifiers (`fileNames.ts` `nameAt`); `\%` a `%`.
 * E499 when there is no file name. A relative name that starts with `-` is
 * given as `./-…`, so that no program takes it for an option.
 */
export function expandShellPercent(
  cmd: string,
  file: { readonly cwd: string; readonly current?: string },
): Expanded | EditorFailure {
  let out = "";
  let shown = "";
  const paths: string[] = [];
  const reader = new ShellReader();
  for (let i = 0; i < cmd.length; ) {
    // `\\%` too: the `%` after a backslash is a `%`.
    const escaped = /^\\(\\?)%/u.exec(cmd.slice(i));
    if (escaped !== null) {
      out += `${escaped[1]}%`;
      shown += `${escaped[1]}%`;
      i += escaped[0].length;
      continue;
    }
    if (cmd[i] !== "%") {
      const passed = cmd.slice(i, i + reader.pass(cmd, i));
      out += passed;
      shown += passed;
      i += passed.length;
      continue;
    }
    if (file.current === undefined) {
      return {
        error: vimError.namelessFile,
      };
    }
    // No home is given: a `~` in a variable is not the home to `sh`, so `:~`
    // leaves the name one it can open.
    const named = nameAt(file.current, cmd, i + 1, { root: file.cwd });
    const extension = cmd.slice(i + 1, named.end).endsWith(":e");
    const path =
      named.name.startsWith("-") && !extension ? `./${named.name}` : named.name;
    const variable = `\${${shellPathVariable(paths.length)}}`;
    paths.push(path);
    switch (reader.around) {
      case "'":
        out += `'"${variable}"'`;
        shown += path;
        break;
      case '"':
        out += variable;
        shown += path;
        break;
      default:
        out += `"${variable}"`;
        shown += readableShellWord(path);
    }
    i = named.end;
  }
  return { cmd: out, shown, ...(paths.length === 0 ? {} : { paths }) };
}

/** The command to run, `!` and `%` expanded (and remembered for `!`), or an error said. */
function prepare(ctx: ExContext, typed: string): Expanded | undefined {
  const banged = expandShellBang(typed, ctx.get(lastShell));
  if ("error" in banged) {
    ctx.error(banged.error);
    return undefined;
  }
  const expanded = expandShellPercent(banged.cmd, {
    cwd: ctx.shell.cwd,
    current: ctx.shell.file,
  });
  if ("error" in expanded) {
    ctx.error(expanded.error);
    return undefined;
  }
  ctx.set(lastShell, banged.cmd);
  return expanded;
}

/** The request for `prepared`, `:machine`'s and with `stdin`. */
function requestOf(
  ctx: ExContext,
  prepared: Expanded,
  stdin?: string,
): ShellRequest {
  return {
    command: prepared.cmd,
    ...(stdin === undefined ? {} : { stdin }),
    ...(ctx.command.machine === true ? { machine: true as const } : {}),
    ...(prepared.paths === undefined ? {} : { paths: prepared.paths }),
  };
}

/** Run it, `stdin` to its input, and show what it printed and how it ended. */
function runAndReport(
  ctx: ExContext,
  prepared: Expanded,
  stdin?: string,
): void {
  ctx.shell.run([requestOf(ctx, prepared, stdin)], (c, [result]) => {
    c.output(report(prepared.shown, result), ":!");
  });
}

// ---- text ---------------------------------------------------------------------------

/** The text of `span`'s lines, each ended by the buffer's line break. */
function textOf(ctx: CommandContext, span: LineSpan): string {
  const eol = ctx.buffer.getEOL();
  let out = "";
  for (let n = span.start; n <= span.end; n++)
    out += ctx.buffer.getLineContent(n) + eol;
  return out;
}

/** The output buffer's text: the command, what it printed, how it ended. */
function report(command: string, result: ShellResult): string {
  const lines = [`:!${command}`, ...splitLines(result.output)];
  if (result.code !== 0) {
    lines.push(programEnded("シェル", result));
  }
  return lines.join("\n");
}

/** A cursor on a line of the text after the change, at its first non-blank. */
function onLine(line: number): Placement {
  return (after: AfterEdits): AfterChange => {
    const n = lineWithin(after.buffer, line);
    return firstNonBlankOf(after.buffer, n);
  };
}

// ---- the commands -------------------------------------------------------------------

function filter(
  ctx: ExContext,
  spans: readonly LineSpan[],
  prepared: Expanded,
): void {
  const { shown } = prepared;
  ctx.shell.run(
    spans.map((span) => requestOf(ctx, prepared, textOf(ctx, span))),
    (c, results) => {
      const failed = results.find((r) => r.code !== 0);
      if (failed) {
        c.output(report(shown, failed), ":!");
        c.fail();
        return;
      }
      spans.forEach((span, i) => {
        replaceLines(c, span, splitLines(results[i].output));
      });
      c.placeCursors(
        spans.map((span, i) =>
          onLine(span.start + offsetBefore(spans, results, i)),
        ),
        primarySpan(c, spans),
      );
    },
  );
}

/** How many lines the spans before `i` grew by. */
function offsetBefore(
  spans: readonly LineSpan[],
  results: readonly ShellResult[],
  i: number,
): number {
  let moved = 0;
  for (let j = 0; j < i; j++) {
    moved +=
      splitLines(results[j].output).length -
      (spans[j].end - spans[j].start + 1);
  }
  return moved;
}

/** `:!cmd`, and with a range `:{range}!cmd`. */
export const shell = defineEx({
  name: "!",
  title: "シェルコマンドを実行する（範囲があればその行を通して置き換える）",
  english: "Run a shell command (with a range: filter those lines through it)",
  range: true,
  machine: true,
  args: "required",
  text: true,
  run(ctx, command) {
    const prepared = prepare(ctx, command.args);
    if (prepared === undefined) return;
    if (command.spans !== undefined) {
      filter(ctx, command.spans, prepared);
      return;
    }
    runAndReport(ctx, prepared);
  },
});

// ---- for `:r` and `:w` (`files.ts`) ----------------------------------------------------

/**
 * The shell command `:r!cmd` or `:r !cmd` reads, or `undefined` when it
 * reads a file.
 */
export function readShellCommand(command: ExCommand): string | undefined {
  if (command.bang) return command.args;
  return command.args.startsWith("!")
    ? withoutIndent(command.args.slice(1))
    : undefined;
}

/**
 * The shell command `:w !cmd` pipes to, or `undefined` when it writes a
 * file (`:w! file` is a forced write: only a `!` after a blank is a pipe).
 */
export function writeShellCommand(command: ExCommand): string | undefined {
  return command.bang ? undefined : readShellCommand(command);
}

/** `:r !cmd`: its output below the last line of each span (the cursor's line by default), the cursor on its last line. */
export function readFromShell(
  ctx: ExContext,
  command: ExCommand,
  typed: string,
): void {
  const prepared = prepare(ctx, typed);
  if (prepared === undefined) return;
  const { shown } = prepared;
  const spans = exSpans(ctx, command, ".");
  ctx.shell.run([requestOf(ctx, prepared)], (c, [result]) => {
    const lines = splitLines(result.output);
    if (lines.length > 0) {
      const last = c.buffer.getLineCount();
      for (const span of spans) {
        const line = Math.min(span.end, last);
        insertLines(c, line + 1, lines);
      }
      c.placeCursors(
        spans.map((span, i) =>
          onLine(Math.min(span.end, last) + (i + 1) * lines.length),
        ),
        primarySpan(c, spans),
      );
    }
    if (result.code !== 0) c.output(report(shown, result), ":!");
  });
}

/** `:[range]w !cmd`: the lines of the range (the whole buffer by default) to its input. */
export function writeToShell(
  ctx: ExContext,
  command: ExCommand,
  typed: string,
): void {
  const prepared = prepare(ctx, typed);
  if (prepared === undefined) return;
  const input = exSpans(ctx, command, "%")
    .map((span) => textOf(ctx, span))
    .join("");
  runAndReport(ctx, prepared, input);
}
