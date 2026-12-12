/**
 * The person's `[[keybindings]]` in the Editor's modes
 * (`Registry.withBindings`, `docs/keybindings.md`): the one table's rule
 * (theirs replaces DevHub's on the same keys in the same mode, `""`
 * removes it), what the keymap refuses and says, and `keys` (typed as
 * keys, noremap) with `<Cmd>…<CR>` running a command among them.
 */

import { describe, expect, it } from "vitest";
import { vim, type VimOptions } from "./testing/vim";
import { FakePending } from "./testing/pending";
import type { BoundCommands } from "./execute";

type Bindings = NonNullable<VimOptions["bindings"]>;
const bound = (bindings: Bindings, notation = "|a b c") =>
  vim(notation, { bindings });

describe("the person's word over DevHub's", () => {
  it("adds a binding and replaces DevHub's on the same keys", () => {
    const v = bound(
      [{ keys: "Y", in: "normal", command: "keys", args: ["y$"] }],
      "a |b c",
    );
    v.keys("Y$p").is("a b cb |c");
    // `x` now deletes a line, in normal mode only.
    const w = bound(
      [{ keys: "x", in: "normal", command: "keys", args: ["dd"] }],
      "|a\nb",
    );
    expect(w.keybindingProblems).toEqual([]);
    w.keys("x").is("|b");
    w.keys("vx").is("|");
  });

  it("removes DevHub's binding with an empty command", () => {
    const v = bound([{ keys: "x", in: "normal", command: "" }]);
    expect(v.keybindingProblems).toEqual([]);
    v.keys("x").is("|a b c");
  });

  it("says a removal of what is not there", () => {
    const v = bound([{ keys: "<C-y><C-y>", in: "normal", command: "" }]);
    expect(v.keybindingProblems).toEqual([
      "keybindings[0]: <C-y><C-y> in normal: removes nothing: nothing is bound on these keys there",
    ]);
  });
});

