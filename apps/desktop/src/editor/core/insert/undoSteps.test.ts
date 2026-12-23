/**
 * Where an insert's undo step ends (`Engine.breakUndo`), each as stock
 * Neovim 0.9.5 answers: the text after each `u`, until it is as it was.
 */

import { describe, expect, it } from "vitest";
import { vim, type VimOptions } from "../vim.testKit";

/** The text once `keys` were typed on `x` and `y`, then after each `u`. */
function steps(keys: string, options: VimOptions = {}): string[] {
  const v = vim("|x\ny", options).keys(keys);
  const text = () =>
    Array.from({ length: v.buffer.getLineCount() }, (_, i) =>
      v.buffer.getLineContent(i + 1),
    ).join("/");
  const said = [text()];
  while (said.at(-1) !== "x/y" && said.length < 9) {
    v.keys("u");
    said.push(text());
  }
  return said;
}

/** `<lt>…`: a key in notation, as the text of an ex line. */
const EDIT = "ifoo bar<lt>C-w>baz<CR>";
const MOVE = "ifoo bar<lt>Left>baz<CR>";

describe("CTRL-W in an insert", () => {
  it.each([
    ["typed", "ifoo bar<C-w>baz<Esc>"],
    [":normal", `:normal ${EDIT}`],
    ["a macro", "qqifoo bar<C-w>baz<Esc>quu@q"],
    [":normal! of a macro", "qqifoo bar<C-w>baz<Esc>quu:normal! @q<CR>"],
  ])("%s: ends the step", (_how, keys) => {
    expect(steps(keys)).toEqual(["foo bazx/y", "foo barx/y", "x/y"]);
  });

  it("in each line's of :normal and :g", () => {
    for (const line of [":1,2normal ", ":g/./normal "])
      expect(steps(line + EDIT)).toEqual([
        "foo bazx/foo bazy",
        "foo bazx/foo bary",
        "foo barx/y",
        "x/y",
      ]);
  });

  it(":normal!, and what a binding of the person's feeds: one step", () => {
    expect(steps(`:normal! ${EDIT}`)).toEqual(["foo bazx/y", "x/y"]);
    for (const line of [":1,2normal! ", ":g/./normal! "])
      expect(steps(line + EDIT)).toEqual(["foo bazx/foo bazy", "x/y"]);
    expect(
      steps("Q", {
        bindings: [
          {
            keys: "Q",
            in: "normal",
            command: "keys",
            args: ["ifoo bar<C-w>baz<Esc>"],
          },
        ],
      }),
    ).toEqual(["foo bazx/y", "x/y"]);
  });

  it("a count's repetitions are one step with what was typed last, and . is one", () => {
    expect(steps("2ifoo bar<C-w>baz<Esc>")).toEqual([
      "foo bazfoo bazx/y",
      "foo barx/y",
      "x/y",
    ]);
    expect(steps("ifoo bar<C-w>baz<Esc>.")).toEqual([
      "foo bafoo bazzx/y",
      "foo bazx/y",
      "foo barx/y",
      "x/y",
    ]);
    expect(steps("ifoo bar<C-w>baz<Esc>2.")).toEqual([
      "foo bafoo bazfoo bazzx/y",
      "foo bazx/y",
      "foo barx/y",
      "x/y",
    ]);
  });
});

describe("a cursor key in an insert", () => {
  it("typed: ends the step", () => {
    expect(steps("ifoo bar<Left>baz<Esc>")).toEqual([
      "foo babazrx/y",
      "foo barx/y",
      "x/y",
    ]);
  });

  it.each([
    [":normal", `:normal ${MOVE}`],
    [":normal!", `:normal! ${MOVE}`],
    ["a macro", "qqifoo bar<Left>baz<Esc>quu@q"],
  ])("%s: does not", (_how, keys) => {
    expect(steps(keys)).toEqual(["foo babazrx/y", "x/y"]);
  });
});

describe(":normal!", () => {
  it("runs DevHub's own keys, not the person's bindings", () => {
    const bindings = [
      { keys: "x", in: "normal", command: "keys", args: ["dd"] },
    ] as const;
    expect(steps(":normal x<CR>", { bindings })[0]).toBe("y");
    expect(steps(":normal! x<CR>", { bindings })[0]).toBe("/y");
  });
});
