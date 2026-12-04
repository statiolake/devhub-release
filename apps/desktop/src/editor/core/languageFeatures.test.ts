/**
 * X3: `ctx.language` and `'filetype'`, the `LanguageFeatures` port's fake,
 * the insert-mode ports `<Tab>` `<C-y>` `<C-e>` check first, and the LSP
 * keys that say there is no server until their tasks land.
 */

import { describe, expect, it } from "vitest";
import type { Language, WorkspaceEdit } from "./languageFeatures";
import { DEADLINE_MS } from "./pending";
import { FakePending } from "./testing/pending";
import { OptionStore } from "./optionStore";
import { builtinRegistry } from "./builtins";
import { defineAction } from "./registry";
import { StringBuffer } from "./stringBuffer";
import {
  FakeInline,
  FakeLanguageFeatures,
  FakeMenu,
  FakeWorkspaceEdits,
  fakeLanguages,
} from "./testing/languageFeatures";
import { vim } from "./testing/vim";

/** An action that notes `ctx.language` (`<F2>`, free in the built-in registry). */
function languageProbe(): {
  seen: Language[];
  entry: ReturnType<typeof defineAction>;
} {
  const seen: Language[] = [];
  const entry = defineAction({
    id: "languageProbe",
    keys: ["<F2>"],
    run: (ctx) => {
      seen.push(ctx.language);
    },
  });
  return { seen, entry };
}

describe("ctx.language", () => {
  it("is the facts of 'filetype', per language", () => {
    const { seen, entry } = languageProbe();
    for (const ft of ["rust", "python", "markdown", "plaintext"]) {
      vim("|a", {
        entries: [entry],
        language: { languages: fakeLanguages },
        options: { filetype: ft },
      }).keys("<F2>");
    }
    expect(seen).toEqual([
      { id: "rust", lineComment: "//", blockComment: ["/*", "*/"] },
      { id: "python", lineComment: "#", blockComment: ["'''", "'''"] },
      { id: "markdown", blockComment: ["<!--", "-->"] },
      { id: "plaintext" },
    ]);
  });

  it("without the languages port is the id alone", () => {
    const { seen, entry } = languageProbe();
    vim("|a", { entries: [entry], options: { filetype: "rust" } }).keys("<F2>");
    expect(seen).toEqual([{ id: "rust" }]);
  });

  it(":set ft changes it, and :set ft? says it", () => {
    const { seen, entry } = languageProbe();
    const v = vim("|a", {
      entries: [entry],
      language: { languages: fakeLanguages },
    });
    v.keys("<F2>:set ft=python<CR><F2>:set ft?<CR>");
    expect(seen.map((l) => l.lineComment)).toEqual([undefined, "#"]);
    expect(v.engine.message?.text).toBe("filetype=python");
    expect(v.option("filetype")).toBe("python");
  });
});

describe("'filetype' bound to the page (OptionStore.bind)", () => {
  it("reads and sets through the binding, which may refuse", () => {
    const options = new OptionStore(builtinRegistry());
    const buffer = new StringBuffer("");
    let language = "plaintext";
    options.bind("filetype", {
      get: () => language,
      set: (_, value) => {
        if (value === "nope") return "E474: Invalid argument: filetype=nope";
        language = String(value);
        return undefined;
      },
    });
    expect(options.get("ft", buffer)).toBe("plaintext");
    expect(options.set("ft", "rust", buffer)).toBeUndefined();
    expect(language).toBe("rust");
    expect(options.get("filetype", buffer)).toBe("rust");
    expect(options.set("ft", "nope", buffer)).toMatch(/E474/u);
    expect(options.get("ft", buffer)).toBe("rust");
  });

  it("is no startup value", () => {
    const options = new OptionStore(builtinRegistry());
    options.bind("filetype", { get: () => "x", set: () => undefined });
    expect(options.startup({ filetype: "rust" })).toEqual([
      "E: 'filetype' is each file's own: set it with :set",
    ]);
  });

  it("only a stored buffer option can be bound", () => {
    const options = new OptionStore(builtinRegistry());
    const binding = { get: () => 0, set: () => undefined };
    expect(() => options.bind("tabstop", binding)).toThrow(/cannot be bound/u);
    expect(() => options.bind("ignorecase", binding)).toThrow(
      /cannot be bound/u,
    );
  });
});

