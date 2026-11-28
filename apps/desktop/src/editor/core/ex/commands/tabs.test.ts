/** `:tabnew :tabe :tabc :tabo :tabn :tabp :tabN :tabfir :tabl :tabm :tabs` through the command line. */

import { describe, expect, it } from "vitest";
import { SessionStore } from "../../../session/host";
import {
  currentWindow,
  emptySession,
  type Session,
  type Step,
} from "../../../session/model";
import { openPath } from "../../../session/open";
import { vim as harness } from "../../testing/vim";

function must(step: Step): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

function one(): SessionStore {
  return new SessionStore({
    session: must(openPath(must(emptySession("/work")), { path: "a" })),
    effects: [],
  });
}

const vim = (text: string, s: SessionStore) => harness(text, { session: s });

/** Four tab pages, the third (index 2) current, each on its own buffer. */
function four(): { s: SessionStore; v: ReturnType<typeof vim> } {
  const s = one();
  const v = vim("a‖bc", s);
  v.keys(":tabnew b<CR>:tabnew c<CR>:tabnew d<CR>:tabp<CR>");
  expect(s.state.currentTab).toBe(2);
  return { s, v };
}

describe(":tabnew :tabe", () => {
  it("open a page after the current one, empty or on a file", () => {
    const s = one();
    const v = vim("a‖bc", s);
    v.keys(":tabnew<CR>");
    expect(s.state.tabPages).toHaveLength(2);
    expect(s.state.currentTab).toBe(1);
    expect(s.state.buffers.get(currentWindow(s.state).buffer)?.kind).toBe(
      "untitled",
    );
    v.keys(":tabe f.txt<CR>");
    expect(s.state.tabPages).toHaveLength(3);
    expect(s.state.buffers.get(currentWindow(s.state).buffer)?.path).toBe(
      "/work/f.txt",
    );
  });

  it("run once with N cursors", () => {
    const s = one();
    vim("|a|b|c", s).keys(":tabnew<CR>");
    expect(s.state.tabPages).toHaveLength(2);
  });
});

describe(":tabn :tabp :tabN :tabfir :tabl", () => {
  it("move between pages, round the ends", () => {
    const { s, v } = four();
    v.keys(":tabn<CR>");
    expect(s.state.currentTab).toBe(3);
    v.keys(":tabn<CR>");
    expect(s.state.currentTab).toBe(0);
    v.keys(":tabp<CR>");
    expect(s.state.currentTab).toBe(3);
    v.keys(":tabN 2<CR>");
    expect(s.state.currentTab).toBe(1);
    v.keys(":tabl<CR>");
    expect(s.state.currentTab).toBe(3);
    v.keys(":tabfir<CR>");
    expect(s.state.currentTab).toBe(0);
    v.keys(":tabr<CR>");
    expect(s.state.currentTab).toBe(0);
  });

  it(":tabn N goes to page N; one that is not there fails", () => {
    const { s, v } = four();
    v.keys(":tabn 2<CR>");
    expect(s.state.currentTab).toBe(1);
    v.keys(":tabn 9<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(s.state.currentTab).toBe(1);
    v.keys(":tabn x<CR>");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("run once with N cursors", () => {
    const { s } = four();
    const v = vim("|a|b|c", s);
    v.keys(":tabn<CR>");
    expect(s.state.currentTab).toBe(3);
  });
});

describe(":tabc :tabo :tabm :tabs", () => {
  it(":tabc closes the current page, or page N", () => {
    const { s, v } = four();
    v.keys(":tabc<CR>");
    expect(s.state.tabPages).toHaveLength(3);
    v.keys(":tabc 1<CR>");
    expect(s.state.tabPages).toHaveLength(2);
    v.keys(":tabc 7<CR>");
    expect(v.engine.lastFailed).toBe(true);
    expect(s.state.tabPages).toHaveLength(2);
  });

  it(":tabc of the last page is E784", () => {
    const s = one();
    const v = vim("a‖bc", s);
    v.keys(":tabc<CR>");
    expect(v.engine.message).toEqual({
      text: "E784: Cannot close last tab page",
      error: true,
    });
  });

  it(":tabo keeps only the current page, and says so with one", () => {
    const { s, v } = four();
    v.keys(":tabo<CR>");
    expect(s.state.tabPages).toHaveLength(1);
    v.keys(":tabonly<CR>");
    expect(JSON.stringify(v.engine.message)).toContain(
      "Already only one tab page",
    );
  });

  it(":tabm moves the page", () => {
    const { s, v } = four();
    const id = s.state.tabPages[2].id;
    v.keys(":tabm 0<CR>");
    expect(s.state.tabPages[0].id).toBe(id);
    expect(s.state.currentTab).toBe(0);
    v.keys(":tabm<CR>");
    expect(s.state.tabPages[3].id).toBe(id);
    v.keys(":tabm +1<CR>");
    expect(v.engine.lastFailed).toBe(true);
  });

  it(":tabs lists the pages in the pager", () => {
    const { v } = four();
    v.keys(":tabs<CR>");
    const message = v.engine.message;
    const text = typeof message === "object" ? JSON.stringify(message) : "";
    expect(text).toContain("Tab page 1");
    expect(text).toContain("Tab page 4");
    expect(text).toContain(">   c");
  });

  it("run once with N cursors", () => {
    const { s } = four();
    vim("|a|b|c", s).keys(":tabc<CR>");
    expect(s.state.tabPages).toHaveLength(3);
  });
});

describe("a number before :tabnew, file names", () => {
  const pathHere = (s: SessionStore) =>
    s.state.buffers.get(currentWindow(s.state).buffer)?.path;

  it(":{N}tabnew goes after page N, :0tabnew first, :$tabnew last", () => {
    const { s, v } = four();
    v.keys(":1tabnew<CR>");
    expect(s.state.tabPages).toHaveLength(5);
    expect(s.state.currentTab).toBe(1);
    v.keys(":0tabnew<CR>");
    expect(s.state.currentTab).toBe(0);
    v.keys(":$tabe x<CR>");
    expect(s.state.tabPages).toHaveLength(7);
    expect(s.state.currentTab).toBe(6);
    expect(pathHere(s)).toBe("/work/x");
    v.keys(":99tabnew<CR>");
    expect(s.state.currentTab).toBe(7);
  });

  it("% and # expand in the file argument", () => {
    const s = one();
    const v = vim("a‖bc", s);
    v.keys(":tabe %.bak<CR>");
    expect(pathHere(s)).toBe("/work/a.bak");
    v.keys(":tabnew #<CR>");
    expect(pathHere(s)).toBe("/work/a");
    v.keys(":tabnew #9<CR>");
    expect(JSON.stringify(v.engine.message)).toContain("E194");
  });

  it("run once with N cursors", () => {
    const s = one();
    const v = vim("|a|b|c", s);
    v.keys(":0tabnew<CR>");
    expect(s.state.tabPages).toHaveLength(2);
    expect(s.state.currentTab).toBe(0);
  });
});
