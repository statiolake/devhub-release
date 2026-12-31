/**
 * The shell (`docs/editor.md` "Files on the Workspace's machine", Shell
 * commands): `:!cmd`, `:{range}!cmd` (a filter), `:r !cmd` and `:[range]w
 * !cmd`, run through `ctx.shell` (`ExShell`).
 *
 * A filter's output replaces its lines only when the command exits with 0 (Vim
 * replaces them with its error text as well; here that goes to the `:!` output
 * buffer and the command fails). It is one process per span (N cursors:
 * `:.!cmd` filters each cursor's line), all applied together; `:r !cmd` and `:w
 * !cmd` are one process for all of them.
 *
 * `:r` and `:w` themselves are `ex/commands/files.ts`'s.
 */

import { ok, refused, type Result } from "../../../../model/result";
import { withoutIndent } from "../../text";
import { programEnded, succeeded } from "../../../../model/endedWords";
import type { LineSpan } from "../../lineSpans";
import type { ShellRequest, ShellResult } from "../../../../model/shellRequest";
import { type EditorError, vimError } from "../../../../model/vimErrors";
import type { CommandContext, ExCommand, ExContext } from "../../context";
import { shellPathVariable } from "../../../../model/shellPaths";
import { readableShellWord } from "../../../../model/shellQuote";
import { defineEx, defineState } from "../../registry";
import { nameAt } from "../../fileNames";
import { splitLines } from "../../../../model/lineDiff";
import { toLineOf } from "../../change";
import {
  MACHINE_SHELL_ONLY,
  exSpans,
  ontoInserted,
  primarySpan,
} from "../dispatch";
import { insertLines, linesBetween, replaceLines } from "../../targets";

/** `:machine` before a command that is not a shell command: said, and `true`. */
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
 * The first step: `!` is the previous command, `\!` a `!`. `%` and `\%` are
 * left for `expandShellPercent`.
 */
export function expandShellBang(
  cmd: string,
  previous: string | undefined,
): Result<string, EditorError> {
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
        return refused(vimError.noPreviousShellCommand);
      out += previous;
      continue;
    }
    out += c;
  }
  return ok(out);
}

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
 * The second step: `%` with Vim's modifiers (`fileNames.ts` `nameAt`), and `\%`
 * a `%`. A relative name that starts with `-` is given as `./-…`, so that no
 * program takes it for an option.
 */
export function expandShellPercent(
  cmd: string,
  file: { readonly cwd: string; readonly current?: string },
): Result<Expanded, EditorError> {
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
      return refused(vimError.namelessFile);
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
  return ok({ cmd: out, shown, ...(paths.length === 0 ? {} : { paths }) });
}

/** `!` and `%` expanded (and remembered for `!`), or an error said. */
function prepare(ctx: ExContext, typed: string): Expanded | undefined {
  const banged = expandShellBang(typed, ctx.get(lastShell));
  if (banged.kind === "refused") {
    ctx.error(banged.refusal);
    return undefined;
  }
  const expanded = expandShellPercent(banged.value, {
    cwd: ctx.shell.cwd,
    current: ctx.shell.file,
  });
  if (expanded.kind === "refused") {
    ctx.error(expanded.refusal);
    return undefined;
  }
  ctx.set(lastShell, banged.value);
  return expanded.value;
}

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

/** Each line ended by the buffer's line break. */
function textOf(ctx: CommandContext, span: LineSpan): string {
  const eol = ctx.buffer.getEOL();
  return linesBetween(ctx.buffer, span)
    .map((line) => line + eol)
    .join("");
}

function report(command: string, result: ShellResult): string {
  const lines = [`:!${command}`, ...splitLines(result.output)];
  if (!succeeded(result)) {
    lines.push(programEnded("シェル", result));
  }
  return lines.join("\n");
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
      const failed = results.find((r) => !succeeded(r));
      if (failed) {
        c.output(report(shown, failed), ":!");
        c.fail();
        return;
      }
      const edits = spans.map((span, i) =>
        replaceLines(c, span, splitLines(results[i].output)),
      );
      c.placeCursors(
        edits.map((edit) => toLineOf(edit)),
        primarySpan(c, spans),
      );
    },
  );
}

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

/** `undefined` when it reads a file. */
export function readShellCommand(command: ExCommand): string | undefined {
  if (command.bang) return command.args;
  return command.args.startsWith("!")
    ? withoutIndent(command.args.slice(1))
    : undefined;
}

/**
 * `undefined` when it writes a file (`:w! file` is a forced write: only a `!`
 * after a blank is a pipe).
 */
export function writeShellCommand(command: ExCommand): string | undefined {
  return command.bang ? undefined : readShellCommand(command);
}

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
      const edits = spans.map(({ end }) => insertLines(c, end + 1, lines));
      ontoInserted(c, spans, edits);
    }
    if (!succeeded(result)) c.output(report(shown, result), ":!");
  });
}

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