describe("gq's comment leader from the language", () => {
  const leader = (ft: string, text: string) =>
    vim(text, {
      language: { languages: fakeLanguages },
      options: { filetype: ft, textwidth: 7 },
    }).keys("gqq");

  it("is the language's line comment", () => {
    leader("rust", "|// a b c d").is("// a b\n|// c d");
    leader("python", "|# a b c d").is("# a b c\n|# d");
  });

  it("is only that one: another language's leader is text", () => {
    leader("python", "|// a b c d").is("// a b\n|c d");
    leader("rust", "|# a b c d").is("# a b c\n|d");
  });

  it("is Vim's list for a language with no line comment", () => {
    leader("markdown", "|# a b c d").is("# a b c\n|# d");
    leader("plaintext", "|% a b c d").is("% a b c\n|% d");
  });
});

describe("<Tab> and the ghost text", () => {
  it("accepts the ghost text when it is shown, instead of a tab", () => {
    const inline = new FakeInline("suggested");
    vim("a|", { language: { inline }, options: { expandtab: false } })
      .keys("a<Tab><Esc>")
      .is("|a");
    expect(inline.done).toEqual(["accept all"]);
  });

  it("types a tab when none is shown", () => {
    const inline = new FakeInline();
    vim("a|", { language: { inline }, options: { expandtab: false } })
      .keys("a<Tab>b<Esc>")
      .is("a\t|b");
    expect(inline.done).toEqual([]);
  });

  it("types a tab with no port at all", () => {
    vim("a|", { options: { expandtab: false } })
      .keys("a<Tab>b<Esc>")
      .is("a\t|b");
  });

  it("types a tab when . replays it, shown or not", () => {
    const inline = new FakeInline();
    const v = vim("|x\nx", {
      language: { inline },
      options: { expandtab: false },
    })
      .keys("I<Tab><Esc>j")
      .is("\tx\n|x");
    inline.text = "shown now";
    v.keys(".").is("\tx\n|\tx");
    // Not accepted; the replay's <Esc> leaves insert mode, which dismisses it (CP1).
    expect(inline.done).toEqual(["dismiss"]);
  });

  it("types a tab in a macro: fed keys see none shown", () => {
    const inline = new FakeInline();
    const v = vim("|x\nx", {
      language: { inline },
      options: { expandtab: false },
    }).keys("qqI<Tab><Esc>jq");
    inline.text = "shown now";
    v.keys("@q").is("\tx\n|\tx");
    expect(inline.done).toEqual(["dismiss"]);
  });
});

describe("<C-y> and <C-e> and the completion menu", () => {
  it("<C-y> accepts the menu's item when it is visible", () => {
    const menu = new FakeMenu(true);
    vim("ab\n|c", { language: { menu } }).keys("A<C-y><Esc>").is("ab\n|c");
    expect(menu.done).toEqual(["accept"]);
  });

  it("<C-y> with no item selected accepts nothing and copies nothing", () => {
    const menu = new FakeMenu(true, false);
    vim("ab\n|c", { language: { menu } }).keys("A<C-y>x<Esc>").is("ab\nc|x");
    expect(menu.done).toEqual(["accept"]);
  });

  it("<C-e> cancels the menu when it is visible", () => {
    const menu = new FakeMenu(true);
    vim("|a\nbc", { language: { menu } }).keys("i<C-e><Esc>").is("|a\nbc");
    expect(menu.done).toEqual(["cancel"]);
  });

  it("copy the character above and below when the menu is hidden", () => {
    const menu = new FakeMenu(false);
    vim("ab\n|c\nxy", { language: { menu } })
      .keys("i<C-y><C-e><Esc>")
      .is("ab\na|yc\nxy");
    expect(menu.done).toEqual([]);
  });
});

