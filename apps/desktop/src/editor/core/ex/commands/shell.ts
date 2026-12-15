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
 *   previous command (`:!!`, E34 without one), `%` the file (with `:p :h :t
 *   :r :e`, E499 without one), `\!` and `\%` themselves.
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
 * `:r` and `:w` themselves are E3's (`ex/commands/files.ts`), which calls
 * `readShellCommand` / `readFromShell` and `writeShellCommand` /
 * `writeToShell` when its argument is a command.
 */

import type {
  AfterEdits,
  CommandContext,
  ExCommand,
  ExContext,
  Place,
  Placement,
  ShellPath,
  ShellRequest,
} from "../../context";
import { defineEx, defineState } from "../../registry";
import { exSpans, type Span } from "../dispatch";

const MACHINE_SHELL_ONLY = "E: :machine はシェルコマンドだけを受け付けます";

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
): { readonly cmd: string } | { readonly error: string } {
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
        return { error: "E34: 以前のシェルコマンドがありません" };
      out += previous;
      continue;
    }
    out += c;
  }
  return { cmd: out };
}

function dirname(path: string): string {
  const trimmed = path.length > 1 ? path.replace(/\/+$/u, "") : path;
  const slash = trimmed.lastIndexOf("/");
  if (slash < 0) return ".";
  return slash === 0 ? "/" : trimmed.slice(0, slash);
}

function basename(path: string): string {
  const trimmed = path.length > 1 ? path.replace(/\/+$/u, "") : path;
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

/**
 * Vim's file name modifiers (`:help filename-modifiers`) `:h :t :r :e` on a
 * path, in the order given (`":h:t"`); `:p` only says the path is absolute
 * already, which it is here.
 */
export function applyFileModifiers(path: string, mods: string): string {
  let p = path;
  for (const m of mods.split(":").slice(1)) {
    switch (m) {
      case "h":
        p = dirname(p);
        break;
      case "t":
        p = basename(p);
        break;
      case "r": {
        const tail = basename(p);
        const dot = tail.lastIndexOf(".");
        p = dot > 0 ? p.slice(0, p.length - (tail.length - dot)) : p;
        break;
      }
      case "e": {
        const tail = basename(p);
        const dot = tail.lastIndexOf(".");
        p = dot > 0 ? tail.slice(dot + 1) : "";
        break;
      }
      default:
        break;
    }
  }
  return p;
}

/**
 * The second step: `%` is the current file (`current`, absolute), relative
 * to `cwd` when it is under it, with Vim's `:p :h :t :r :e`; `\%` a `%`.
 * E499 when there is no file name.
 */
export function expandShellPercent(
  cmd: string,
  file: { readonly cwd: string; readonly current?: string },
):
  | { readonly cmd: string; readonly paths?: readonly ShellPath[] }
  | { readonly error: string } {
  let out = "";
  const paths: ShellPath[] = [];
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "\\" && cmd[i + 1] === "%") {
      out += "%";
      i++;
      continue;
    }
    if (c === "%") {
      const mods = /^(?::[phtre])*/u.exec(cmd.slice(i + 1))?.[0] ?? "";
      if (file.current === undefined) {
        return {
          error:
            "E499: 名前のないファイルでは '%' や '#' を :p:h なしで使えません",
        };
      }
      let path = applyFileModifiers(file.current, mods.replace(/:p/gu, ""));
      const cwd = file.cwd.replace(/\/+$/u, "");
      if (!mods.includes(":p") && path.startsWith("/")) {
        path =
          path === cwd
            ? "."
            : path.startsWith(`${cwd}/`)
              ? path.slice(cwd.length + 1)
              : path;
      }
      // An absolute path is the machine's; the toolchain names it its own way.
      if (path.startsWith("/"))
        paths.push({ start: out.length, end: out.length + path.length });
      out += path;
      i += mods.length;
      continue;
    }
    out += c;
  }
  return paths.length === 0 ? { cmd: out } : { cmd: out, paths };
}

