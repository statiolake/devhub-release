/**
 * What a `WindowView` does to the text at its cursors, and what it folds:
 * run by Monaco's view and by the fake one the engine's tests stand on
 * (`FakeView`), so the fake cannot say another thing than Monaco does. The
 * geometry of a drawn window is the Electron tests' (`test/editor/`): jsdom
 * measures nothing.
 */

import type { IndentOptions } from "./buffer";
import { describe, expect, it } from "vitest";
import type { WindowView } from "./view";

export interface ViewOn extends Partial<IndentOptions> {
  /** The text is of a language whose blocks end by indentation. */
  readonly offSide?: boolean;
}

/** A view on `text`, and the text as it is now. */
export type MakeView = (
  text: string,
  options: ViewOn,
) => { readonly view: WindowView; text(): string };

type At = readonly [line: number, column: number];

export function describeView(name: string, make: MakeView): void {
  /** `text` with a cursor at each of `at`, the insert keys pressed. */
  const inserting = (text: string, at: readonly At[], options: ViewOn = {}) => {
    const made = make(text, { tabSize: 4, insertSpaces: true, ...options });
    made.view.showCursors(
      {
        cursors: at.map(([lineNumber, column]) => ({
          head: { lineNumber, column },
          anchor: { lineNumber, column },
          wantX: 0,
        })),
        primary: 0,
      },
      "insert",
    );
    return {
      insert: made.view.insert,
      text: made.text,
      at: (): readonly At[] =>
        made.view.insert
          .cursors()
          .cursors.map(({ head }) => [head.lineNumber, head.column]),
    };
  };
  const folds = (text: string, options: ViewOn = {}) => {
    const { view } = make(text, { tabSize: 4, insertSpaces: true, ...options });
    return view.folding.regions().map((one) => [one.start, one.end]);
  };

  describe(name, () => {
    it("types at every cursor, and each stands after what it typed", () => {
      const e = inserting("ab\ncd", [
        [1, 2],
        [2, 3],
      ]);
      e.insert.type("xy");
      expect(e.text()).toBe("axyb\ncdxy");
      expect(e.at()).toEqual([
        [1, 4],
        [2, 5],
      ]);
    });

    it("keeps on a new line the indent before the cursor", () => {
      const e = inserting("    ab", [[1, 6]]);
      e.insert.newline();
      expect(e.text()).toBe("    a\n    b");
      expect(e.at()).toEqual([[2, 5]]);
      const inside = inserting("    ab", [[1, 3]]);
      inside.insert.newline();
      expect(inside.text().split("\n")[0]).toBe("  ");
      expect(inside.at()).toEqual([[2, 3]]);
    });

    it("breaks a line in the place of the blanks after a cursor", () => {
      const e = inserting("  a  b", [[1, 4]]);
      e.insert.newline();
      expect(e.text()).toBe("  a\n  b");
      expect(e.at()).toEqual([[2, 3]]);
      const two = inserting("a   b   c", [
        [1, 3],
        [1, 6],
      ]);
      two.insert.newline();
      expect(two.text()).toBe("a \nb\nc");
      expect(two.at()).toEqual([
        [2, 1],
        [3, 1],
      ]);
      const near = inserting("a   b", [
        [1, 2],
        [1, 4],
      ]);
      near.insert.newline();
      expect(near.text()).toBe("a\n\nb");
    });

    // The tab width is not the indent width.
    it.each([
      ["\tab", [[1, 3]], true, "\ta\n        b", [[2, 9]]],
      ["\tab", [[1, 3]], false, "\ta\n\tb", [[2, 2]]],
      ["    ab", [[1, 6]], false, "    a\n    b", [[2, 5]]],
      ["  \tab", [[1, 5]], false, "  \ta\n\tb", [[2, 2]]],
      ["\t  ab", [[1, 5]], true, "\t  a\n          b", [[2, 11]]],
      [
        "\tab\n\tcd",
        [
          [1, 3],
          [2, 3],
        ],
        true,
        "\ta\n        b\n\tc\n        d",
        [
          [2, 9],
          [4, 9],
        ],
      ],
    ] as const)(
      "keeps on a new line the width of the indent of %j at %j, spaces: %j",
      (text, at, insertSpaces, after, places) => {
        const e = inserting(text, at, {
          tabSize: 8,
          indentSize: 2,
          insertSpaces,
        });
        e.insert.newline();
        expect(e.text()).toBe(after);
        expect(e.at()).toEqual(places);
      },
    );

    it("deletes a character to the left, and joins with the line above", () => {
      const e = inserting("ab\ncd", [[2, 2]]);
      e.insert.deleteLeft();
      expect(e.text()).toBe("ab\nd");
      e.insert.deleteLeft();
      expect(e.text()).toBe("abd");
      expect(e.at()).toEqual([[1, 3]]);
      const first = inserting("ab", [[1, 1]]);
      first.insert.deleteLeft();
      expect(first.text()).toBe("ab");
    });

    it.each([
      ["        a", 9, "    a"],
      ["      a", 7, "    a"],
      ["      a", 4, "   a"],
      ["\t\ta", 3, "\ta"],
      ["\t  a", 4, "\ta"],
    ])(
      "deletes the indent of %j at column %i to the stop before",
      (before, column, after) => {
        const e = inserting(before, [[1, column]]);
        e.insert.deleteLeft();
        expect(e.text()).toBe(after);
      },
    );

    it("deletes an emoji whole", () => {
      const left = inserting("a👍🏽b", [[1, 6]]);
      left.insert.deleteLeft();
      expect([left.text(), left.at()]).toEqual(["ab", [[1, 2]]]);
      const right = inserting("a👍🏽b", [[1, 2]]);
      right.insert.deleteRight();
      expect(right.text()).toBe("ab");
    });

    it("deletes a character to the right, and joins with the line below", () => {
      const e = inserting("ab\ncd", [[1, 2]]);
      e.insert.deleteRight();
      expect(e.text()).toBe("a\ncd");
      e.insert.deleteRight();
      expect(e.text()).toBe("acd");
      const last = inserting("ab", [[1, 3]]);
      last.insert.deleteRight();
      expect(last.text()).toBe("ab");
    });

    it("tabs to the next stop, past a tab and a wide character too", () => {
      const e = inserting("a", [[1, 2]]);
      e.insert.tab();
      expect(e.text()).toBe("a   ");
      e.insert.tab();
      expect(e.text()).toBe("a       ");
      const tabbed = inserting("\ta", [[1, 3]]);
      tabbed.insert.tab();
      expect(tabbed.text()).toBe("\ta   ");
      const wide = inserting("漢", [[1, 2]]);
      wide.insert.tab();
      expect(wide.text()).toBe("漢  ");
      const tabs = inserting("a", [[1, 2]], { insertSpaces: false });
      tabs.insert.tab();
      expect(tabs.text()).toBe("a\t");
    });

    it.each([
      ["        a", "    a"],
      ["      a", "    a"],
      ["  a", "a"],
      // In the indent the options say, whatever it was written in.
      ["\t\ta", "    a"],
      ["\t\ta", "\ta", false],
      ["      a", "\ta", false],
      ["a", "a"],
    ])("outdents %j to %j", (before, after, insertSpaces = true) => {
      const e = inserting(before, [[1, before.length + 1]], { insertSpaces });
      e.insert.outdent();
      expect(e.text()).toBe(after);
      expect(e.at()).toEqual([[1, after.length + 1]]);
    });

    it("folds what is indented past a line, to before the next line that is not", () => {
      expect(folds("a\n  b\n  c\nd")).toEqual([[1, 3]]);
      expect(folds("a {\n  b {\n    c\n  }\n}")).toEqual([
        [1, 4],
        [2, 3],
      ]);
      expect(folds("a\n\n  b\n\n  c\n\nd")).toEqual([[1, 6]]);
      expect(folds("a\n  b\n\n")).toEqual([[1, 4]]);
      expect(folds("a\n\tb\n    c\nd")).toEqual([[1, 3]]);
      expect(folds("a\nb\n")).toEqual([]);
    });

    it("ends a fold before its last blank lines where blocks end by indentation", () => {
      const offSide = { offSide: true };
      expect(folds("a\n\n  b\n\n  c\n\nd", offSide)).toEqual([[1, 5]]);
      expect(folds("a\n  b\n\n", offSide)).toEqual([[1, 2]]);
      expect(folds("a\n  b\n    c\n\n  d\n\n\ne", offSide)).toEqual([
        [1, 5],
        [2, 3],
      ]);
    });

    it("folds a region closed, and open again", () => {
      const { view } = make("a\n  b\n  c\nd", { tabSize: 4 });
      const closed = () => view.folding.regions().map((one) => one.collapsed);
      expect(closed()).toEqual([false]);
      view.folding.setCollapsed([1], true);
      expect(closed()).toEqual([true]);
      expect(view.viewLineCount()).toBe(2);
      view.folding.setCollapsed([1], false);
      expect(closed()).toEqual([false]);
      expect(view.viewLineCount()).toBe(4);
    });
  });
}
