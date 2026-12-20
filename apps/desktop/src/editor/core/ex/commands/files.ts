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
 * **container file** (`container-workspaces.md` "Path mapping"): `:e`,
 * `:sp`, `:tabe` open one, and its buffer's own `:w` writes it; `:r`,
 * `:sav` and `:w {file}` take machine files alone (a container file's
 * buffer may be written to one), and say so. `:w !cmd`, `:r !cmd` and `:r!`
 * are E6's (`shell.ts`), which these commands hand over to. Vim's `++enc=`
 * and the like are not taken (E474): a file is read in the encoding it is
 * found in, `:reopen {encoding}` reads it again in another, and
 * `:set editor.encoding {encoding}` is what it is next written in.
 *
 * `ZZ` is `:x` and `ZQ` is `:q!`, run as ex lines: closing windows and
 * the write-then-quit rules are `ex/commands/windows.ts`'s (E4).
 */

import {
  bufferForPath,
  addUntitled,
  editBuffer,
} from "../../../session/buffers";
import { CONTAINER_PREFIX } from "../../../../model/editorSession";
import {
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
  isTextEncoding,
  TEXT_ENCODING_IDS,
} from "../../../../model/textEncoding";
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
    ctx.error("E32: ファイル名がありません");
    return undefined;
  }
  if (!text.startsWith(CONTAINER_PREFIX))
    return { path: normalisePath(env.root, text) };
  const inside = text.slice(CONTAINER_PREFIX.length);
  if (!inside.startsWith("/")) {
    ctx.error(`E: コンテナ内のファイルは絶対パスで指定します: ${text}`);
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
    ctx.error(
      `E: ${command} はマシン上のファイルを受け付けます。${arg.trim()} ではありません`,
    );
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
    ctx.error(
      `E474: 引数が正しくありません: ${arg.split(/\s/u)[0]} (エンコーディングは :reopen と editor.encoding で)`,
    );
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
      ctx.error("E32: ファイル名がありません");
      return;
    }
    path = own;
    toOwn = true;
  } else {
    const file = fileFor(ctx, typed);
    if (file === undefined) return;
    toOwn = isFileOf(entry, file);
    if (file.on === "toolchain" && !toOwn) {
      ctx.error(
        `E: :w はマシン上のファイルを受け付けます。${typed} ではありません`,
      );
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
    ctx.error("E: コンテナ内のファイルは :w で全体を書き込みます");
    return;
  }
  if (toOwn && partial && !append && !command.bang) {
    ctx.error("E140: バッファの一部を書き込むには ! を付けてください");
    return;
  }
  if (toOwn && entry.readOnly === true && !command.bang) {
    ctx.error("E45: 読み取り専用です (! を付けると上書きします)");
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
  title: "ファイルに書き込む",
  english: "Write to the file",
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
  title: "変更があればファイルに書き込む",
  english: "Write to the file if changed",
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
  title: "変更のあるバッファをすべて書き込む",
  english: "Write every changed buffer",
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
        error ??= `E141: バッファ ${String(entry.number)} には名前がありません`;
      } else if (entry.readOnly === true && !command.bang) {
        error ??= "E45: 読み取り専用です (! を付けると上書きします)";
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
  title: "別のファイルに書き込み、以後そのファイルを編集する",
  english: "Write to another file and edit it from now on",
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
      ctx.error("E139: 同じファイルがすでに別のバッファで開かれています");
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
  title: "ファイルの内容を行の下に読み込む",
  english: "Read a file's contents below the line",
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
        ctx.error("E32: ファイル名がありません");
        return;
      }
      if (here.on === "toolchain") {
        ctx.error(
          `E: :r はマシン上のファイルを受け付けます。${bufferName(state, here)} ではありません`,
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
    ctx.error("E32: ファイル名がありません");
    return;
  }
  if (entry.modified && !command.bang) {
    ctx.error(
      "E37: 保存していない変更があります (! を付けると変更を破棄します)",
    );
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
  title: "ファイルを開く（名前がなければ読み直す）",
  english: "Open a file (no name: reload)",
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

/**
 * `:reopen[!] {encoding}`: read the buffer's file again in `{encoding}`
 * (`model/textEncoding.ts`), not the one it was found in; a modified
 * buffer only with `!` (E37), its changes one `u` away as with `:e!`. A
 * file not valid in it is refused, and the buffer stays as it was.
 */
export const reopen = defineEx({
  name: "reopen",
  title: "エンコーディングを指定してファイルを読み直す",
  english: "Reopen the file with an encoding",
  bang: true,
  bar: true,
  args: "required",
  complete: "encoding",
  run(ctx, command) {
    const state = ctx.session.state;
    const encoding = command.args.trim();
    if (!isTextEncoding(encoding)) {
      ctx.error(
        `E474: 引数が正しくありません: ${encoding} (${TEXT_ENCODING_IDS.join("、")} のどれか)`,
      );
      return;
    }
    const entry = bufferOf(state, ctx.buffer.id);
    if (entry.kind !== "file" || entry.path === undefined) {
      ctx.error("E32: ファイル名がありません");
      return;
    }
    if (entry.modified && !command.bang) {
      ctx.error(
        "E37: 保存していない変更があります (! を付けると変更を破棄します)",
      );
      return;
    }
    ctx.session.apply(
      ok(state, [{ type: "reloadBuffer", buffer: entry.number, encoding }]),
    );
  },
});

/** `:ene[w][!]`: edit a new empty buffer (the current one, when it is that already). */
export const enew = defineEx({
  name: "enew",
  title: "新しい空のバッファを開く",
  english: "Open a new empty buffer",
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
  title: "変更があれば保存してウィンドウを閉じる",
  english: "Write and Close Window",
  keys: ["ZZ"],
  run(ctx) {
    if (!ctx.runEx("x")) ctx.fail();
  },
});

/** `ZQ`: `:q!`. */
export const quitDiscard = defineAction({
  id: "quitDiscard",
  title: "変更を捨ててウィンドウを閉じる",
  english: "Close Window Discarding Changes",
  keys: ["ZQ"],
  run(ctx) {
    if (!ctx.runEx("q!")) ctx.fail();
  },
});
