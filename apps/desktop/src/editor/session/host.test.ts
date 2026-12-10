/**
 * The session port: a command reaches the session through
 * `ChangeContext.session`, and a step's error fails the command as Vim's
 * errors do. The actions here are the test's own stand-ins (W1's `CTRL-W`
 * keys and E4's `:q` are their tasks').
 */

import { describe, expect, it } from "vitest";
import { defineAction } from "../core/registry";
import { vim } from "../core/testing/vim";
import { SessionStore } from "./host";
import { setModified } from "./buffers";
import { currentWindowId, emptySession, ok } from "./model";
import { closeWindow, splitWindow } from "./windows";
import { nextTab } from "./tabs";

const split = defineAction({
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

const quit = defineAction({
  id: "quitThisWindow",
  keys: ["<C-w>q"],
  run(ctx) {
    ctx.session.apply(closeWindow(ctx.session.state));
  },
});

const applied: boolean[] = [];
const tabNext = defineAction({
  id: "nextTabPage",
  keys: ["gt"],
  run(ctx) {
    applied.push(ctx.session.apply(nextTab(ctx.session.state, ctx.count)));
  },
});

const entries = [split, quit, tabNext];

describe("session port", () => {
  it("a command carries out a step: the host takes the session and the effects", () => {
    const store = new SessionStore(emptySession("/work"));
    const v = vim("a‖bc", { entries, session: store });
    v.keys("<C-w>s");
    expect(currentWindowId(store.state)).toBe(2);
    expect(store.effects).toEqual([
      { type: "loadBuffer", buffer: 1 },
      { type: "openWindow", window: 1 },
      { type: "openWindow", window: 2, from: 1 },
    ]);
    expect(v.engine.message).toBeUndefined();
  });

  it("a step's error fails the command with its message, at every cursor count", () => {
    const store = new SessionStore(emptySession("/work"));
    store.apply(ok(setModified(store.state, 1, true)));
    const v = vim("a|b‖c", { entries, session: store });
    v.keys("<C-w>q");
    expect(v.engine.message).toEqual({
      text: expect.stringMatching(/^E37: .*E162: /u) as unknown as string,
      error: true,
    });
    expect(store.state.windows.size).toBe(1);
    v.keys("<C-w>s<C-w>q");
    expect(store.state.windows.size).toBe(1);
  });

  it("a beep fails the command with no message; apply says whether it went", () => {
    const store = new SessionStore(emptySession("/work"));
    const v = vim("‖abc", { entries, session: store });
    v.keys("gt3gt");
    expect(applied).toEqual([true, false]);
    expect(v.engine.message).toBeUndefined();
  });

  it("without a session, reaching it is a bug and throws", () => {
    const v = vim("‖abc", { entries });
    expect(() => v.keys("<C-w>s")).toThrow(/no session was given/u);
  });
});
