/**
 * Ex commands on files (`docs/editor.md` "Files on the Workspace's machine"),
 * and the normal-mode `ZZ` / `ZQ`. A command does no I/O: it hands the session
 * an effect and the page carries it out (`page/bufferFiles.ts`) with main's
 * file calls. What the session can tell at once fails the command here.
 *
 * Of a container file (`container-workspaces.md` "Path mapping") `:e`, `:sp`,
 * `:tabe` open one, and its buffer's own `:w` writes it; `:r`, `:sav` and `:w
 * {file}` take machine files alone, and say so.
 *
 * `:w !cmd`, `:r !cmd` and `:r!` are `shell.ts`'s, which these commands hand
 * over to; closing windows and the write-then-quit rules are
 * `ex/commands/windows.ts`'s.
 */

import { lineWords } from "../../../../model/commandLine";
import { withoutIndent } from "../../text";
import { partOf } from "../../lineSpans";
import {
  errorsTogether,
  vimError,
  uncoded,
  coded,
  type EditorError,
} from "../../../../model/vimErrors";
import { sameFile, type FileRef } from "../../../../model/workspaceFile";
import {
  bufferOfFile,
  hadByAnother,
  addUntitled,
  editBuffer,
  reloadOwnFile,
  writeOwnFile,
} from "../../../session/buffers";
import {
  bufferName,
  bufferOf,
  namesOf,
  ok,
  type SessionEffect,
  type Session,
  isBlankUntitled,
  isModified,
} from "../../../session/model";
import { openPath } from "../../../session/open";
import { type ExCommand, type ExContext } from "../../context";
import { machineHome, resolveFileName, type NameEnv } from "../../fileNames";
import { defineAction, defineEx } from "../../registry";
import { exSpans } from "../dispatch";
import {
  isTextEncoding,
  TEXT_ENCODING_IDS,
  type TextEncoding,
} from "../../../../model/textEncoding";
import {
  readFromShell,
  readShellCommand,
  refuseMachine,
  writeShellCommand,
  writeToShell,
} from "./shell";

function nameEnv(ctx: ExContext): NameEnv {
  return namesOf(ctx.session.state, ctx.get(machineHome));
}

function fileFor(ctx: ExContext, arg: string): FileRef | undefined {
  const file = resolveFileName(arg, nameEnv(ctx));
  if (file.kind === "ok") return file.value;
  ctx.error(file.refusal);
  return undefined;
}

/** A container file fails the command (`:r`, `:sav`, `:w {file}`). */
function pathFor(
  ctx: ExContext,
  arg: string,
  command: string,
): string | undefined {
  const file = fileFor(ctx, arg);
  if (file?.on === "toolchain") {
    ctx.error(machineFilesOnly(command, arg));
    return undefined;
  }
  return file?.path;
}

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

/** Vim's `++enc=` and the like are not taken (`docs/editor.md` "Encodings"). */
function badArgument(ctx: ExContext, arg: string): boolean {
  if (arg.startsWith("++")) {
    ctx.error(
      vimError.argument(
        `${lineWords(arg)[0]} (エンコーディングは :reopen と editor.encoding で)`,
      ),
    );
    return true;
  }
  return false;
}

/** Of a container's file, or a commit's. */
function machineFilesOnly(command: string, name: string): EditorError {
  return uncoded(
    `${command} はマシン上のファイルを受け付けます。${name} ではありません`,
  );
}

/** Also what `:sp {file}` and `:tabe {file}` name. */
export function fileArgument(ctx: ExContext, arg: string): FileRef | undefined {
  if (badArgument(ctx, arg)) return undefined;
  return fileFor(ctx, arg);
}

function write(ctx: ExContext, command: ExCommand): void {
  const state = ctx.session.state;
  const entry = bufferOf(state, ctx.buffer.id);
  const shell = writeShellCommand(command);
  if (shell !== undefined) {
    writeToShell(ctx, command, shell);
    return;
  }
  if (refuseMachine(ctx, command)) return;
  const arg = command.args;
  if (badArgument(ctx, arg)) return;
  const append = arg.startsWith(">>");
  const typed = append ? withoutIndent(arg.slice(2)) : arg;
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
    ctx.error(uncoded("コンテナ内のファイルは :w で全体を書き込みます"));
    return;
  }
  if (toOwn && partial && !append && !command.bang) {
    ctx.error(coded("E140", "バッファの一部を書き込むには ! を付けてください"));
    return;
  }
  if (toOwn) {
    const whole = writeOwnFile(state, entry.number, command.bang);
    if (whole.error !== undefined || (!append && !partial)) {
      ctx.session.apply(whole);
      return;
    }
  }
  const rename = !append && !partial && !toOwn && entry.kind === "untitled";
  if (refuseAnothers(ctx, path, rename)) return;
  ctx.session.apply(
    ok(state, [
      {
        type: "writeFile",
        bufferId: entry.number,
        path,
        ...(partial ? { spans } : {}),
        append,
        force: command.bang,
        rename,
      },
    ]),
  );
}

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
    const errors: EditorError[] = [];
    for (const entry of state.buffers.values()) {
      if (!isModified(entry)) continue;
      const step = writeOwnFile(state, entry.number, command.bang);
      if (step.error !== undefined) errors.push(step.error);
      effects.push(...step.effects);
    }
    ctx.session.apply(ok(state, effects));
    if (errors.length > 0) ctx.error(errorsTogether(errors));
  },
});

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
    const arg = command.args;
    if (badArgument(ctx, arg)) return;
    const path = pathFor(ctx, arg, ":sav");
    if (path === undefined) return;
    if (refuseAnothers(ctx, path, true)) return;
    ctx.session.apply(
      ok(state, [
        {
          type: "writeFile",
          bufferId: ctx.buffer.id,
          path,
          append: false,
          force: command.bang,
          rename: true,
        },
      ]),
    );
  },
});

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
      ctx.error(vimError.notModifiable());
      return;
    }
    const state = ctx.session.state;
    const arg = command.args;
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
      ok(state, [
        { type: "readFileInto", bufferId: ctx.buffer.id, path, after },
      ]),
    );
  },
});

function reedit(
  ctx: ExContext,
  command: ExCommand,
  state: Session,
  encoding?: TextEncoding,
): void {
  ctx.session.apply(
    reloadOwnFile(state, {
      bufferId: ctx.buffer.id,
      force: command.bang,
      ...(encoding === undefined ? {} : { encoding }),
    }),
  );
}

/** A buffer that is hidden keeps its changes ('hidden'), so no E37. */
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
    const arg = command.args;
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

/** `docs/editor.md` "Encodings". */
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
    const encoding = command.args;
    if (!isTextEncoding(encoding)) {
      ctx.error(
        vimError.argument(
          `${encoding} (${TEXT_ENCODING_IDS.join("、")} のどれか)`,
        ),
      );
      return;
    }
    reedit(ctx, command, state, encoding);
  },
});

/** The current buffer stays when it is a new empty one already. */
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
    if (isBlankUntitled(here)) return;
    const added = addUntitled(state);
    ctx.session.apply(editBuffer(added.session, { bufferId: added.bufferId }));
  },
});

export const writeQuit = defineAction({
  id: "writeQuit",
  title: "変更があれば保存してペーンを閉じる",
  english: "Write and Close Window",
  keys: ["ZZ"],
  run(ctx) {
    if (!ctx.runEx("x")) ctx.fail();
  },
});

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
