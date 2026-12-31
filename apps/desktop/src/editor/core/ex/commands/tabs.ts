/**
 * Tab pages (`:help tabpage`): the tabs of the Workspace's layout tree, so each
 * command is a pane command (`docs/editor.md` "Window commands are pane
 * commands"), run once however many cursors there are.
 *
 * Not here: a count or range before the names (`:2tabclose`; the argument form
 * `:tabclose 2` works), `:tab {cmd}` and `+cmd`.
 */

import { numberArgument } from "../dispatch";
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
import { defineEx, defineExAs } from "../../registry";
import { fileArgument } from "./files";

function newTab(ctx: ExContext, command: ExCommand): void {
  const { state } = ctx.session;
  const arg = command.args;
  if (arg === "") {
    ctx.session.apply(tabWindow(state, { on: { kind: "new" } }));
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

export const tabedit = defineExAs(tabnew, "tabedit", "tabe");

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

export const tabnext = defineEx({
  name: "tabnext",
  title: "次のタブページ",
  english: "Next tab page",
  abbreviation: "tabn",
  apart: true,
  bar: true,
  args: "raw",
  run(ctx, command) {
    const typed = numberArgument(command.args);
    if (typed.kind === "refused") {
      ctx.error(typed.refusal);
      return;
    }
    ctx.session.apply(
      nextTab(ctx.session.state, ctx.session.tabs(), typed.value),
    );
  },
});

function previous(ctx: ExContext, arg: string): void {
  const typed = numberArgument(arg);
  if (typed.kind === "refused") {
    ctx.error(typed.refusal);
    return;
  }
  ctx.session.apply(
    previousTab(ctx.session.state, ctx.session.tabs(), typed.value),
  );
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

export const tabNext = defineExAs(tabprevious, "tabNext", "tabN");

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

export const tabrewind = defineExAs(tabfirst, "tabrewind", "tabr");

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
