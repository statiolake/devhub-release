/**
 * Windows and quitting (`:help :split`, `:help :quit`, `docs/editor.md`
 * "Buffers, windows, tab pages"): `:sp :vs :new :vne`, `:q :q! :clo :on`, `:wq :x
 * :exit`, `:qa :qa! :wqa :xa`, and `:restart`. Where windows are is the
 * Workspace's layout tree's, so each is a pane command about the current
 * window's place (`session/windows.ts`): `pane split`, and `pane close`
 * with its scope — the window (`:q`), the others of its tab (`:on`), every
 * Editor window of the Workspace (`:qa`) — all or none, refused for the
 * last window on a modified buffer (E37) unless `!` forces it. Each
 * runs once however many cursors there are and waits for the tree.
 *
 * `:wq` `:x` `:wqa` `:xa` write through the ex commands `w` and `wa`
 * (`files.ts`), so a write that fails (E32, E212, a conflict) stops them before
 * anything closes.
 *
 * A number before the name is the new place's height (`:3sp`, `:3new`) or
 * width (`:20vs`, `:20vne`), in the tree's cells. A file argument
 * has `%`, `#` and `~` expanded (`core/fileNames.ts`); `:wq {file}` and
 * `:x {file}` hand theirs to `:w`, which expands it. `:x` writes only a
 * modified buffer, as its text is when `:x` runs (`:s/a/b/ | x`).
 *
 * Not here: `:resize`, `+cmd` and `++opt` arguments.
 */

import {
  bufferOf,
  currentWindow,
  ok,
  type SessionStep,
  isModified,
} from "../../../session/model";
import { openPath } from "../../../session/open";
import { quitAll } from "../../../session/quit";
import {
  closeWindow,
  splitWindow,
  type SplitSide,
} from "../../../session/windows";
import type { ExContext } from "../../context";
import { defineEx } from "../../registry";
import { fileArgument } from "./files";

/**
 * Split on `side`: showing the file named (opening it if need be), else the
 * same buffer, or a new empty one; the number before the name is its size.
 */
function split(
  ctx: ExContext,
  side: SplitSide,
  file: string,
  empty: "same" | "new",
): void {
  const { state } = ctx.session;
  const arg = file.trim();
  const size = ctx.command.spans?.[0].end;
  const sized = size === undefined ? {} : { size };
  let step: SessionStep;
  if (arg !== "") {
    const file = fileArgument(ctx, arg);
    if (file === undefined) return;
    step = openPath(state, { file, split: side, ...sized });
  } else {
    step = splitWindow(state, {
      side,
      ...(empty === "new" ? { buffer: "new" as const } : {}),
      ...sized,
    });
  }
  ctx.session.apply(step);
}

export const splitWindowEx = defineEx({
  name: "split",
  title: "ペーンを上下に分割する",
  english: "Split the window, one above the other",
  range: "number",
  abbreviation: "sp",
  apart: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => split(ctx, "below", command.args, "same"),
});

export const vsplitWindowEx = defineEx({
  name: "vsplit",
  title: "ペーンを左右に分割する",
  english: "Split the window, side by side",
  range: "number",
  abbreviation: "vs",
  apart: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => split(ctx, "right", command.args, "same"),
});

export const newWindowEx = defineEx({
  name: "new",
  title: "上下に分割し、新しい空のバッファを開く",
  english: "Split above and below and open a new empty buffer",
  range: "number",
  apart: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => split(ctx, "below", command.args, "new"),
});

export const vnewWindowEx = defineEx({
  name: "vnew",
  title: "左右に分割し、新しい空のバッファを開く",
  english: "Split side by side and open a new empty buffer",
  range: "number",
  abbreviation: "vne",
  apart: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => split(ctx, "right", command.args, "new"),
});

function close(ctx: ExContext, force: boolean): void {
  ctx.session.apply(closeWindow(ctx.session.state, { force }));
}

export const quit = defineEx({
  name: "quit",
  title: "このペーンを閉じる",
  english: "Close this window",
  abbreviation: "q",
  bang: true,
  apart: true,
  bar: true,
  args: "none",
  run: (ctx, command) => close(ctx, command.bang),
});

