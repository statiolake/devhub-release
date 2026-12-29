/**
 * A read-only buffer (the session's `readOnly`: a file that could not be
 * read, P2's result list) is not modifiable: every change is refused with
 * E21, as Vim's 'nomodifiable'; reading it (motions, yanks, search) works.
 */

import { errorMessage } from "./engineCore";
import { updateBuffer } from "../session/buffers";
import { vimError } from "../../model/vimErrors";
import { machineFile } from "../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { SessionStore } from "../session/host";
import {
  bufferOf,
  changeableBy,
  emptySession,
  type BufferEntry,
} from "../session/model";
import { openPath } from "../session/open";
import { vim } from "./vim.testKit";

/** Buffer 1 as the file `/work/a.txt`, with `of` it. */
function fileWith(of: Partial<BufferEntry>): SessionStore {
  let s = openPath(emptySession("/work").session, {
    file: machineFile("a.txt"),
  }).session;
  s = { ...s, buffers: new Map([[1, { ...bufferOf(s, 1), ...of }]]) };
  return new SessionStore({ session: s, effects: [] });
}

const readOnly = () => fileWith({ readOnly: true });

const E21 = errorMessage(vimError.notModifiable());

describe("a read-only buffer", () => {
  it.each([
    ["x", "x"],
    ["dd", "dd"],
    ["p after yy", "yyp"],
    ["P after yy", "yyP"],
    ["i", "i"],
    ["A", "A"],
    ["o", "o"],
    ["cw", "cw"],
    ["r", "rx"],
    ["~", "~"],
    [">>", ">>"],
    ["J", "J"],
    [":s", ":s/a/b/<CR>"],
    [":d", ":d<CR>"],
    [":normal x", ":normal x<CR>"],
  ])("refuses %s with E21 at N cursors, nothing changed", (_, keys) => {
    const v = vim("|ab\n|cd\nef", { session: readOnly() }).keys(keys);
    expect(v.engine.message).toEqual(E21);
    expect(v.mode).toBe("normal");
    v.is("|ab\n|cd\nef");
  });

  it.each(["list", "preview", "lspTrace", "files"] as const)(
    "a buffer that holds no text of the person's is one: %s",
    (kind) => {
      const v = vim("|ab", {
        session: fileWith({ kind, ...changeableBy(kind) }),
      }).keys("x");
      expect(v.engine.message).toEqual(E21);
      v.is("|ab");
    },
  );

  it("refuses a visual operator, and the visual mode ends", () => {
    const v = vim("|ab\n|cd\nef", { session: readOnly() }).keys("vld");
    expect(v.engine.message).toEqual(E21);
    expect(v.mode).toBe("normal");
    expect(v.buffer.getValue()).toBe("ab\ncd\nef");
  });

  it("refuses a visual c without entering insert mode", () => {
    const v = vim("|ab\ncd", { session: readOnly() }).keys("vlc");
    expect(v.engine.message).toEqual(E21);
    expect(v.mode).toBe("normal");
    expect(v.buffer.getValue()).toBe("ab\ncd");
  });

  it("refuses u and CTRL-R", () => {
    const v = vim("|ab", { session: readOnly() }).keys("u");
    expect(v.engine.message).toEqual(E21);
    v.keys("<C-r>");
    expect(v.engine.message).toEqual(E21);
  });

  it.each([
    ["u", "u"],
    [":undo", ":undo<CR>"],
  ])("refuses %s of a change made before it was read-only", (_, keys) => {
    const session = new SessionStore({
      session: openPath(emptySession("/work").session, {
        file: machineFile("a.txt"),
      }).session,
      effects: [],
    });
    const v = vim("|ab", { session }).keys("x").is("|b");
    session.apply({
      session: updateBuffer(session.state, 1, { readOnly: true }),
      effects: [],
    });
    v.keys(keys).is("|b");
    expect(v.engine.message).toEqual(E21);
  });

  it("refuses :r", () => {
    const store = readOnly();
    const v = vim("|ab", { session: store }).keys(":r other.txt<CR>");
    expect(v.engine.message).toEqual(E21);
    expect(store.effects.some((e) => e.type === "readFileInto")).toBe(false);
  });

  it("a macro stops at the change it refuses", () => {
    const v = vim("|ab\ncd\nef", { session: readOnly() });
    v.engine.handleKey("q");
    v.keys("ajxq");
    // `qa` then `j` `x` (refused) `q`: what was typed is recorded.
    v.keys("gg@a");
    expect(v.engine.message).toEqual(E21);
    v.is("ab\n|cd\nef");
  });

  it("motions, yanks and search work", () => {
    const v = vim("|ab\ncd\nef", { session: readOnly() }).keys("jyy/e<CR>");
    expect(v.engine.message?.error ?? false).toBe(false);
    v.is("ab\ncd\n|ef");
    expect(v.register('"')).toEqual({ type: "line", values: [["cd"]] });
  });

  it(". of a change made before is refused", () => {
    const store = readOnly();
    const v = vim("|ab\ncd", { session: store });
    store.update((s) => updateBuffer(s, 1, { readOnly: undefined }));
    v.keys("x");
    store.update((s) => updateBuffer(s, 1, { readOnly: true }));
    v.keys("j.");
    expect(v.engine.message).toEqual(E21);
    v.is("b\n|cd");
  });

  it("a buffer that is not read-only changes", () => {
    const store = readOnly();
    store.update((s) => updateBuffer(s, 1, { readOnly: undefined }));
    vim("|ab", { session: store }).keys("x").is("|b");
  });
});
