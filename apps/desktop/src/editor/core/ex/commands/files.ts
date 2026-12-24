/**
 * Ex commands on files (`docs/editor.md` "Files on the Workspace's
 * machine"): `:w[!] [file]`, `:w >> [file]`, `:[range]w`, `:up`, `:wa`,
 * `:sav`, `:r`, `:e[!] [file]`, `:ene`, and the normal-mode `ZZ` / `ZQ`.
 *
 * A command does no I/O: it hands the session an effect and the page
 * carries it out (`page/bufferFiles.ts`) with main's file calls.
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
 * are `shell.ts`'s, which these commands hand over to. Vim's `++enc=`
 * and the like are not taken (E474): a file is read in the encoding it is
 * found in, `:reopen {encoding}` reads it again in another, and
 * `:set editor.encoding {encoding}` is what it is next written in.
 *
 * `ZZ` is `:x` and `ZQ` is `:q!`, run as ex lines: closing windows and
 * the write-then-quit rules are `ex/commands/windows.ts`'s.
 */

import { partOf } from "../../lineSpans";
import { normalisePath } from "../../../../model/pathNames";
import { vimError } from "../../../../model/vimErrors";
import {
  machineFile,
  sameFile,
  type FileRef,
} from "../../../../model/workspaceFile";
import {
  bufferOfFile,
  hadByAnother,
  addUntitled,
  editBuffer,
  writeOwnFile,
} from "../../../session/buffers";
import { readFileName } from "../../../../model/editorSession";
import {
  bufferName,
  bufferOf,
  currentWindow,
  failedUnsaved,
  namedInCommand,
  ok,
  type SessionEffect,
  type Session,
  isModified,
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
  const pathOf = (n: number) => namedInCommand(state, n);
  return {
    root: state.root,
    home: ctx.get(machineHome),
    current: pathOf(win.buffer),
    alternate: win.alternate === undefined ? undefined : pathOf(win.alternate),
    ofBuffer: pathOf,
  };
}

/** The file `arg` names, or the command fails. */
function fileFor(ctx: ExContext, arg: string): FileRef | undefined {
  const env = nameEnv(ctx);
  const expanded = expandFileName(arg.trim(), env);
  if ("error" in expanded) {
    ctx.error(expanded.error);
    return undefined;
  }
  const text = expanded.text;
  if (text === "") {
    ctx.error(vimError.noFileName);
    return undefined;
  }
  const { on, path } = readFileName(text);
  if (on === "machine") return machineFile(normalisePath(env.root, path));
  if (!path.startsWith("/")) {
    ctx.error(`E: コンテナ内のファイルは絶対パスで指定します: ${text}`);
    return undefined;
  }
  return { on, path: normalisePath("/", path) };
}

/** The machine file `arg` names; a container file fails the command (`:r`, `:sav`, `:w {file}`). */
function pathFor(
  ctx: ExContext,
  arg: string,
  command: string,
): string | undefined {
  const file = fileFor(ctx, arg);
  if (file?.on === "toolchain") {
    ctx.error(machineFilesOnly(command, arg.trim()));
    return undefined;
  }
  return file?.path;
}

/** `hadByAnother`, which fails the command (E139). */
function refuseAnothers(
  ctx: ExContext,
  path: string,
  become: boolean,
): boolean {
  if (!hadByAnother(ctx.session.state, ctx.buffer.id, path, become))
    return false;
  ctx.error(vimError.openInAnother);
  return true;
}

/** A `++opt` word a file argument may not start with here. */
function badArgument(ctx: ExContext, arg: string): boolean {
  if (arg.startsWith("++")) {
    ctx.error(
      vimError.argument(
        `${arg.split(/\s/u)[0]} (エンコーディングは :reopen と editor.encoding で)`,
      ),
    );
    return true;
  }
  return false;
}

/** What `command` says of a file that is not on the machine (a container's, a commit's). */
function machineFilesOnly(command: string, name: string): string {
  return `E: ${command} はマシン上のファイルを受け付けます。${name} ではありません`;
}

/**
 * The file another command names (`:sp {file}`, `:tabe {file}`), with
 * `%`, `#` and `~` expanded: or the command fails (a `++opt`, E32, E499, E194).
 */
