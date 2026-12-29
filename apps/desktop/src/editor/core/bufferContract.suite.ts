/**
 * The `TextBuffer` contract (`buffer.ts`), as cases any runner can run:
 * against `StringBuffer` (`stringBuffer.test.ts`), and against
 * `MonacoBuffer` over a real `ITextModel` (`monaco/buffer.test.ts`). It
 * imports no test framework: a case is a name and a function that throws on
 * a failure.
 */

import type { Eol } from "../../model/eol";
import type { ContentChange, TextBuffer } from "./buffer";
import type { CursorPlaces, Range, TextEdit } from "./types";
import { caret } from "./types";
import { edit, p } from "./notation.testKit";

export interface BufferMaker {
  (text: string, init?: { readonly defaultEOL?: Eol }): TextBuffer;
}

export interface ContractCase {
  readonly name: string;
  readonly run: () => void;
}

// ---- assertions -------------------------------------------------------------

/** JSON with the keys sorted, so two equal shapes print the same. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : v,
  );
}

function eq(actual: unknown, expected: unknown, what: string): void {
  const a = canonical(actual);
  const e = canonical(expected);
  if (a !== e) throw new Error(`${what}:\n  expected ${e}\n  actual   ${a}`);
}

function throws(run: () => unknown, what: string): void {
  try {
    run();
  } catch {
    return;
  }
  throw new Error(`${what}: expected it to throw`);
}

function r(sl: number, sc: number, el: number, ec: number): Range {
  return {
    startLineNumber: sl,
    startColumn: sc,
    endLineNumber: el,
    endColumn: ec,
  };
}

/** One cursor, no selection. */
function at(line: number, column: number): CursorPlaces {
  return { cursors: [caret(p(line, column))], primary: 0 };
}

function places(...heads: [number, number][]): CursorPlaces {
  return { cursors: heads.map(([l, c]) => caret(p(l, c))), primary: 0 };
}

/** A batch from one cursor, ending with the cursor at `after`. */
function push(
  buffer: TextBuffer,
  edits: readonly TextEdit[],
  before: CursorPlaces = at(1, 1),
  after: CursorPlaces = before,
): readonly TextEdit[] {
  let inverse: readonly TextEdit[] = [];
  buffer.pushEditOperations(before, edits, (given) => {
    inverse = given;
    return after;
  });
  return inverse;
}

function events(buffer: TextBuffer): ContentChange[] {
  const seen: ContentChange[] = [];
  buffer.onDidChangeContent((change) => seen.push(change));
  return seen;
}

/** Apply an event's changes, in order, to the text before it. */
function applyChange(text: string, change: ContentChange): string {
  return change.changes.reduce(
    (value, c) =>
      value.slice(0, c.rangeOffset) +
      c.text +
      value.slice(c.rangeOffset + c.rangeLength),
    text,
  );
}

function lines(buffer: TextBuffer): string[] {
  return Array.from({ length: buffer.getLineCount() }, (_, i) =>
    buffer.getLineContent(i + 1),
  );
}

// ---- the cases --------------------------------------------------------------

