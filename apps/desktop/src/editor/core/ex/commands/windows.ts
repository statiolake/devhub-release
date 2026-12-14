/**
 * Windows and quitting (`:help :split`, `:help :quit`, `docs/editor.md`
 * "Buffers, windows, tab pages"): `:sp :vs :new :vne`, `:q :q!
 * :clo :on`, `:wq :x :exit`, `:qa :qa! :wqa :xa`, and `:restart`. They are the session's
 * operations (`editor/session/`), run once however many cursors there are;
 * a step that fails fails the command (E37 / E162).
 *
 * `:wq` `:x` `:wqa` `:xa` write through the ex commands `w` and `wa`
 * (E3's), so a write that fails (E32, E212, a conflict) stops them before
 * anything closes.
 *
 * A number before the name is the new window's height (`:3sp`, `:3new`) or
 * width (`:20vs`, `:20vne`), in lines or columns of text. A file argument
 * has `%`, `#` and `~` expanded (`core/fileNames.ts`); `:wq {file}` and
 * `:x {file}` hand theirs to `:w`, which expands it. `:x` writes only a
 * modified buffer, as its text is when `:x` runs (`:s/a/b/ | x`).
 *
 * Not here: `:resize`, `+cmd` and `++opt` arguments.
 */

import { splitWithSize } from "../../actions/windows";
import { bufferOf, currentWindow, ok, type Step } from "../../../session/model";
import { openPath } from "../../../session/open";
import { quitAll } from "../../../session/quit";
import {
  closeWindow,
  onlyWindow,
  splitWindow,
  type Side,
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
  side: Side,
  file: string,
  empty: "same" | "new",
): void {
  const { state } = ctx.session;
  const arg = file.trim();
  let step: Step;
  if (arg !== "") {
    const file = fileArgument(ctx, arg);
    if (file === undefined) return;
    step = openPath(state, { ...file, split: side });
  } else {
    step = splitWindow(state, {
      side,
      buffer: empty === "new" ? "new" : undefined,
    });
  }
  splitWithSize(ctx, step, side, ctx.command.spans?.[0].end);
}

export const splitWindowEx = defineEx({
  name: "split",
  title: "ウィンドウを上下に分割する",
  range: "number",
  abbrev: "sp",
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => split(ctx, "above", command.args, "same"),
});

export const vsplitWindowEx = defineEx({
  name: "vsplit",
  title: "ウィンドウを左右に分割する",
  range: "number",
  abbrev: "vs",
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => split(ctx, "left", command.args, "same"),
});

export const newWindowEx = defineEx({
  name: "new",
  title: "上下に分割し、新しい空のバッファを開く",
  range: "number",
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => split(ctx, "above", command.args, "new"),
});

export const vnewWindowEx = defineEx({
  name: "vnew",
  title: "左右に分割し、新しい空のバッファを開く",
  range: "number",
  abbrev: "vne",
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => split(ctx, "left", command.args, "new"),
});

function close(ctx: ExContext, force: boolean): void {
  ctx.session.apply(closeWindow(ctx.session.state, { force }));
}

export const quit = defineEx({
  name: "quit",
  title: "このウィンドウを閉じる",
  abbrev: "q",
  bang: true,
  bar: true,
  args: "none",
  run: (ctx, command) => close(ctx, command.bang),
});

export const closeEx = defineEx({
  name: "close",
  title: "このウィンドウを閉じる（:quit と同じ）",
  abbrev: "clo",
  bang: true,
  bar: true,
  args: "none",
  run: (ctx, command) => close(ctx, command.bang),
});

export const only = defineEx({
  name: "only",
  title: "ほかのウィンドウをすべて閉じる",
  abbrev: "on",
  bang: true,
  bar: true,
  args: "none",
  run: (ctx) => void ctx.session.apply(onlyWindow(ctx.session.state)),
});

/** The write command line for `:wq [file]`: `:w[!] [file]`. */
function writeLine(name: string, bang: boolean, args = ""): string {
  const file = args.trim();
  return `${name}${bang ? "!" : ""}${file === "" ? "" : ` ${file}`}`;
}

/** `:wq` `:x`: write (`:x`: only a modified buffer), then close as `:q`. */
function writeAndClose(ctx: ExContext, bang: boolean, always: boolean): void {
  const { state } = ctx.session;
  const modified = bufferOf(state, currentWindow(state).buffer).modified;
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
  title: "書き込んでからウィンドウを閉じる",
  bang: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => writeAndClose(ctx, command.bang, true),
});

export const xit = defineEx({
  name: "xit",
  title: "変更があれば書き込んでからウィンドウを閉じる",
  abbrev: "x",
  bang: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => writeAndClose(ctx, command.bang, false),
});

export const exit = defineEx({
  name: "exit",
  title: "変更があれば書き込んでからウィンドウを閉じる（:xit と同じ）",
  abbrev: "exi",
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
  title: "すべてのウィンドウを閉じる",
  abbrev: "qa",
  bang: true,
  bar: true,
  args: "none",
  run: (ctx, command) => quitEverything(ctx, command.bang),
});

export const quitall = defineEx({
  name: "quitall",
  title: "すべてのウィンドウを閉じる（:qall と同じ）",
  abbrev: "quita",
  bang: true,
  bar: true,
  args: "none",
  run: (ctx, command) => quitEverything(ctx, command.bang),
});

/** `:wqa` `:xa`: write every modified buffer (`:wa`, E3's), then as `:qa`. */
function writeAllAndQuit(ctx: ExContext, force: boolean): void {
  if (!ctx.runEx(writeLine("wa", force))) {
    ctx.fail();
    return;
  }
  quitEverything(ctx, force);
}

export const wqall = defineEx({
  name: "wqall",
  title: "変更のあるバッファをすべて書き込み、すべてのウィンドウを閉じる",
  abbrev: "wqa",
  bang: true,
  bar: true,
  args: "none",
  run: (ctx, command) => writeAllAndQuit(ctx, command.bang),
});

export const xall = defineEx({
  name: "xall",
  title:
    "変更のあるバッファをすべて書き込み、すべてのウィンドウを閉じる（:wqall と同じ）",
  abbrev: "xa",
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
  bar: true,
  args: "none",
  run: (ctx) =>
    void ctx.session.apply(ok(ctx.session.state, [{ type: "restartEditor" }])),
});