export const closeEx = defineEx({
  name: "close",
  title: "このペーンを閉じる（:quit と同じ）",
  english: "Close this window (same as :quit)",
  abbreviation: "clo",
  bang: true,
  apart: true,
  bar: true,
  args: "none",
  run: (ctx, command) => close(ctx, command.bang),
});

/** The write command line for `:wq [file]`: `:w[!] [file]`. */
function writeLine(name: string, bang: boolean, args = ""): string {
  const file = args.trim();
  return `${name}${bang ? "!" : ""}${file === "" ? "" : ` ${file}`}`;
}

/** `:wq` `:x`: write (`:x`: only a modified buffer), then close as `:q`. */
function writeAndClose(ctx: ExContext, bang: boolean, always: boolean): void {
  const { state } = ctx.session;
  const modified = isModified(bufferOf(state, currentWindow(state).buffer));
  if (
    (always || modified) &&
    !ctx.runEx(writeLine("w", bang, ctx.command.args))
  ) {
    ctx.fail();
    return;
  }
  close(ctx, bang);
}

export const writeQuit = defineEx({
  name: "wq",
  title: "書き込んでからペーンを閉じる",
  english: "Write, then close the window",
  bang: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => writeAndClose(ctx, command.bang, true),
});

export const xit = defineEx({
  name: "xit",
  title: "変更があれば書き込んでからペーンを閉じる",
  english: "Write if changed, then close the window",
  abbreviation: "x",
  bang: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => writeAndClose(ctx, command.bang, false),
});

export const exit = defineEx({
  name: "exit",
  title: "変更があれば書き込んでからペーンを閉じる（:xit と同じ）",
  english: "Write if changed, then close the window (same as :xit)",
  abbreviation: "exi",
  bang: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => writeAndClose(ctx, command.bang, false),
});

function quitEverything(ctx: ExContext, force: boolean): void {
  ctx.session.apply(quitAll(ctx.session.state, { force }));
}

export const qall = defineEx({
  name: "qall",
  title: "すべてのペーンを閉じる",
  english: "Close every window",
  abbreviation: "qa",
  bang: true,
  apart: true,
  bar: true,
  args: "none",
  run: (ctx, command) => quitEverything(ctx, command.bang),
});

export const quitall = defineEx({
  name: "quitall",
  title: "すべてのペーンを閉じる（:qall と同じ）",
  english: "Close every window (same as :qall)",
  abbreviation: "quita",
  bang: true,
  apart: true,
  bar: true,
  args: "none",
  run: (ctx, command) => quitEverything(ctx, command.bang),
});

/** `:wqa` `:xa`: write every modified buffer (`:wa`), then as `:qa`. */
function writeAllAndQuit(ctx: ExContext, force: boolean): void {
  if (!ctx.runEx(writeLine("wa", force))) {
    ctx.fail();
    return;
  }
  quitEverything(ctx, force);
}

export const wqall = defineEx({
  name: "wqall",
  title: "変更のあるバッファをすべて書き込み、すべてのペーンを閉じる",
  english: "Write every changed buffer and close every window",
  abbreviation: "wqa",
  bang: true,
  bar: true,
  args: "none",
  run: (ctx, command) => writeAllAndQuit(ctx, command.bang),
});

export const xall = defineEx({
  name: "xall",
  title:
    "変更のあるバッファをすべて書き込み、すべてのペーンを閉じる（:wqall と同じ）",
  english: "Write every changed buffer and close every window (same as :wqall)",
  abbreviation: "xa",
  bang: true,
  bar: true,
  args: "none",
  run: (ctx, command) => writeAllAndQuit(ctx, command.bang),
});

/**
 * `:restart`: restart the Editor: the page reloads, keeping
 * the session and the unsaved buffers (hot exit), so nothing asks.
 */
export const restart = defineEx({
  name: "restart",
  title: "エディタを読み込み直す（セッションと未保存の変更は残る）",
  english: "Reload the Editor (the session and unsaved changes stay)",
  apart: true,
  bar: true,
  args: "none",
  run: (ctx) =>
    void ctx.session.apply(ok(ctx.session.state, [{ type: "restartEditor" }])),
});
