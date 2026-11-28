import { describe, expect, it } from "vitest";
import { editBuffer } from "../../session/buffers";
import { SessionStore } from "../../session/host";
import {
  currentBuffer,
  currentWindow,
  emptySession,
  withWindow,
  type Session,
  type Step,
} from "../../session/model";
import { openPath } from "../../session/open";
import { vim } from "../testing/vim";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

/** Buffers 1..3 (a, b, c) in one window showing the first; tab pages: three if `tabs`. */
function store(tabs = false): SessionStore {
  let s = must(openPath(must(emptySession("/work")), { path: "a" }));
  s = must(openPath(s, { path: "b", tab: tabs }));
  s = must(openPath(s, { path: "c", tab: tabs }));
  s = { ...s, currentTab: 0 };
  if (!tabs) {
    s = must(editBuffer(s, { buffer: 1 }));
    s = withWindow(s, { ...currentWindow(s), alternate: undefined });
  }
  return new SessionStore({ session: s, effects: [] });
}

const shown = (s: SessionStore) => currentBuffer(s.state).number;

describe("gt gT", () => {
  it("move to the next and previous tab page, round the ends", () => {
    const s = store(true);
    const v = vim("a‖bc", { session: s });
    v.keys("gt");
    expect(s.state.currentTab).toBe(1);
    v.keys("gtgt");
    expect(s.state.currentTab).toBe(0);
    v.keys("gT");
    expect(s.state.currentTab).toBe(2);
  });

  it("{N}gt goes to page N, {N}gT back N pages; a page that is not there fails", () => {
    const s = store(true);
    const v = vim("a‖bc", { session: s });
    v.keys("3gt");
    expect(s.state.currentTab).toBe(2);
    v.keys("2gT");
    expect(s.state.currentTab).toBe(0);
    v.keys("4gt");
    expect(s.state.currentTab).toBe(0);
    expect(v.engine.message).toBeUndefined();
  });

  it("run once with N cursors", () => {
    const s = store(true);
    const v = vim("|a|b|c", { session: s });
    v.keys("gt");
    expect(s.state.currentTab).toBe(1);
    expect(v.cursors.cursors).toHaveLength(3);
  });
});

describe("]b [b ]B [B", () => {
  it("step through the listed buffers, round the ends, with a count", () => {
    const s = store();
    const v = vim("a‖bc", { session: s });
    v.keys("]b");
    expect(shown(s)).toBe(2);
    v.keys("]b]b");
    expect(shown(s)).toBe(1);
    v.keys("[b");
    expect(shown(s)).toBe(3);
    v.keys("2[b");
    expect(shown(s)).toBe(1);
    v.keys("2]b");
    expect(shown(s)).toBe(3);
  });

  it("]B and [B go to the last and first listed buffer", () => {
    const s = store();
    const v = vim("a‖bc", { session: s });
    v.keys("]B");
    expect(shown(s)).toBe(3);
    v.keys("[B");
    expect(shown(s)).toBe(1);
  });

  it("make the buffer left the alternate", () => {
    const s = store();
    vim("a‖bc", { session: s }).keys("]b");
    expect(currentWindow(s.state).alternate).toBe(1);
  });

  it("run once with N cursors", () => {
    const s = store();
    const v = vim("|a|b|c", { session: s });
    v.keys("]b");
    expect(shown(s)).toBe(2);
    expect(v.cursors.cursors).toHaveLength(3);
  });
});

describe("CTRL-^", () => {
  it("toggles to the alternate buffer and back", () => {
    const s = store();
    const v = vim("a‖bc", { session: s });
    v.keys("]b");
    v.keys("<C-^>");
    expect(shown(s)).toBe(1);
    v.keys("<C-^>");
    expect(shown(s)).toBe(2);
  });

  it("fails with E23 when there is no alternate buffer", () => {
    const s = store();
    const v = vim("a‖bc", { session: s });
    v.keys("<C-^>");
    expect(v.engine.message).toEqual({
      text: "E23: No alternate file",
      error: true,
    });
    expect(shown(s)).toBe(1);
  });

  it("{N}CTRL-^ edits buffer N; E86 when it does not exist", () => {
    const s = store();
    const v = vim("a‖bc", { session: s });
    v.keys("3<C-^>");
    expect(shown(s)).toBe(3);
    v.keys("9<C-^>");
    expect(v.engine.message).toEqual({
      text: "E86: Buffer 9 does not exist",
      error: true,
    });
    expect(shown(s)).toBe(3);
  });

  it("runs once with N cursors", () => {
    const s = store();
    const v = vim("|a|b|c", { session: s });
    v.keys("]b<C-^>");
    expect(shown(s)).toBe(1);
    expect(v.cursors.cursors).toHaveLength(3);
  });
});