export function fileArgument(ctx: ExContext, arg: string): FileRef | undefined {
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
  const own = entry.file;
  const container = own?.on === "toolchain";
  let path: string;
  let toOwn: boolean;
  if (typed === "") {
    if (own === undefined) {
      ctx.error(vimError.noFileName);
      return;
    }
    path = own.path;
    toOwn = true;
  } else {
    const file = fileFor(ctx, typed);
    if (file === undefined) return;
    toOwn = bufferOfFile(state, file) === entry.number;
    if (file.on === "toolchain" && !toOwn) {
      ctx.error(machineFilesOnly(":w", typed));
      return;
    }
    path = file.path;
  }
  const { spans } = command;
  const partial = partOf(spans, ctx.buffer.getLineCount()) !== undefined;
  if (toOwn && container && (partial || append)) {
    ctx.error("E: コンテナ内のファイルは :w で全体を書き込みます");
    return;
  }
  if (toOwn && partial && !append && !command.bang) {
    ctx.error("E140: バッファの一部を書き込むには ! を付けてください");
    return;
  }
  if (toOwn && entry.readOnly === true && !command.bang) {
    ctx.error(vimError.readOnly);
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
  if (refuseAnothers(ctx, path, rename)) return;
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
  abbreviation: "w",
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
  abbreviation: "up",
  range: true,
  bang: true,
  bar: true,
  args: "raw",
  complete: "file",
  run(ctx, command) {
    const entry = bufferOf(ctx.session.state, ctx.buffer.id);
    if (!isModified(entry)) return;
    write(ctx, command);
  },
});

/** `:wa[ll][!]`: write every modified buffer; an untitled one is E141. */
export const writeAll = defineEx({
  name: "wall",
  title: "変更のあるバッファをすべて書き込む",
  english: "Write every changed buffer",
  abbreviation: "wa",
  bang: true,
  bar: true,
  args: "none",
  run(ctx, command) {
    const state = ctx.session.state;
    const effects: SessionEffect[] = [];
    let error: string | undefined;
    for (const entry of state.buffers.values()) {
      if (!isModified(entry)) continue;
      const step = writeOwnFile(state, entry.number, command.bang);
      error ??= step.error;
      effects.push(...step.effects);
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
  abbreviation: "sav",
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
    if (refuseAnothers(ctx, path, true)) return;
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
  abbreviation: "r",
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
      if (here.file === undefined) {
        ctx.error(vimError.noFileName);
        return;
      }
      if (here.file.on === "toolchain") {
        ctx.error(machineFilesOnly(":r", bufferName(state, here)));
        return;
      }
      path = here.file.path;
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
  if (entry.file === undefined) {
    ctx.error(vimError.noFileName);
    return;
  }
  if (isModified(entry) && !command.bang) {
    ctx.session.apply(failedUnsaved(state, entry.number));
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
  abbreviation: "e",
  bang: true,
  apart: true,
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
    if (sameFile(bufferOf(state, ctx.buffer.id).file, file)) {
      reedit(ctx, command, state);
      return;
    }
    // A jump (Vim's setpcmark): `CTRL-O` comes back.
    ctx.markJump();
    ctx.session.apply(openPath(state, { file }));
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
        vimError.argument(
          `${encoding} (${TEXT_ENCODING_IDS.join("、")} のどれか)`,
        ),
      );
      return;
    }
    const entry = bufferOf(state, ctx.buffer.id);
    if (entry.file === undefined) {
      ctx.error(vimError.noFileName);
      return;
    }
    if (isModified(entry) && !command.bang) {
      ctx.session.apply(failedUnsaved(state, entry.number));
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
  abbreviation: "ene",
  bang: true,
  apart: true,
  bar: true,
  args: "none",
  run(ctx) {
    const state = ctx.session.state;
    const here = bufferOf(state, ctx.buffer.id);
    if (here.kind === "untitled" && !isModified(here)) return;
    const added = addUntitled(state);
    ctx.session.apply(editBuffer(added.session, { buffer: added.buffer }));
  },
});

/** `ZZ`: `:x`. */
export const writeQuit = defineAction({
  id: "writeQuit",
  title: "変更があれば保存してペーンを閉じる",
  english: "Write and Close Window",
  keys: ["ZZ"],
  run(ctx) {
    if (!ctx.runEx("x")) ctx.fail();
  },
});

/** `ZQ`: `:q!`. */
export const quitDiscard = defineAction({
  id: "quitDiscard",
  title: "変更を捨ててペーンを閉じる",
  english: "Close Window Discarding Changes",
  keys: ["ZQ"],
  apart: true,
  run(ctx) {
    if (!ctx.runEx("q!")) ctx.fail();
  },
});