describe("what the keymap refuses, and says", () => {
  const refused = (bindings: Bindings) => bound(bindings).keybindingProblems;

  it("an Editor command it has not", () => {
    expect(
      refused([{ keys: "Q", in: "normal", command: "action:noSuch" }]),
    ).toHaveLength(1);
  });

  it("a key the grammar owns, and a cancel key", () => {
    expect(
      refused([{ keys: "5", in: "normal", command: "keys", args: ["x"] }])[0],
    ).toMatch(/grammar's own/);
    expect(
      refused([
        { keys: "<Esc>", in: "normal", command: "keys", args: ["x"] },
      ])[0],
    ).toMatch(/cancels/);
  });

  it("a plain character first in insert mode", () => {
    expect(
      refused([
        { keys: "jj", in: "insert", command: "keys", args: ["<Esc>"] },
      ])[0],
    ).toMatch(/types itself/);
  });

  it("a prefix of a binding, or one with a binding on its prefix", () => {
    expect(
      refused([{ keys: "g", in: "normal", command: "keys", args: ["x"] }])[0],
    ).toMatch(/prefix of/);
    expect(
      refused([{ keys: "xq", in: "normal", command: "keys", args: ["x"] }])[0],
    ).toMatch(/is bound on a prefix/);
  });

  it("keys main's layer takes first", () => {
    const v = vim("|a", {
      bindings: [{ keys: "<D-j>", in: "normal", command: "keys", args: ["x"] }],
      taken: [{ keys: "<D-j>", command: "show_terminal" }],
    });
    expect(v.keybindingProblems[0]).toMatch(
      /never reaches the Editor: DevHub takes <D-j> first for show_terminal/,
    );
  });

  it("keeps every binding it did not refuse", () => {
    const v = bound(
      [
        { keys: "Q", in: "normal", command: "action:noSuch" },
        { keys: "Y", in: "normal", command: "keys", args: ["y$"] },
      ],
      "a |b c",
    );
    expect(v.keybindingProblems).toHaveLength(1);
    v.keys("Y$p").is("a b cb |c");
  });
});

describe("keys: typed as keys, noremap", () => {
  it("Neovim's xnoremap > >gv", () => {
    const v = bound(
      [{ keys: ">", in: "visual", command: "keys", args: [">gv"] }],
      "|a\nb",
    );
    v.keys("Vj>").isMode("visualLine");
    v.keys("<Esc>").is("    a\n|    b");
  });

  it("does not loop through its own keys (noremap)", () => {
    const v = bound([
      { keys: "x", in: "normal", command: "keys", args: ["xx"] },
    ]);
    v.keys("x").is("|b c");
  });

  it("a count and a register typed before it go to its keys", () => {
    const v = bound(
      [{ keys: "Y", in: "normal", command: "keys", args: ["y$"] }],
      "a |b c",
    );
    v.keys('"aY');
    expect(v.register("a")).toEqual({ type: "char", values: [["b c"]] });
    const w = bound(
      [{ keys: "x", in: "normal", command: "keys", args: ["dd"] }],
      "|a\nb\nc",
    );
    w.keys("2x").is("|c");
  });

  it("after an operator, as DevHub's own continuations are (onoremap)", () => {
    const v = bound(
      [{ keys: "Z", in: "operator", command: "keys", args: ["iw"] }],
      "a b|cd e",
    );
    v.keys("dZ").is("a | e");
    v.keys("u").is("a b|cd e");
    v.keys("w.").is("a bcd| ");
  });

  it("in insert mode, on a key that does not type itself", () => {
    const v = bound([
      { keys: "<C-l>", in: "insert", command: "keys", args: ["<Esc>"] },
    ]);
    v.keys("iX<C-l>").isMode("normal").is("|Xa b c");
  });

  it(". repeats the change its keys made", () => {
    const v = bound([
      { keys: "Q", in: "normal", command: "keys", args: ["dw"] },
    ]);
    v.keys("Q.").is("|c");
  });
});

describe("<Cmd>…<CR>: a command among the keys", () => {
  function withCommands() {
    const calls: {
      command: string;
      args: readonly string[];
      p: FakePending<void>;
    }[] = [];
    const commands: BoundCommands = {
      run: (command, args) => {
        const p = new FakePending<void>("DevHub", command);
        calls.push({ command, args, p });
        return p;
      },
    };
    return { calls, commands };
  }

  it("runs it, then types the keys after it once it is done", async () => {
    const { calls, commands } = withCommands();
    const v = vim("|a b c", {
      bindings: [
        {
          keys: "Q",
          in: "normal",
          command: "keys",
          args: ["<Cmd>user:copyPath --line<CR>x"],
        },
      ],
      commands,
    });
    v.keys("Q");
    expect(calls.map((c) => [c.command, c.args])).toEqual([
      ["user:copyPath", ["--line"]],
    ]);
    v.is("|a b c");
    await calls[0].p.answer();
    v.is("| b c");
  });

  it("says a command that failed, and types nothing after it", async () => {
    const { calls, commands } = withCommands();
    const v = vim("|a b c", {
      bindings: [
        {
          keys: "Q",
          in: "normal",
          command: "keys",
          args: ["<Cmd>user:nope<CR>x"],
        },
      ],
      commands,
    });
    v.keys("Q");
    await calls[0].p.fail("user:nope is no command of commands.ts");
    expect(v.engine.message?.text).toBe(
      "E: DevHub: user:nope is no command of commands.ts",
    );
    expect(v.engine.lastFailed).toBe(true);
    v.is("|a b c");
  });

  it("an engine with no DevHub to run it says so", () => {
    const v = bound([
      {
        keys: "Q",
        in: "normal",
        command: "keys",
        args: ["<Cmd>show_terminal<CR>"],
      },
    ]);
    v.keys("Q");
    expect(v.engine.message?.text).toMatch(
      /show_terminal は DevHub のコマンドです/,
    );
  });
});