/** The command to run, `!` and `%` expanded (and remembered for `!`), or an error said. */
function prepare(ctx: ExContext, typed: string): Prepared | undefined {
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

/** What `prepare` made: the command and where `%` put the machine's absolute paths in it. */
interface Prepared {
  readonly cmd: string;
  readonly paths?: readonly ShellPath[];
}

/** The request for `prepared`, `:machine`'s and with `stdin`. */
function requestOf(
  ctx: ExContext,
  prepared: Prepared,
  stdin?: string,
): ShellRequest {
  return {
    command: prepared.cmd,
    ...(stdin === undefined ? {} : { stdin }),
    ...(ctx.command.machine === true ? { machine: true as const } : {}),
    ...(prepared.paths === undefined ? {} : { paths: prepared.paths }),
  };
}

// ---- text ---------------------------------------------------------------------------

/** The lines of a command's output: no line for none, and a last line break ends a line. */
function linesOf(output: string): string[] {
  if (output === "") return [];
  const body = output.endsWith("\n") ? output.slice(0, -1) : output;
  return body.split(/\r?\n/u);
}

/** The text of `span`'s lines, each ended by the buffer's line break. */
function textOf(ctx: CommandContext, span: Span): string {
  const eol = ctx.buffer.getEOL();
  let out = "";
  for (let n = span.start; n <= span.end; n++)
    out += ctx.buffer.getLineContent(n) + eol;
  return out;
}

/** The output buffer's text: the command, what it printed, how it ended. */
function report(command: string, result: ShellResultLike): string {
  const lines = [`:!${command}`, ...linesOf(result.output)];
  if (result.code !== 0) {
    lines.push(
      result.code === null
        ? `シェルが ${result.signal ?? "シグナル"} で終了しました`
        : `シェルが ${result.code} を返しました`,
    );
  }
  return lines.join("\n");
}

interface ShellResultLike {
  readonly output: string;
  readonly code: number | null;
  readonly signal: string | null;
}

/** The first non-blank column of a line (the line's end when it has none). */
function firstNonBlank(line: string): number {
  const i = line.search(/\S/u);
  return (i < 0 ? Math.max(line.length - 1, 0) : i) + 1;
}

/** A cursor on a line of the text after the change, at its first non-blank. */
function onLine(line: number): Placement {
  return (after: AfterEdits): Place => {
    const n = Math.min(Math.max(line, 1), after.buffer.getLineCount());
    return {
      lineNumber: n,
      column: firstNonBlank(after.buffer.getLineContent(n)),
    };
  };
}

// ---- the commands -------------------------------------------------------------------

/** Replace `span`'s lines (and their line breaks) by `lines`. */
function replaceSpan(ctx: ExContext, span: Span, lines: readonly string[]) {
  const eol = ctx.buffer.getEOL();
  const last = ctx.buffer.getLineCount();
  if (span.end < last) {
    ctx.edit(
      {
        startLineNumber: span.start,
        startColumn: 1,
        endLineNumber: span.end + 1,
        endColumn: 1,
      },
      lines.map((l) => l + eol).join(""),
    );
    return;
  }
  if (span.start > 1) {
    ctx.edit(
      {
        startLineNumber: span.start - 1,
        startColumn: ctx.buffer.getLineMaxColumn(span.start - 1),
        endLineNumber: span.end,
        endColumn: ctx.buffer.getLineMaxColumn(span.end),
      },
      lines.map((l) => eol + l).join(""),
    );
    return;
  }
  ctx.edit(
    {
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: span.end,
      endColumn: ctx.buffer.getLineMaxColumn(span.end),
    },
    lines.join(eol),
  );
}

/** Which span the primary cursor is in (the first when none). */
function primarySpan(ctx: CommandContext, spans: readonly Span[]): number {
  const line = ctx.cursors.cursors[ctx.cursors.primary].head.lineNumber;
  const i = spans.findIndex((s) => s.start <= line && line <= s.end);
  return i < 0 ? 0 : i;
}

function filter(
  ctx: ExContext,
  spans: readonly Span[],
  prepared: Prepared,
): void {
  const cmd = prepared.cmd;
  ctx.shell.run(
    spans.map((span) => requestOf(ctx, prepared, textOf(ctx, span))),
    (c, results) => {
      const failed = results.find((r) => r.code !== 0);
      if (failed) {
        c.output(report(cmd, failed), ":!");
        c.fail();
        return;
      }
      spans.forEach((span, i) => {
        replaceSpan(c, span, linesOf(results[i].output));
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
  spans: readonly Span[],
  results: readonly ShellResultLike[],
  i: number,
): number {
  let moved = 0;
  for (let j = 0; j < i; j++) {
    moved +=
      linesOf(results[j].output).length - (spans[j].end - spans[j].start + 1);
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
  run(ctx, command) {
    const prepared = prepare(ctx, command.args);
    if (prepared === undefined) return;
    if (command.spans !== undefined) {
      filter(ctx, command.spans, prepared);
      return;
    }
    const cmd = prepared.cmd;
    ctx.shell.run([requestOf(ctx, prepared)], (c, [result]) => {
      c.output(report(cmd, result), ":!");
    });
  },
});

// ---- for E3's `:r` and `:w` -------------------------------------------------------------

/**
 * The shell command `:r!cmd` or `:r !cmd` reads, or `undefined` when it
 * reads a file (E3's).
 */
export function readShellCommand(command: ExCommand): string | undefined {
  if (command.bang) return command.args;
  return command.args.startsWith("!")
    ? command.args.slice(1).trimStart()
    : undefined;
}

/**
 * The shell command `:w !cmd` pipes to, or `undefined` when it writes a
 * file (`:w! file` is a forced write: only a `!` after a blank is a pipe).
 */
export function writeShellCommand(command: ExCommand): string | undefined {
  if (command.bang) return undefined;
  return command.args.startsWith("!")
    ? command.args.slice(1).trimStart()
    : undefined;
}

/** `:r !cmd`: its output below the last line of each span (the cursor's line by default). */
export function readFromShell(
  ctx: ExContext,
  command: ExCommand,
  typed: string,
): void {
  const prepared = prepare(ctx, typed);
  if (prepared === undefined) return;
  const cmd = prepared.cmd;
  const spans = exSpans(ctx, command, ".");
  ctx.shell.run([requestOf(ctx, prepared)], (c, [result]) => {
    const lines = linesOf(result.output);
    if (lines.length > 0) {
      const eol = c.buffer.getEOL();
      const last = c.buffer.getLineCount();
      for (const span of spans) {
        const line = Math.min(span.end, last);
        if (line < last) {
          c.edit(
            {
              startLineNumber: line + 1,
              startColumn: 1,
              endLineNumber: line + 1,
              endColumn: 1,
            },
            lines.map((l) => l + eol).join(""),
          );
        } else {
          const at = c.buffer.getLineMaxColumn(last);
          c.edit(
            {
              startLineNumber: last,
              startColumn: at,
              endLineNumber: last,
              endColumn: at,
            },
            lines.map((l) => eol + l).join(""),
          );
        }
      }
      c.placeCursors(
        spans.map((span, i) =>
          onLine(Math.min(span.end, last) + 1 + i * lines.length),
        ),
        primarySpan(c, spans),
      );
    }
    if (result.code !== 0) c.output(report(cmd, result), ":!");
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
  const cmd = prepared.cmd;
  const input = exSpans(ctx, command, "%")
    .map((span) => textOf(ctx, span))
    .join("");
  ctx.shell.run([requestOf(ctx, prepared, input)], (c, [result]) => {
    c.output(report(cmd, result), ":!");
  });
}