describe("the LSP keys until their tasks land", () => {
  const said = (keys: string, features?: FakeLanguageFeatures) => {
    const v = vim("|ab", {
      options: { filetype: "rust" },
      language: features ? { features } : {},
    }).keys(keys);
    return v.engine.message?.text;
  };

  it("say there is no language server for the feature", () => {
    expect(said("K")).toBe("E: no language server for rust provides hover");
    expect(said("<C-]>")).toBe(
      "E: no language server for rust provides definitions",
    );
    expect(said("<C-w>]")).toBe(
      "E: no language server for rust provides definitions",
    );
    expect(said("grt")).toBe(
      "E: no language server for rust provides type definitions",
    );
    expect(said("gri")).toBe(
      "E: no language server for rust provides implementations",
    );
    expect(said("grr")).toBe(
      "E: no language server for rust provides references",
    );
    expect(said("grn")).toBe("E: no language server for rust provides rename");
    expect(said("gra")).toBe(
      "E: no language server for rust provides code actions",
    );
    expect(said("vgra")).toBe(
      "E: no language server for rust provides code actions",
    );
    expect(said("gO")).toBe(
      "E: no language server for rust provides document symbols",
    );
    expect(said("]d")).toBe(
      "E: no language server for rust provides diagnostics",
    );
    expect(said("<C-w>d")).toBe(
      "E: no language server for rust provides diagnostics",
    );
    expect(said("a<C-x><C-o>")).toBe(
      "E: no language server for rust provides completion",
    );
    expect(said("a<C-n>")).toBe(
      "E: no language server for rust provides completion",
    );
  });

  it("insert <C-s> does nothing without a server", () => {
    vim("|a").keys("i<C-s>b<Esc>").is("|ba");
  });

  it("gd stays the text search", () => {
    vim("x = 1\n|x").keys("gd").is("|x = 1\nx");
  });
});

describe("the fake LanguageFeatures", () => {
  it("answers what the test settles, and records a cancel", async () => {
    const features = new FakeLanguageFeatures(new Set(["definition"]));
    const pending = features.request("definition", {
      pos: { lineNumber: 1, column: 1 },
    });
    expect(pending.server).toBe("fake-ls");
    expect(pending.what).toBe("definition");
    const location = {
      file: { on: "machine" as const, path: "/w/a.rs" },
      range: {
        startLineNumber: 2,
        startColumn: 1,
        endLineNumber: 2,
        endColumn: 4,
      },
    };
    features.requests[0].resolve([location]);
    await expect(pending.settled).resolves.toEqual([location]);

    const other = features.request("definition", {
      pos: { lineNumber: 1, column: 1 },
    });
    other.cancel();
    expect(features.requests[1].cancelled).toBe(true);
    await expect(other.settled).rejects.toThrow("cancelled");
    expect(() => features.request("hover", { pos: other as never })).toThrow(
      /not provided/u,
    );
  });
});

describe("ctx.edits (LS6's seam)", () => {
  /** `<F2>` waits for a WorkspaceEdit and gives it to the applier, as `grn` will. */
  function editProbe(pending: FakePending<WorkspaceEdit>) {
    return defineAction({
      id: "editProbe",
      keys: ["<F2>"],
      run: (ctx) => {
        ctx.awaitResult(
          pending,
          (then, edit) => {
            const error = then.edits.apply(edit, then);
            if (error !== undefined) then.error(error);
          },
          { deadlineMs: DEADLINE_MS.long },
        );
      },
    });
  }
  const step = (path: string): WorkspaceEdit => [
    {
      file: { on: "machine", path },
      edits: [
        {
          range: {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 4,
          },
          text: "bar",
        },
      ],
    },
  ];

  it("makes the command's buffer's edits through its context: one undo step with the command", async () => {
    const pending = new FakePending<WorkspaceEdit>();
    const edits = new FakeWorkspaceEdits("/w/a.rs");
    const v = vim("fo|o foo", {
      entries: [editProbe(pending)],
      language: { edits },
    });
    v.keys("<F2>");
    await pending.answer(step("/w/a.rs"));
    v.is("|bar foo");
    expect(edits.applied).toHaveLength(1);
    v.keys("u").is("fo|o foo");
  });

  it("is refused without an applier, the error the command's", async () => {
    const pending = new FakePending<WorkspaceEdit>();
    const v = vim("fo|o", { entries: [editProbe(pending)] });
    v.keys("<F2>");
    await pending.answer(step("/w/a.rs"));
    expect(v.engine.message?.text).toBe(
      "E: no edit applier here to apply a language server's edit",
    );
    v.is("fo|o");
  });
});