export function bufferContract(make: BufferMaker): ContractCase[] {
  const cases: ContractCase[] = [];
  const it = (name: string, run: () => void) => cases.push({ name, run });

  it("reads lines, columns and ranges", () => {
    const b = make("ab\n😀c\n");
    eq(lines(b), ["ab", "😀c", ""], "lines");
    eq(b.getLineMaxColumn(2), 4, "max column (UTF-16)");
    eq(b.getLineMaxColumn(3), 1, "an empty last line");
    eq(b.getValueInRange(r(1, 2, 2, 3)), "b\n😀", "a range across lines");
    eq(b.getValue(), "ab\n😀c\n", "the value");
    throws(() => b.getValueInRange(r(1, 1, 4, 1)), "a range past the end");
  });

  it("line ends: CRLF when most breaks are, LF otherwise, the default with none", () => {
    eq(make("a\r\nb").getEOL(), "\r\n", "CRLF");
    eq(make("a\nb").getEOL(), "\n", "LF");
    eq(make("a\r\nb\nc\r\n").getEOL(), "\r\n", "two of three are CRLF");
    eq(make("a\r\nb\nc\n").getEOL(), "\n", "one of three is CRLF");
    eq(make("abc").getEOL(), "\n", "none: LF");
    eq(
      make("abc", { defaultEOL: "\r\n" }).getEOL(),
      "\r\n",
      "none: the default",
    );
    const mixed = make("a\r\nb\nc\r\n");
    eq(lines(mixed), ["a", "b", "c", ""], "every break is a line end");
    eq(mixed.getValue(), "a\r\nb\r\nc\r\n", "in the buffer's EOL");
    eq(mixed.getValueInRange(r(1, 1, 2, 2)), "a\r\nb", "a range reads CRLF");
  });

  it("an inserted line end is the buffer's", () => {
    const lf = make("ab");
    push(lf, [edit(r(1, 2, 1, 2), "x\r\ny\rz")]);
    eq(lines(lf), ["ax", "y", "zb"], "LF buffer");
    const crlf = make("a\r\nb");
    push(crlf, [edit(r(1, 2, 1, 2), "\n")]);
    eq(crlf.getValue(), "a\r\n\r\nb", "CRLF buffer");
  });

  it("indent options", () => {
    const b = make("");
    eq(
      b.getOptions(),
      { tabSize: 4, indentSize: 4, insertSpaces: true },
      "Monaco's defaults",
    );
    b.updateOptions({ tabSize: 8, insertSpaces: false });
    eq(
      b.getOptions(),
      { tabSize: 8, indentSize: 8, insertSpaces: false },
      "the indent size follows the tab size",
    );
    b.updateOptions({ indentSize: 2 });
    b.updateOptions({ tabSize: 3 });
    eq(
      b.getOptions(),
      { tabSize: 3, indentSize: 2, insertSpaces: false },
      "until it is set",
    );
  });

  it("a batch: every range in the coordinates before it, inserts at one place in order", () => {
    const b = make("abcd\nefgh");
    push(b, [
      edit(r(2, 2, 2, 4), "X"),
      edit(r(1, 1, 1, 1), "1"),
      edit(r(1, 1, 1, 1), "2"),
      edit(r(1, 3, 2, 1), ""),
    ]);
    eq(b.getValue(), "12abeXh", "the text after");
  });

  it("versions: a change raises both by one, an empty insert neither", () => {
    const b = make("abc");
    eq([b.getVersionId(), b.getAlternativeVersionId()], [1, 1], "at first");
    push(b, [edit(r(1, 1, 1, 2), "a")]);
    eq(
      [b.getVersionId(), b.getAlternativeVersionId()],
      [2, 2],
      "a replace with the same text is a change",
    );
    push(b, [edit(r(1, 2, 1, 2), "")]);
    eq(
      [b.getVersionId(), b.getAlternativeVersionId()],
      [2, 2],
      "an empty insert is none",
    );
    push(b, [edit(r(1, 2, 1, 2), "x"), edit(r(1, 3, 1, 3), "y")]);
    eq(
      [b.getVersionId(), b.getAlternativeVersionId()],
      [3, 3],
      "one batch is one version",
    );
  });

  it("the inverse edits: after-coordinates, in the order given when no ranges touch", () => {
    const b = make("hello world");
    const inverse = push(b, [
      edit(r(1, 7, 1, 12), "there"),
      edit(r(1, 1, 1, 1), ">> "),
    ]);
    eq(b.getValue(), ">> hello there", "the text");
    eq(
      inverse,
      [edit(r(1, 10, 1, 15), "world"), edit(r(1, 1, 1, 4), "")],
      "the inverse edits",
    );
  });

  it("the inverse edits: in buffer order when two ranges touch", () => {
    const b = make("abc");
    const inverse = push(b, [
      edit(r(1, 3, 1, 3), "Z"),
      edit(r(1, 2, 1, 3), ""),
    ]);
    eq(b.getValue(), "aZc", "the text");
    eq(
      inverse,
      [edit(r(1, 2, 1, 2), "b"), edit(r(1, 2, 1, 3), "")],
      "the inverse edits",
    );
  });

  it("the inverse edits across lines", () => {
    const b = make("ab\ncd");
    const inverse = push(b, [
      edit(r(1, 2, 1, 2), "x\ny"),
      edit(r(2, 1, 2, 2), ""),
    ]);
    eq(b.getValue(), "ax\nyb\nd", "the text");
    eq(
      inverse,
      [edit(r(1, 2, 2, 2), ""), edit(r(3, 1, 3, 1), "c")],
      "the inverse edits",
    );
  });

  it("an edit that is not a valid range, or two that overlap, throw and change nothing", () => {
    const b = make("ab😀\ncd");
    const seen = events(b);
    const bad: TextEdit[][] = [
      [edit(r(0, 1, 1, 1), "x")],
      [edit(r(3, 1, 3, 1), "x")],
      [edit(r(1, 1, 1, 6), "x")],
      [edit(r(1, 0, 1, 1), "x")],
      [edit(r(1, 2, 1, 1), "x")],
      [edit(r(2, 1, 1, 2), "x")],
      [edit(r(1, 4, 1, 4), "x")],
      [edit(r(1, 1, 1.5, 1), "x")],
      [edit(r(1, 1, 1, 3), "x"), edit(r(1, 2, 2, 1), "y")],
      [edit(r(1, 1, 2, 3), ""), edit(r(2, 1, 2, 1), "y")],
    ];
    for (const edits of bad) {
      throws(() => push(b, edits), `edits ${JSON.stringify(edits)}`);
    }
    eq(b.getValue(), "ab😀\ncd", "the text");
    eq(b.getVersionId(), 1, "the version");
    eq(seen, [], "no event");
    eq(b.undo(), undefined, "nothing to undo");
  });

  it("cursors given to a batch are in normal form", () => {
    const b = make("abc\ndef");
    const bad: CursorPlaces[] = [
      { cursors: [], primary: 0 },
      { cursors: [caret(p(1, 1))], primary: 1 },
      places([1, 3], [1, 2]),
      places([1, 2], [1, 2]),
      places([3, 1]),
      places([1, 5]),
    ];
    for (const before of bad) {
      throws(
        () => push(b, [edit(r(1, 1, 1, 1), "x")], before, at(1, 1)),
        `before ${JSON.stringify(before)}`,
      );
    }
    eq(b.getValue(), "abc\ndef", "the text");
    throws(
      () =>
        push(b, [edit(r(1, 1, 1, 1), "x")], at(1, 1), places([2, 1], [1, 1])),
      "cursors after, not in normal form",
    );
  });

  it("one event per batch, its changes from the end of the buffer, after the cursors after", () => {
    const b = make("abc\r\ndef");
    const order: string[] = [];
    const seen = events(b);
    b.onDidChangeContent(() => order.push("event"));
    b.pushEditOperations(
      at(1, 1),
      [
        edit(r(1, 1, 1, 2), "X"),
        edit(r(2, 2, 2, 3), "Y\nZ"),
        edit(r(1, 3, 1, 3), ""),
      ],
      () => {
        order.push("cursors");
        return at(1, 1);
      },
    );
    eq(order, ["cursors", "event"], "the event comes after the cursors");
    eq(
      seen,
      [
        {
          versionId: 2,
          eol: "\r\n",
          isUndoing: false,
          isRedoing: false,
          changes: [
            {
              range: r(2, 2, 2, 3),
              rangeOffset: 6,
              rangeLength: 1,
              text: "Y\r\nZ",
            },
            { range: r(1, 1, 1, 2), rangeOffset: 0, rangeLength: 1, text: "X" },
          ],
        },
      ],
      "the event",
    );
    push(b, [edit(r(1, 1, 1, 1), "")]);
    eq(seen.length, 1, "an empty insert has no event");
  });

  it("a listener disposed hears nothing more", () => {
    const b = make("a");
    const seen: number[] = [];
    const listening = b.onDidChangeContent((c) => seen.push(c.versionId));
    push(b, [edit(r(1, 1, 1, 1), "x")]);
    listening.dispose();
    push(b, [edit(r(1, 1, 1, 1), "y")]);
    eq(seen, [2], "versions heard");
  });

  it("undo and redo: one group per stack element, its first cursors before and last cursors after", () => {
    const b = make("abc");
    push(b, [edit(r(1, 4, 1, 4), "1")], at(1, 2), at(1, 4));
    push(b, [edit(r(1, 5, 1, 5), "2")], at(1, 4), at(1, 5));
    b.pushStackElement();
    push(b, [edit(r(1, 1, 1, 1), "0")], at(1, 1), at(1, 2));
    b.pushStackElement();
    eq(b.getValue(), "0abc12", "after three batches");
    eq(b.undo(), at(1, 1), "the second group's cursors before");
    eq(b.getValue(), "abc12", "undone once");
    eq(b.undo(), at(1, 2), "the first group's first cursors before");
    eq(b.getValue(), "abc", "undone twice");
    eq(b.undo(), undefined, "nothing more to undo");
    eq(b.getValue(), "abc", "unchanged");
    eq(b.redo(), at(1, 5), "the first group's last cursors after");
    eq(b.getValue(), "abc12", "redone once");
    eq(b.redo(), at(1, 2), "the second group's cursors after");
    eq(b.redo(), undefined, "nothing more to redo");
    eq(b.getValue(), "0abc12", "redone twice");
  });

  it("undo and redo go over a group whose changes cancel out", () => {
    const b = make("abc");
    push(b, [edit(r(1, 4, 1, 4), "1")], at(1, 2), at(1, 4));
    b.pushStackElement();
    push(b, [edit(r(1, 1, 1, 2), "x")], at(1, 1), at(1, 2));
    push(b, [edit(r(1, 1, 1, 2), "a")], at(1, 2), at(1, 1));
    b.pushStackElement();
    eq(b.undo(), at(1, 2), "the cursors before the group that did change");
    eq(b.getValue(), "abc", "undone");
    eq(b.undo(), undefined, "nothing more to undo");
    eq(b.redo(), at(1, 4), "the cursors after it");
    eq(b.redo(), undefined, "nothing more to redo");
    eq(b.getValue(), "abc1", "redone");
  });

  it("undo closes the open group; a batch after an undo drops the redo stack", () => {
    const b = make("abc");
    push(b, [edit(r(1, 1, 1, 1), "x")], at(1, 1), at(1, 2));
    eq(b.undo(), at(1, 1), "the open group undone");
    eq(b.redo(), at(1, 2), "and redone");
    push(b, [edit(r(1, 1, 1, 1), "y")], at(1, 1), at(1, 2));
    eq(b.getValue(), "yxabc", "a new batch");
    eq(b.undo(), at(1, 1), "undoes only the new batch");
    eq(b.getValue(), "xabc", "the redone batch stays");
    push(b, [edit(r(1, 1, 1, 1), "z")]);
    eq(b.redo(), undefined, "the redo stack is gone");
  });

  it("a batch of empty inserts changes nothing and makes no undo group", () => {
    const b = make("abc");
    const seen = events(b);
    const inverse = push(
      b,
      [edit(r(1, 3, 1, 3), ""), edit(r(1, 2, 1, 2), "")],
      at(1, 2),
      at(1, 3),
    );
    eq(
      inverse,
      [edit(r(1, 3, 1, 3), ""), edit(r(1, 2, 1, 2), "")],
      "the inverse edits",
    );
    eq([b.getVersionId(), seen.length], [1, 0], "no version, no event");
    eq(b.undo(), undefined, "no undo group");
  });

  it("versions through undo and redo: the alternative id comes back", () => {
    const b = make("abc");
    const seen = events(b);
    push(b, [edit(r(1, 1, 1, 2), "X")]);
    b.pushStackElement();
    push(b, [edit(r(1, 3, 1, 4), "Y")]);
    b.pushStackElement();
    eq([b.getVersionId(), b.getAlternativeVersionId()], [3, 3], "two batches");
    b.undo();
    eq([b.getVersionId(), b.getAlternativeVersionId()], [4, 2], "undone once");
    b.undo();
    eq(
      [b.getVersionId(), b.getAlternativeVersionId()],
      [5, 1],
      "undone to the start",
    );
    b.redo();
    eq([b.getVersionId(), b.getAlternativeVersionId()], [6, 2], "redone once");
    eq(
      seen.map((c) => [c.versionId, c.isUndoing, c.isRedoing]),
      [
        [2, false, false],
        [3, false, false],
        [4, true, false],
        [5, true, false],
        [6, false, true],
      ],
      "the events",
    );
  });

  it("an undo or redo event's changes, applied in order, give the text after", () => {
    const b = make("one\ntwo\nthree");
    const seen = events(b);
    let text = b.getValue();
    push(b, [edit(r(1, 1, 1, 4), "1"), edit(r(3, 1, 3, 1), "3:")]);
    push(b, [edit(r(2, 1, 3, 1), "")]);
    b.pushStackElement();
    const states = [b.getValue()];
    b.undo();
    states.push(b.getValue());
    b.redo();
    states.push(b.getValue());
    eq(states, ["1\n3:three", "one\ntwo\nthree", "1\n3:three"], "the texts");
    for (const change of seen) text = applyChange(text, change);
    eq(text, b.getValue(), "the events replayed");
  });

  it("a thousand edits or more are one change", () => {
    const b = make(Array.from({ length: 1000 }, () => "a").join("\n"));
    const seen = events(b);
    const inverse = push(
      b,
      Array.from({ length: 1000 }, (_, i) => edit(r(i + 1, 1, i + 1, 1), "x")),
    );
    eq(b.getLineContent(1000), "xa", "the text");
    eq(seen[0]?.changes.length, 1, "one change");
    eq(inverse.length, 1, "one inverse edit");
    b.undo();
    eq(b.getLineContent(1000), "a", "undone");
  });

  it("undo and redo restore several cursors and the primary", () => {
    const b = make("ab\ncd\nef");
    const before: CursorPlaces = {
      cursors: [
        caret(p(1, 2)),
        caret(p(2, 2)),
        { head: p(3, 3), anchor: p(3, 1) },
      ],
      primary: 1,
    };
    const after: CursorPlaces = {
      cursors: [caret(p(1, 3)), caret(p(2, 3)), caret(p(3, 2))],
      primary: 2,
    };
    push(
      b,
      [
        edit(r(1, 2, 1, 2), "x"),
        edit(r(2, 2, 2, 2), "x"),
        edit(r(3, 1, 3, 3), "x"),
      ],
      before,
      after,
    );
    eq(b.undo(), before, "the cursors before");
    eq(b.redo(), after, "the cursors after");
  });

  return cases;
}
