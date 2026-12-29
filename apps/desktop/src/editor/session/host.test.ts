/**
 * The session port: a command reaches the session through
 * `ChangeContext.session`, a step's error fails the command as Vim's
 * errors do, and a step's pane command goes to the tree. The actions here
 * are the test's own stand-ins.
 */

import { coded } from "../../model/vimErrors";
import { aPageId } from "../../model/ids.testKit";
import { describe, expect, it } from "vitest";
import { defineAction } from "../core/registry";
import { FakeTree, oneWindow } from "../core/tree.testKit";
import { vim } from "../core/vim.testKit";
import { failed } from "./model";
import { splitWindow } from "./windows";
import { nextTab } from "./treeTabs";

const split = defineAction({
  title: "テスト",
  english: "Test",
  id: "splitHorizontally",
  keys: ["<C-w>s"],
  run(ctx) {
    ctx.session.apply(
      splitWindow(ctx.session.state, {
        side: "above",
        window: ctx.session.window,
      }),
    );
  },
});

const fail = defineAction({
  title: "テスト",
  english: "Test",
  id: "closeThisWindow",
  keys: ["<C-w>q"],
  run(ctx) {
    ctx.session.apply(
      failed(ctx.session.state, coded("E37", "書き込まれていません")),
    );
  },
});

const applied: boolean[] = [];
const tabNext = defineAction({
  title: "テスト",
  english: "Test",
  id: "nextTabPage",
  keys: ["gt"],
  run(ctx) {
    applied.push(
      ctx.session.apply(
        nextTab(ctx.session.state, ctx.session.tabs(), ctx.count),
      ),
    );
  },
});

const entries = [split, fail, tabNext];

describe("session port", () => {
  it("a command carries out a step: its pane command goes to the tree", () => {
    const t = new FakeTree(oneWindow());
    const v = vim("a‖bc", { entries, session: t.store });
    v.keys("<C-w>s");
    expect(t.sent).toEqual([
      [
        "split",
        "up",
        "--of",
        "editor:1",
        "--kind",
        "editor",
        "--buffer",
        "1",
        "--focus",
      ],
    ]);
    expect(v.engine.message).toBeUndefined();
  });

  it("a step's error fails the command with its message, at every cursor count", () => {
    const t = new FakeTree(oneWindow());
    const v = vim("a|b‖c", { entries, session: t.store });
    v.keys("<C-w>q");
    expect(v.engine.message).toEqual({
      text: "書き込まれていません",
      code: "E37",
      error: true,
    });
    expect(t.sent).toEqual([]);
  });

  it("a beep fails the command with no message; apply says whether it went", async () => {
    applied.length = 0;
    const t = new FakeTree(oneWindow());
    t.tabs = {
      tabs: [
        {
          panes: [{ id: aPageId("%1"), of: "editor", page: 1, label: "a" }],
          focused: aPageId("%1"),
        },
      ],
      active: 0,
    };
    const v = vim("‖abc", { entries, session: t.store });
    v.keys("gt");
    await t.answer();
    v.keys("3gt");
    expect(applied).toEqual([true, false]);
    expect(v.engine.message).toBeUndefined();
  });

  it("without a session, reaching it is a bug and throws", () => {
    const v = vim("‖abc", { entries });
    expect(() => v.keys("<C-w>s")).toThrow(/no session was given/u);
  });
});
