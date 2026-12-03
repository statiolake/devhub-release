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
 * folder, `~`, `%` and `#` with modifiers. `container:/etc/hosts` is a
 * **container file** (CW6, `container-workspaces.md` "Path mapping"): `:e`,
 * `:sp`, `:tabe` open one, and its buffer's own `:w` writes it; `:r`,
 * `:sav` and `:w {file}` take machine files alone (a container file's
 * buffer may be written to one), and say so. `:w !cmd`, `:r !cmd` and `:r!`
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
  CONTAINER_PREFIX,
  bufferName,
  bufferOf,
  currentWindow,
  normalisePath,
  ok,
  type BufferEntry,
  type Effect,
  type Session,
} from "../../../session/model";
import { openPath } from "../../../session/open";
import { MODIFIABLE_OFF, type ExCommand, type ExContext } from "../../context";
import { expandFileName, machineHome, type NameEnv } from "../../fileNames";
import { defineAction, defineEx } from "../../registry";
import { exSpans } from "../dispatch";
import {
  readFromShell,
  readShellCommand,
  refuseMachine,
  writeShellCommand,
  writeToShell,
} from "./shell";

/** The names a command's argument can refer to (`%` of a container file is `container:/…`). */
function nameEnv(ctx: ExContext): NameEnv {
  const state = ctx.session.state;
  const win = currentWindow(state);
  const pathOf = (n: number): string | undefined => {
    const entry = state.buffers.get(n);
    if (entry?.path === undefined) return undefined;
    return entry.on === "toolchain" ? bufferName(state, entry) : entry.path;
  };
  return {
    root: state.root,
    home: ctx.get(machineHome),
    current: pathOf(win.buffer),
    alternate: win.alternate === undefined ? undefined : pathOf(win.alternate),
    ofBuffer: pathOf,
  };
}

/** A file a command names: an absolute path on the machine, or with `on` in the container. */
export interface NamedFile {
  readonly path: string;
  readonly on?: "toolchain";
}

/** The file `arg` names, or the command fails. */
function fileFor(ctx: ExContext, arg: string): NamedFile | undefined {
  const env = nameEnv(ctx);
  const expanded = expandFileName(arg.trim(), env);
  if ("error" in expanded) {
    ctx.error(expanded.error);
    return undefined;
  }
  const text = expanded.text;
  if (text === "") {
    ctx.error("E32: No file name");
    return undefined;
  }
  if (!text.startsWith(CONTAINER_PREFIX))
    return { path: normalisePath(env.root, text) };
  const inside = text.slice(CONTAINER_PREFIX.length);
  if (!inside.startsWith("/")) {
    ctx.error(`E: a container file is named by its absolute path: ${text}`);
    return undefined;
  }
  return { path: normalisePath("/", inside), on: "toolchain" };
}

/** The machine file `arg` names; a container file fails the command (`:r`, `:sav`, `:w {file}`). */
function pathFor(
  ctx: ExContext,
  arg: string,
  command: string,
): string | undefined {
  const file = fileFor(ctx, arg);
  if (file?.on === "toolchain") {
    ctx.error(`E: ${command} takes a file on the machine, not ${arg.trim()}`);
    return undefined;
  }
  return file?.path;
}

/** `entry` is the file `file` names. */
function isFileOf(entry: BufferEntry, file: NamedFile): boolean {
  return (
    entry.kind === "file" && entry.path === file.path && entry.on === file.on
  );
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
 * `%`, `#` and `~` expanded: its absolute path, a container file's with
 * `on`, or the command fails (a `++opt`, E32, E499, E194).
 */
export function fileArgument(
  ctx: ExContext,
  arg: string,
): NamedFile | undefined {
  if (badArgument(ctx, arg)) return undefined;
  return fileFor(ctx, arg);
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
  const container = entry.on === "toolchain";
  let path: string | undefined;
  let toOwn: boolean;
  if (typed === "") {
    if (own === undefined) {
      ctx.error("E32: No file name");
      return;
    }
    path = own;
    toOwn = true;
  } else {
    const file = fileFor(ctx, typed);
    if (file === undefined) return;
    toOwn = isFileOf(entry, file);
    if (file.on === "toolchain" && !toOwn) {
      ctx.error(`E: :w takes a file on the machine, not ${typed}`);
      return;
    }
    path = file.path;
  }
  const spans = command.spans;
  const last = ctx.buffer.getLineCount();
  const partial =
    spans !== undefined &&
    !(spans.length === 1 && spans[0].start <= 1 && spans[0].end >= last);
  if (toOwn && container && (partial || append)) {
    ctx.error("E: a container file is written whole, by :w");
    return;
  }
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
    const path = pathFor(ctx, arg, ":sav");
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
      const here = bufferOf(state, ctx.buffer.id);
      path = here.path;
      if (path === undefined) {
        ctx.error("E32: No file name");
        return;
      }
      if (here.on === "toolchain") {
        ctx.error(
          `E: :r takes a file on the machine, not ${bufferName(state, here)}`,
        );
        return;
      }
    } else {
      path = pathFor(ctx, arg, ":r");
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
    const file = fileFor(ctx, arg);
    if (file === undefined) return;
    if (isFileOf(bufferOf(state, ctx.buffer.id), file)) {
      reedit(ctx, command, state);
      return;
    }
    // A jump (Vim's setpcmark): `CTRL-O` comes back.
    ctx.markJump();
    ctx.session.apply(openPath(state, file));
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
