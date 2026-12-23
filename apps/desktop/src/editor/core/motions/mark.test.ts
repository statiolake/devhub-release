import { oneWindow } from "../tree.testKit";
import { machineFile } from "../../../model/workspaceFile";
import { describe, expect, it } from "vitest";
import { editBuffer } from "../../session/buffers";
import { SessionStore } from "../../session/host";
import {
  currentBuffer,
  currentWindow,
  withWindow,
  type Session,
  type SessionStep,
} from "../../session/model";
import { openPath } from "../../session/open";
import { fileMarks } from "../actions/marks";
import { jumpList } from "../jumps";
import { vim } from "../vim.testKit";

function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

describe("m ` '", () => {
  it("jump to a mark exactly and to its line", () => {
    vim("ab|cd\nef\ngh").keys("majj`a").is("ab|cd\nef\ngh");
    vim("  ab|cd\nef\ngh").keys("majj'a").is("  |abcd\nef\ngh");
    vim("a|b\ncd").keys("majj`a").is("a|b\ncd");
  });

  it("operators go to marks", () => {
    vim("ab|cd\nef\ngh").keys("mbjjd'b").is("|");
    vim("abc|def").keys("ma0d`a").is("|def");
    vim("ab|cd\nef\ngh").keys("majd'a").is("g|h");
  });

  it("marks follow edits and a deleted line takes its mark", () => {
    vim("x\nab|c").keys("maggOnew<Esc>`a").is("new\nx\nab|c");
    vim("ab|c").keys("ma0ix<Esc>`a").is("xab|c");
    const v = vim("a\n|b\nc").keys("madd`a");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("'' and `` go back to where the last jump came from", () => {
    vim("|a\nb\nc\nd").keys("3G``").is("|a\nb\nc\nd");
    vim("|a\nb\nc\nd").keys("3G''").is("|a\nb\nc\nd");
    vim("|a\nb").keys("`a").is("|a\nb");
  });

  it("unset and unknown marks fail", () => {
    const v = vim("a|b").keys("`z");
    expect(v.engine.lastFailed).toBe(true);
    v.is("a|b");
    expect(vim("a|b").keys("`#").engine.lastFailed).toBe(true);
    expect(vim("a|b").keys("m#").engine.lastFailed).toBe(true);
  });

  it("uppercase marks in this buffer", () => {
    vim("ab|cd\nef").keys("mAj0`A").is("ab|cd\nef");
    vim("x\nab|c").keys("mAggOy<Esc>`A").is("y\nx\nab|c");
  });

  it("N cursors: m stores the primary, a jump collapses to one cursor", () => {
    vim("a|b\ncd|e\nf").keys("ma").is("a|b\ncd|e\nf");
    vim("a|b\nc|d\ne").keys("ma").keys("G`a").is("a|b\ncd\ne");
    vim("a|b\ncd\n‖e".replace("‖", "|")).keys("majj").is("ab\ncd\n|e");
  });
});

describe("special marks", () => {
  it("`] is on the last line a change covers, blank or only cut into", () => {
    vim("|a\n\nb").keys("yjPgg`]").is("a\n|\na\n\nb");
    vim("|\tone\n\ttwo\n\tthree").keys("<2jgg`]").is("one\ntwo\nthre|e");
  });

  it("`[ `] and `. follow the last change", () => {
    vim("|abc\ndef").keys("ixyz<Esc>j0`.").is("xy|zabc\ndef");
    vim("|abc\ndef").keys("ixyz<Esc>j0`[").is("|xyzabc\ndef");
    vim("|abc\ndef").keys("ixyz<Esc>j0`]").is("xy|zabc\ndef");
    vim("a|bc\ndef").keys("xj0`.").is("a|c\ndef");
    vim("a|bcd\nef").keys("dwj`[").is("a|\nef".replace("a|", "|a"));
  });

  it("`. is where the first line a command changed starts", () => {
    vim("one\n|two\nthree\nfour")
      .keys(">jG`.")
      .is("one\n|    two\n    three\nfour");
    vim("|one\ntwo").keys("yyjpgg`.").is("one\ntwo\n|one");
    vim("|a.\nb.\nc").keys(":1,2s/\\./!/<CR>G`.").is("a|!\nb!\nc");
  });

  it("`[ and `] are the shifted lines whole, whichever of them moved", () => {
    vim("|one\n\n\ttwo\nx").keys("<3jG`]").is("one\n\ntwo\n|x");
    vim("one\n|  two\n\tthree")
      .keys(":2,3><CR>gg`]")
      .is("one\n      two\n        thre|e");
    vim("one\n|  two\nthree").keys(">>G`[").is("one\n|      two\nthree");
    // A later change is its own.
    vim("|one\ntwo").keys(">>jxgg`]").is("    one\n|wo");
  });

  it("`^ and gi: where insert mode stopped", () => {
    vim("|abc\ndef").keys("ixy<Esc>j0`^").is("xy|abc\ndef");
    vim("|abc\ndef").keys("ixy<Esc>jgiz<Esc>").is("xy|zabc\ndef");
    vim("|abc\ndef").keys("gix<Esc>").is("|xabc\ndef");
    vim("|abc\ndef").keys("Ax<Esc>jgiy<Esc>").is("abcx|y\ndef");
    vim("a|b\nc|d").keys("ix<Esc>`^").is("ax|b\ncxd");
  });

  it("`< and `> are the last visual selection", () => {
    vim("a[bc]def").keys("<Esc>0`<").is("a|bcdef");
    vim("a[bc]def").keys("<Esc>0`>").is("ab|cdef");
    vim("a[bc]def").keys("<Esc>$'>").is("|abcdef");
    vim("ab[c]def").keys("<Esc>`<").is("ab|cdef");
  });
});

describe("a file mark in another buffer", () => {
  function store(): SessionStore {
    let s = must(openPath(oneWindow(), { file: machineFile("a") }));
    s = must(openPath(s, { file: machineFile("b") }));
    s = must(editBuffer(s, { buffer: 1 }));
    s = withWindow(s, { ...currentWindow(s), alternate: undefined });
    return new SessionStore({ session: s, effects: [] });
  }
  const markIn2 = new Map([
    ["A", { buffer: 2, pos: { lineNumber: 3, column: 2 } }],
  ]);

  it("`A has the window show it, at the mark; the jump is on the list", () => {
    const s = store();
    const v = vim("a|b\ncd", { session: s });
    v.services?.state.set(fileMarks, 1, markIn2);
    v.keys("`A");
    expect(v.engine.lastFailed).toBe(false);
    expect(currentBuffer(s.state).number).toBe(2);
    const win = currentWindow(s.state);
    expect(win.cursorsByBuffer.get(2)?.cursors[0].head).toEqual({
      lineNumber: 3,
      column: 2,
    });
    // the window comes back to where it was in buffer 1
    expect(win.cursorsByBuffer.get(1)?.cursors[0].head).toEqual({
      lineNumber: 1,
      column: 2,
    });
    expect(v.services?.state.get(jumpList, 1).entries.at(-1)).toEqual({
      buffer: 1,
      pos: { lineNumber: 1, column: 2 },
    });
  });

  it("'A goes to the mark's line, with N cursors too", () => {
    const s = store();
    const v = vim("a|b\nc|d", { session: s });
    v.services?.state.set(fileMarks, 1, markIn2);
    v.keys("'A");
    expect(currentBuffer(s.state).number).toBe(2);
    expect(
      currentWindow(s.state).cursorsByBuffer.get(2)?.cursors[0].head,
    ).toEqual({ lineNumber: 3, column: 1 });
  });

  it("after an operator or in visual mode it is E20, as Vim's", () => {
    const s = store();
    const v = vim("a|b\ncd", { session: s });
    v.services?.state.set(fileMarks, 1, markIn2);
    v.keys("d`A").is("a|b\ncd");
    expect(v.engine.message?.text).toBe("E20: マークが設定されていません");
    v.keys("v`A");
    expect(v.engine.message?.text).toBe("E20: マークが設定されていません");
    expect(currentBuffer(s.state).number).toBe(1);
  });

  it("a mark whose buffer is gone beeps", () => {
    const s = store();
    const v = vim("a|b", { session: s });
    v.services?.state.set(
      fileMarks,
      1,
      new Map([["A", { buffer: 9, pos: { lineNumber: 1, column: 1 } }]]),
    );
    v.keys("`A");
    expect(v.engine.lastFailed).toBe(true);
    expect(currentBuffer(s.state).number).toBe(1);
  });
});
