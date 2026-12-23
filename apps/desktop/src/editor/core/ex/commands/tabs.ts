/**
 * Tab pages (`:help tabpage`): `:tabnew :tabe :tabc :tabn :tabp :tabN
 * :tabfir :tabr :tabl :tabm :tabs`. A tab page is a tab of the Workspace's
 * layout tree, with whatever panes are in it (`session/treeTabs.ts`), so
 * each is a pane command, run once however many cursors there are and
 * waiting for the tree: `pane tab new --kind editor` (a window on the file
 * named, else on a new empty buffer), `pane tab N`, `pane tab move N`, and
 * `pane close … --scope tab` (all or none, `!` forces). A tab
 * that is not there is E474 (`tabIndex`).
 *
 * A file argument has `%`, `#` and `~` expanded (`core/fileNames.ts`). A
 * new tab goes where the tree puts one (after the last); a number before
 * `:tabnew` is not taken.
 *
 * Not here: a count or range before the other names (`:2tabclose`; the
 * argument form `:tabclose 2` works), `:tab {cmd}` and `+cmd`.
 */

import { vimError } from "../../../../model/vimErrors";
import { openPath } from "../../../session/open";
import { tabWindow } from "../../../session/windows";
import {
  closeTabs,
  listTabs,
  moveTab,
  nextTab,
  previousTab,
  showTab,
} from "../../../session/treeTabs";
import type { ExCommand, ExContext } from "../../context";
import { defineEx } from "../../registry";
import { fileArgument } from "./files";

/** `:tabnew [file]` `:tabe [file]`: a new tab with a window on it. */
function newTab(ctx: ExContext, command: ExCommand): void {
  const { state } = ctx.session;
  const arg = command.args.trim();
  if (arg === "") {
    ctx.session.apply(tabWindow(state, { buffer: "new" }));
    return;
  }
  const file = fileArgument(ctx, arg);
  if (file === undefined) return;
  ctx.session.apply(openPath(state, { file, tab: true }));
}

export const tabnew = defineEx({
  name: "tabnew",
  title: "新しいタブページを開く",
  english: "Open a new tab page",
  range: "number",
  apart: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => newTab(ctx, command),
});

export const tabedit = defineEx({
  name: "tabedit",
  title: "新しいタブページでファイルを開く",
  english: "Open a file in a new tab page",
  abbreviation: "tabe",
  range: "number",
  apart: true,
  bar: true,
  args: "raw",
  complete: "file",
  run: (ctx, command) => newTab(ctx, command),
});

export const tabclose = defineEx({
  name: "tabclose",
  title: "タブページを閉じる",
  english: "Close the tab page",
  abbreviation: "tabc",
  bang: true,
  apart: true,
  bar: true,
  args: "raw",
  run: (ctx, command) =>
    void ctx.session.apply(
      closeTabs(
        ctx.session.state,
        ctx.session.tabs(),
        command.args,
        command.bang,
      ),
    ),
});

/** `:tabn [N]` `:tabp [N]`: the argument is a count (`N`), not a page index with a sign. */
function countArg(ctx: ExContext, arg: string): number | undefined | false {
  const a = arg.trim();
  if (a === "") return undefined;
  if (!/^\d+$/u.test(a)) {
    ctx.error(vimError.trailing(a));
    return false;
  }
  return Number(a);
}

export const tabnext = defineEx({
  name: "tabnext",
  title: "次のタブページ",
  english: "Next tab page",
  abbreviation: "tabn",
  apart: true,
  bar: true,
  args: "raw",
  run(ctx, command) {
    const count = countArg(ctx, command.args);
    if (count === false) return;
    ctx.session.apply(nextTab(ctx.session.state, ctx.session.tabs(), count));
  },
});

function previous(ctx: ExContext, arg: string): void {
  const count = countArg(ctx, arg);
  if (count === false) return;
  ctx.session.apply(previousTab(ctx.session.state, ctx.session.tabs(), count));
}

export const tabprevious = defineEx({
  name: "tabprevious",
  title: "前のタブページ",
  english: "Previous tab page",
  abbreviation: "tabp",
  apart: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => previous(ctx, command.args),
});

export const tabNext = defineEx({
  name: "tabNext",
  title: "前のタブページ（:tabprevious と同じ）",
  english: "Previous tab page (same as :tabprevious)",
  abbreviation: "tabN",
  apart: true,
  bar: true,
  args: "raw",
  run: (ctx, command) => previous(ctx, command.args),
});

function first(ctx: ExContext): void {
  ctx.session.apply(showTab(ctx.session.state, ctx.session.tabs(), 0));
}

export const tabfirst = defineEx({
  name: "tabfirst",
  title: "最初のタブページ",
  english: "First tab page",
  abbreviation: "tabfir",
  apart: true,
  bar: true,
  args: "none",
  run: first,
});

export const tabrewind = defineEx({
  name: "tabrewind",
  title: "最初のタブページ（:tabfirst と同じ）",
  english: "First tab page (same as :tabfirst)",
  abbreviation: "tabr",
  apart: true,
  bar: true,
  args: "none",
  run: first,
});

export const tablast = defineEx({
  name: "tablast",
  title: "最後のタブページ",
  english: "Last tab page",
  abbreviation: "tabl",
  apart: true,
  bar: true,
  args: "none",
  run(ctx) {
    const tree = ctx.session.tabs();
    ctx.session.apply(showTab(ctx.session.state, tree, tree.tabs.length - 1));
  },
});

export const tabmove = defineEx({
  name: "tabmove",
  title: "タブページを指定した位置に移動する",
  english: "Move the tab page to the given position",
  abbreviation: "tabm",
  apart: true,
  bar: true,
  args: "raw",
  run: (ctx, command) =>
    void ctx.session.apply(
      moveTab(ctx.session.state, ctx.session.tabs(), command.args),
    ),
});

export const tabs = defineEx({
  name: "tabs",
  title: "タブページとその中身の一覧",
  english: "List tab pages and what they hold",
  apart: true,
  bar: true,
  args: "none",
  run: (ctx) =>
    ctx.output(
      listTabs(ctx.session.state, ctx.session.tabs()).join("\n"),
      ":tabs",
    ),
});
