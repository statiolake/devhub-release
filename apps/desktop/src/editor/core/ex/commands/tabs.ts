/**
 * Tab pages (`:help tabpage`): `:tabnew :tabe :tabc :tabo :tabn :tabp :tabN
 * :tabfir :tabr :tabl :tabm :tabs`. They are the session's operations
 * (`editor/session/tabs.ts`), run once however many cursors there are. A
 * tab page that is not there is E474 (`tabPageIndex`).
 *
 * `:tabnew` and `:tabe` take a number before the name: the new page goes
 * after page N (`:0tabnew` before the first, `:$tabnew` after the last), and
 * their file argument has `%`, `#` and `~` expanded (`core/fileNames.ts`).
 *
 * Not here: a count or range before the other names (`:2tabclose`; the
 * argument form `:tabclose 2` works), `:tab {cmd}` and `+cmd`.
 */

import { openPath } from "../../../session/open";
import {
  goToTab,
  listTabs,
  nextTab,
  previousTab,
  tabClose,
  tabMove,
  tabMoveTarget,
  tabNew,
  tabOnly,
  tabPageIndex,
} from "../../../session/tabs";
import type { ExCommand, ExContext } from "../../context";
import { defineEx } from "../../registry";
import { fileArgument } from "./files";

/** `:[N]tabnew [file]` `:[N]tabe [file]`: a new tab page after page N (default: the current one). */
function newTab(ctx: ExContext, command: ExCommand): void {
  const { state } = ctx.session;
  const n = command.spans?.[0].end;
  const at = n === undefined ? undefined : Math.min(n, state.tabPages.length);
  const arg = command.args.trim();
  if (arg === "") {
    ctx.session.apply(tabNew(state, { at }));
    return;
  }
  const file = fileArgument(ctx, arg);
  if (file === undefined) return;
  ctx.session.apply(openPath(state, { ...file, tab: true, tabAt: at }));
}

export const tabnew = defineEx({
  name: "tabnew",
  title: "新しいタブページを開く",
  range: "number",
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => newTab(ctx, command),
});

export const tabedit = defineEx({
  name: "tabedit",
  title: "新しいタブページでファイルを開く",
  abbrev: "tabe",
  range: "number",
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => newTab(ctx, command),
});

/** The page the argument names (the current one when it names none), or the error. */
function pageOf(ctx: ExContext, arg: string): number | undefined {
  const { state } = ctx.session;
  const index = tabPageIndex(arg, state.currentTab, state.tabPages.length);
  if (typeof index === "object") {
    ctx.error(index.error);
    return undefined;
  }
  return index;
}

export const tabclose = defineEx({
  name: "tabclose",
  title: "タブページを閉じる",
  abbrev: "tabc",
  bang: true,
  bar: true,
  args: "raw",
  run(ctx, command) {
    const index = pageOf(ctx, command.args);
    if (index === undefined && command.args.trim() !== "") return;
    ctx.session.apply(tabClose(ctx.session.state, { index }));
  },
});

export const tabonly = defineEx({
  name: "tabonly",
  title: "ほかのタブページをすべて閉じる",
  abbrev: "tabo",
  bang: true,
  bar: true,
  args: "raw",
  run(ctx, command) {
    const index = pageOf(ctx, command.args);
    if (index === undefined && command.args.trim() !== "") return;
    ctx.session.apply(tabOnly(ctx.session.state, { index }));
  },
});

/** `:tabn [N]` `:tabp [N]`: the argument is a count (`N`), not a page index with a sign. */
function countArg(ctx: ExContext, arg: string): number | undefined | false {
  const a = arg.trim();
  if (a === "") return undefined;
  if (!/^\d+$/u.test(a)) {
    ctx.error(`E488: 余分な文字があります: ${a}`);
    return false;
  }
  return Number(a);
}

export const tabnext = defineEx({
  name: "tabnext",
  title: "次のタブページ",
  abbrev: "tabn",
  bar: true,
  args: "raw",
  run(ctx, command) {
    const count = countArg(ctx, command.args);
    if (count === false) return;
    ctx.session.apply(nextTab(ctx.session.state, count));
  },
});

function previous(ctx: ExContext, arg: string): void {
  const count = countArg(ctx, arg);
  if (count === false) return;
  ctx.session.apply(previousTab(ctx.session.state, count));
}

export const tabprevious = defineEx({
  name: "tabprevious",
  title: "前のタブページ",
  abbrev: "tabp",
  bar: true,
  args: "raw",
  run: (ctx, command) => previous(ctx, command.args),
});

export const tabNext = defineEx({
  name: "tabNext",
  title: "前のタブページ（:tabprevious と同じ）",
  abbrev: "tabN",
  bar: true,
  args: "raw",
  run: (ctx, command) => previous(ctx, command.args),
});

export const tabfirst = defineEx({
  name: "tabfirst",
  title: "最初のタブページ",
  abbrev: "tabfir",
  bar: true,
  args: "none",
  run: (ctx) => void ctx.session.apply(goToTab(ctx.session.state, 0)),
});

export const tabrewind = defineEx({
  name: "tabrewind",
  title: "最初のタブページ（:tabfirst と同じ）",
  abbrev: "tabr",
  bar: true,
  args: "none",
  run: (ctx) => void ctx.session.apply(goToTab(ctx.session.state, 0)),
});

export const tablast = defineEx({
  name: "tablast",
  title: "最後のタブページ",
  abbrev: "tabl",
  bar: true,
  args: "none",
  run(ctx) {
    const { state } = ctx.session;
    ctx.session.apply(goToTab(state, state.tabPages.length - 1));
  },
});

export const tabmove = defineEx({
  name: "tabmove",
  title: "タブページを指定した位置に移動する",
  abbrev: "tabm",
  bar: true,
  args: "raw",
  run(ctx, command) {
    const { state } = ctx.session;
    const to = tabMoveTarget(
      command.args,
      state.currentTab,
      state.tabPages.length,
    );
    if (typeof to === "object") {
      ctx.error(to.error);
      return;
    }
    ctx.session.apply(tabMove(state, to));
  },
});

export const tabs = defineEx({
  name: "tabs",
  title: "タブページとそのウィンドウの一覧",
  bar: true,
  args: "none",
  run: (ctx) => ctx.output(listTabs(ctx.session.state).join("\n"), ":tabs"),
});
