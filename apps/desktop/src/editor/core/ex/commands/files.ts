/**
 * Ex commands on files (`docs/editor.md` "Files on the Workspace's
 * machine"): `:w[!] [file]`, `:w >> [file]`, `:[range]w`, `:up`, `:wa`,
 * `:sav`, `:r`, `:e[!] [file]`, `:ene`, and the normal-mode `ZZ` / `ZQ`.
 *
 * A command does no I/O: it hands the session an effect and the page
 * carries it out (`page/controller.ts`) with main's file calls.
 * `writeBuffer` is `:w` of the buffer's own file, checked against the hash
 * it was read at (E949); `writeFile` writes to any file or appends (E13
 * when the file is there); `readFileInto` is `:r`; `reloadBuffer` is `:e`
 * and `:e!`. What the session can tell at once fails the command here.
 *
 * File names are `core/fileNames.ts`'s: relative to the Workspace's
 * folder, `~`, `%` and `#` with modifiers. `:w !cmd`, `:r !cmd` and `:r!`
 * are E6's (`shell.ts`), which these commands hand over to. `++enc=` and the
 * like are not supported (UTF-8 only, decision 5): E474.
 *
 * `ZZ` is `:x` and `ZQ` is `:q!`, run as ex lines: closing windows and
 * the write-then-quit rules are `ex/commands/windows.ts`'s (E4).
 */

import {
  bufferForPath,
  addUntitled,
  editBuffer,
} from "../../../session/buffers";
import {
  bufferOf,
  currentWindow,
  ok,
  type Effect,
  type Session,
} from "../../../session/model";
import { openPath } from "../../../session/open";
import { MODIFIABLE_OFF, type ExCommand, type ExContext } from "../../context";
import { machineHome, resolveFileName, type NameEnv } from "../../fileNames";
import { defineAction, defineEx } from "../../registry";
import { exSpans } from "../dispatch";
import {
  readFromShell,
  readShellCommand,
  refuseMachine,
  writeShellCommand,
  writeToShell,
} from "./shell";

/** The names a command's argument can refer to. */
function nameEnv(ctx: ExContext): NameEnv {
  const state = ctx.session.state;
  const win = currentWindow(state);
  const pathOf = (n: number): string | undefined => state.buffers.get(n)?.path;
  return {
    root: state.root,
    home: ctx.get(machineHome),
    current: pathOf(win.buffer),
    alternate: win.alternate === undefined ? undefined : pathOf(win.alternate),
    ofBuffer: pathOf,
  };
}

/** The absolute path `arg` names, or the command fails. */
function pathFor(ctx: ExContext, arg: string): string | undefined {
  const named = resolveFileName(arg, nameEnv(ctx));
  if ("error" in named) {
    ctx.error(named.error);
    return undefined;
  }
  return named.text;
}

/** A `++opt` word a file argument may not start with here. */
function badArgument(ctx: ExContext, arg: string): boolean {
  if (arg.startsWith("++")) {
    ctx.error(`E474: Invalid argument: ${arg.split(/\s/u)[0]} (UTF-8 only)`);
    return true;
  }
  return false;
}

/**
 * The file another command names (`:sp {file}`, `:tabe {file}`), with
 * `%`, `#` and `~` expanded: its absolute path, or the command fails (a
 * `++opt`, E32, E499, E194).
 */
export function fileArgument(ctx: ExContext, arg: string): string | undefined {
  if (badArgument(ctx, arg)) return undefined;
  return pathFor(ctx, arg);
}

/** `:w`, `:up`: write the buffer, or a part of it, to its file or another. */
function write(ctx: ExContext, command: ExCommand): void {
  const state = ctx.session.state;
  const entry = bufferOf(state, ctx.buffer.id);
  const shell = writeShellCommand(command);
  if (shell !== undefined) {
    writeToShell(ctx, command, shell);
    return;
  }
  if (refuseMachine(ctx, command)) return;
  const arg = command.args.trim();
  if (badArgument(ctx, arg)) return;
  const append = arg.startsWith(">>");
  const typed = (append ? arg.slice(2) : arg).trim();
  const own = entry.kind === "file" ? entry.path : undefined;
  let path: string | undefined;
  if (typed === "") {
    if (own === undefined) {
      ctx.error("E32: No file name");
      return;
    }
    path = own;
  } else {
    path = pathFor(ctx, typed);
    if (path === undefined) return;
  }
  const spans = command.spans;
  const last = ctx.buffer.getLineCount();
  const partial =
    spans !== undefined &&
    !(spans.length === 1 && spans[0].start <= 1 && spans[0].end >= last);
  const toOwn = path === own;
  if (toOwn && partial && !append && !command.bang) {
    ctx.error("E140: Use ! to write partial buffer");
    return;
  }
  if (toOwn && entry.readOnly === true && !command.bang) {
    ctx.error("E45: 'readonly' option is set (add ! to override)");
    return;
  }
  if (toOwn && !append && !partial) {
    ctx.session.apply(
      ok(state, [
        { type: "writeBuffer", buffer: entry.number, force: command.bang },
      ]),
    );
    return;
  }
  const rename = !append && !partial && !toOwn && entry.kind === "untitled";
  ctx.session.apply(
    ok(state, [
      {
        type: "writeFile",
        buffer: entry.number,
        path,
        ...(partial ? { spans } : {}),
        append,
        force: command.bang,
        rename,
      },
    ]),
  );
}

/** `:w[!] [file]`, `:w >> [file]`, `:[range]w[!] [file]`. */
export const writeCommand = defineEx({
  name: "write",
  abbrev: "w",
  range: true,
  bang: true,
  machine: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => {
    write(ctx, command);
  },
});

