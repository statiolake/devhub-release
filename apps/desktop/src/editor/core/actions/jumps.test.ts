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
import { jumpList } from "../jumps";
import { vimWithVimKeys as vim } from "../vimKeys.testKit";

function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  return step.session;
}

const lines = (n: number) =>
  Array.from({ length: n }, (_, i) => `l${String(i + 1)}`).join("\n");

describe("CTRL-O CTRL-I <Tab>", () => {
  it("go back and forward along the jumps", () => {
    const v = vim(`|${lines(9)}`);
    v.keys("3G6G8G");
    v.keys("<C-o>").is(`${lines(5)}\n|l6\nl7\nl8\nl9`);
  });

  it("CTRL-O walks back to the start, CTRL-I and <Tab> forward again", () => {
    const v = vim("|a\nb\nc\nd\ne");
    v.keys("2G4G");
    v.keys("<C-o>").is("a\n|b\nc\nd\ne");
    v.keys("<C-o>").is("|a\nb\nc\nd\ne");
    v.keys("<C-i>").is("a\n|b\nc\nd\ne");
    v.keys("<Tab>").is("a\nb\nc\n|d\ne");
  });

  it("counts, and a move past either end fails", () => {
    const v = vim("|a\nb\nc\nd\ne");
    v.keys("2G3G4G");
    v.keys("3<C-o>").is("|a\nb\nc\nd\ne");
    v.keys("<C-o>");
    expect(v.engine.lastFailed).toBe(true);
    v.keys("2<C-i>").is("a\nb\n|c\nd\ne");
    v.keys("5<C-i>");
    expect(v.engine.lastFailed).toBe(true);
    v.is("a\nb\n|c\nd\ne");
  });

  it("with no jump yet CTRL-O fails", () => {
    const v = vim("|a\nb").keys("<C-o>");
    expect(v.engine.lastFailed).toBe(true);
    vim("|a\nb").keys("<C-i>");
  });

  it("a new jump after going back drops nothing but starts at the end", () => {
    const v = vim("|a\nb\nc\nd\ne");
    v.keys("2G4G<C-o><C-o>");
    v.keys("5G");
    v.keys("<C-o>").is("|a\nb\nc\nd\ne");
    v.keys("<C-o>").is("a\nb\nc\n|d\ne");
    v.keys("<C-o>").is("a\n|b\nc\nd\ne");
    v.keys("<C-o>");
    expect(v.engine.lastFailed).toBe(true);
    v.keys("<C-i>").is("a\nb\nc\n|d\ne");
  });

  it("an older entry on the same line is dropped", () => {
    const v = vim("|a\nb\nc\nd");
    v.keys("3G");
    v.keys("1G3G"); // 1: a (from 3), then 3, again from 1
    v.keys("<C-o>").is("|a\nb\nc\nd");
    v.keys("<C-o>");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("the entries follow edits", () => {
    const v = vim("|a\nb\nc\nd");
    v.keys("3GggOnew<Esc>");
    v.keys("<C-o>").is("new\na\nb\n|c\nd");
  });

  it("the entry keeps its column", () => {
    const v = vim("a|bc\nd\nef");
    v.keys("G<C-o>").is("a|bc\nd\nef");
  });

  it("N cursors: a jump records the primary, going back leaves one cursor", () => {
    const v = vim("|a\nb\n‖c\nd");
    v.keys("G").is("a\nb\nc\n|d");
    v.keys("<C-o>").is("a\nb\n|c\nd");
  });

  it("is not a motion: an operator waiting for it is cancelled", () => {
    const v = vim("|a\nb\nc").keys("G<C-o>").keys("jd<C-o>");
    v.is("a\n|b\nc");
  });
});

describe("g; g,", () => {
  it("go to the places of the changes", () => {
    const v = vim("|a\nb\nc\nd\ne");
    v.keys("xjjxjjx"); // changes on lines 1, 3, 5 (all emptied)
    v.keys("g;").is("\nb\n\nd\n|");
    v.keys("g;").is("\nb\n|\nd\n");
    v.keys("g;").is("|\nb\n\nd\n");
    v.keys("g,").is("\nb\n|\nd\n");
  });

  it("count, and the ends fail", () => {
    const v = vim("|abc\ndef\nghi\njkl");
    v.keys("xjxjxjx");
    v.keys("g;g;g;g;");
    expect(v.engine.lastFailed).toBe(false);
    v.keys("g;");
    expect(v.engine.lastFailed).toBe(true);
    expect(v.engine.message?.text).toBe("E662: 変更リストの先頭");
    v.keys("3g,");
    v.keys("g,");
    expect(v.engine.message?.text).toBe("E663: 変更リストの末尾");
  });

  it("an empty change list is E664", () => {
    const v = vim("|a").keys("g;");
    expect(v.engine.message?.text).toBe("E664: 変更リストが空です");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("changes on a line a few columns apart are one entry", () => {
    const v = vim("|abcdef\nxyz");
    v.keys("xlx"); // one line, close
    v.keys("jx");
    v.keys("g;").is("bdef\nx|z");
    v.keys("g;").is("b|def\nxz");
    v.keys("g;");
    expect(v.engine.lastFailed).toBe(true);
  });

  it("is a motion: dg; deletes up to the change", () => {
    vim("abc d|ef ghi").keys("x$dg;").is("abc d|i");
  });

  it("the entries follow edits", () => {
    const v = vim("|a\nb\nc");
    v.keys("jjxggOnew<Esc>");
    v.keys("g;g;").is("new\na\nb\n|");
  });

  it("g; goes where `. is: the first line a command changed", () => {
    vim("one\n|two\nthree\nfour")
      .keys(">jGg;")
      .is("one\n|    two\n    three\nfour");
  });

  it("N cursors: the primary's change is recorded", () => {
    const v = vim("|a\nb\n‖c\nd");
    v.keys("x");
    v.keys("G").keys("g;").is("\nb\n|\nd");
  });
});

describe(":jumps :changes", () => {
  it(":jumps lists the entries with the line text and the marker", () => {
    const v = vim("|one\n  two\nthree");
    v.keys("3G2G");
    v.keys(":jumps<CR>");
    expect(v.engine.message?.text).toBe(
      [
        " jump line  col file/text",
        "   2     1    0 one",
        "   1     3    0 three",
        ">",
      ].join("\n"),
    );
    v.keys("<C-o><C-o>").keys(":jumps<CR>");
    expect(v.engine.message?.text).toBe(
      [
        " jump line  col file/text",
        ">  0     1    0 one",
        "   1     3    0 three",
        "   2     2    0 two",
      ].join("\n"),
    );
    // More than one line: the page shows it in the `:jumps` output buffer.
    expect(v.engine.message?.output).toBe(":jumps");
  });

  it(":changes lists the change positions", () => {
    const v = vim("|abc\n  def\nghi");
    v.keys("xjjx");
    v.keys(":changes<CR>");
    expect(v.engine.message?.text).toBe(
      [
        "change line  col text",
        "    2     1    0 bc",
        "    1     3    0 hi",
        ">",
      ].join("\n"),
    );
  });

  it(":clearjumps empties the jump list", () => {
    const v = vim("|a\nb\nc").keys("3G:clearjumps<CR><C-o>");
    expect(v.engine.lastFailed).toBe(true);
  });
});

describe("a jump into another buffer", () => {
  function store(): SessionStore {
    let s = must(openPath(oneWindow(), { file: machineFile("a") }));
    s = must(openPath(s, { file: machineFile("b") }));
    s = must(editBuffer(s, { buffer: 1 }));
    s = withWindow(s, { ...currentWindow(s), alternate: undefined });
    return new SessionStore({ session: s, effects: [] });
  }

  it("CTRL-O to an entry of another buffer has the window show it, at the entry", () => {
    const s = store();
    const v = vim("|a\nb\nc", { session: s });
    // the list holds a position of buffer 2 (as after a jump there)
    v.keys("G");
    v.services?.state.set(jumpList, 1, {
      entries: [{ buffer: 2, pos: { lineNumber: 4, column: 2 } }],
      idx: 1,
    });
    v.keys("<C-o>");
    expect(currentBuffer(s.state).number).toBe(2);
    expect(
      currentWindow(s.state).cursorsByBuffer.get(2)?.cursors[0].head,
    ).toEqual({ lineNumber: 4, column: 2 });
    expect(currentWindow(s.state).cursorsByBuffer.get(1)).toBeDefined();
  });

  it(":jumps names the other buffer", () => {
    const s = store();
    const v = vim("|a\nb", { session: s });
    v.services?.state.set(jumpList, 1, {
      entries: [{ buffer: 2, pos: { lineNumber: 4, column: 2 } }],
      idx: 1,
    });
    v.keys(":jumps<CR>");
    expect(v.engine.message?.text).toContain("   1     4    1 b");
  });
});