/** `:up[date][!] [file]`: write when the buffer is modified. */
export const update = defineEx({
  name: "update",
  abbrev: "up",
  range: true,
  bang: true,
  bar: true,
  args: "raw",
  complete: "file",
  run(ctx, command) {
    const entry = bufferOf(ctx.session.state, ctx.buffer.id);
    if (!entry.modified) return;
    write(ctx, command);
  },
});

/** `:wa[ll][!]`: write every modified buffer; an untitled one is E141. */
export const writeAll = defineEx({
  name: "wall",
  abbrev: "wa",
  bang: true,
  bar: true,
  args: "none",
  run(ctx, command) {
    const state = ctx.session.state;
    const effects: Effect[] = [];
    let error: string | undefined;
    for (const entry of state.buffers.values()) {
      if (!entry.modified) continue;
      if (entry.kind !== "file" || entry.path === undefined) {
        error ??= `E141: No file name for buffer ${String(entry.number)}`;
      } else if (entry.readOnly === true && !command.bang) {
        error ??= "E45: 'readonly' option is set (add ! to override)";
      } else {
        effects.push({
          type: "writeBuffer",
          buffer: entry.number,
          force: command.bang,
        });
      }
    }
    ctx.session.apply(ok(state, effects));
    if (error !== undefined) ctx.error(error);
  },
});

/** `:sav[eas][!] {file}`: write the buffer to {file}, which it becomes. */
export const saveAs = defineEx({
  name: "saveas",
  abbrev: "sav",
  bang: true,
  bar: true,
  args: "required",
  complete: "file",
  run(ctx, command) {
    const state = ctx.session.state;
    const arg = command.args.trim();
    if (badArgument(ctx, arg)) return;
    const path = pathFor(ctx, arg);
    if (path === undefined) return;
    const other = bufferForPath(state, path);
    if (other !== undefined && other !== ctx.buffer.id) {
      ctx.error("E139: File is loaded in another buffer");
      return;
    }
    ctx.session.apply(
      ok(state, [
        {
          type: "writeFile",
          buffer: ctx.buffer.id,
          path,
          append: false,
          force: command.bang,
          rename: true,
        },
      ]),
    );
  },
});

/** `:[line]r[ead] [file]`: the file's lines below the line (`:0r`: above the first). */
export const read = defineEx({
  name: "read",
  abbrev: "r",
  range: true,
  zero: true,
  bang: true,
  machine: true,
  bar: true,
  args: "raw",
  complete: "file",
  run(ctx, command) {
    if (!ctx.modifiable) {
      ctx.error(MODIFIABLE_OFF);
      return;
    }
    const state = ctx.session.state;
    const arg = command.args.trim();
    const shell = readShellCommand(command);
    if (shell !== undefined) {
      readFromShell(ctx, command, shell);
      return;
    }
    if (refuseMachine(ctx, command)) return;
    if (badArgument(ctx, arg)) return;
    let path: string | undefined;
    if (arg === "") {
      path = bufferOf(state, ctx.buffer.id).path;
      if (path === undefined) {
        ctx.error("E32: No file name");
        return;
      }
    } else {
      path = pathFor(ctx, arg);
      if (path === undefined) return;
    }
    const after = exSpans(ctx, command, ".").map((span) => span.end);
    ctx.session.apply(
      ok(state, [{ type: "readFileInto", buffer: ctx.buffer.id, path, after }]),
    );
  },
});

/** `:e[!]` re-edits the buffer's file (E37 for a modified one without `!`). */
function reedit(ctx: ExContext, command: ExCommand, state: Session): void {
  const entry = bufferOf(state, ctx.buffer.id);
  if (entry.kind !== "file" || entry.path === undefined) {
    ctx.error("E32: No file name");
    return;
  }
  if (entry.modified && !command.bang) {
    ctx.error("E37: No write since last change (add ! to override)");
    return;
  }
  ctx.session.apply(
    ok(state, [{ type: "reloadBuffer", buffer: entry.number }]),
  );
}

/**
 * `:e[!] [file]`: edit {file} in the window (a buffer that is hidden keeps
 * its changes: 'hidden', so no E37), or the file again.
 */
export const edit = defineEx({
  name: "edit",
  abbrev: "e",
  bang: true,
  bar: true,
  args: "raw",
  complete: "file",
  run(ctx, command) {
    const state = ctx.session.state;
    const arg = command.args.trim();
    if (arg === "") {
      reedit(ctx, command, state);
      return;
    }
    if (badArgument(ctx, arg)) return;
    const path = pathFor(ctx, arg);
    if (path === undefined) return;
    if (path === bufferOf(state, ctx.buffer.id).path) {
      reedit(ctx, command, state);
      return;
    }
    // A jump (Vim's setpcmark): `CTRL-O` comes back.
    ctx.markJump();
    ctx.session.apply(openPath(state, { path }));
  },
});

/** `:ene[w][!]`: edit a new empty buffer (the current one, when it is that already). */
export const enew = defineEx({
  name: "enew",
  abbrev: "ene",
  bang: true,
  bar: true,
  args: "none",
  run(ctx) {
    const state = ctx.session.state;
    const here = bufferOf(state, ctx.buffer.id);
    if (here.kind === "untitled" && !here.modified) return;
    const added = addUntitled(state);
    ctx.session.apply(editBuffer(added.session, { buffer: added.buffer }));
  },
});

/** `ZZ`: `:x`. */
export const writeQuit = defineAction({
  id: "writeQuit",
  keys: ["ZZ"],
  run(ctx) {
    if (!ctx.runEx("x")) ctx.fail();
  },
});

/** `ZQ`: `:q!`. */
export const quitDiscard = defineAction({
  id: "quitDiscard",
  keys: ["ZQ"],
  run(ctx) {
    if (!ctx.runEx("q!")) ctx.fail();
  },
});
