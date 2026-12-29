/**
 * `ctx.language` and `'filetype'`, the `LanguageFeatures` port's fake,
 * the insert-mode ports `<Tab>` `<C-y>` `<C-e>` check first, and the LSP
 * keys that say there is no server until their tasks land.
 */

import { uncoded } from "../../model/vimErrors";
import { VIM_DISPLACED_ENTRIES } from "./vimKeys.testKit";
import { VIM_WINDOW_ENTRIES } from "./windowKeys.testKit";
import { describe, expect, it } from "vitest";
import type { WorkspaceEdit } from "../../model/languageRequests";
import type { Language } from "./languageFeatures";
import { DEADLINE_MS } from "./pending";
import { FakePending } from "./pending.testKit";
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
} from "./languageFeatures.testKit";
import { vim } from "./vim.testKit";

/** An action that notes `ctx.language` (`<F2>`, free in the built-in registry). */
function languageProbe(): {
  seen: Language[];
  entry: ReturnType<typeof defineAction>;
} {
  const seen: Language[] = [];
  const entry = defineAction({
    title: "テスト",
    english: "Test",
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
        options: { "editor.language": ft },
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
    vim("|a", {
      entries: [entry],
      options: { "editor.language": "rust" },
    }).keys("<F2>");
    expect(seen).toEqual([{ id: "rust" }]);
  });

  it(":set editor.language changes it, and :set editor.language says it", () => {
    const { seen, entry } = languageProbe();
    const v = vim("|a", {
      entries: [entry],
      language: { languages: fakeLanguages },
    });
    v.keys("<F2>:set editor.language python<CR><F2>:set editor.language<CR>");
    expect(seen.map((l) => l.lineComment)).toEqual([undefined, "#"]);
    expect(v.engine.message?.text).toBe(
      'editor.language = "python"（このバッファ）',
    );
    expect(v.option("editor.language")).toBe("python");
  });
});

describe("editor.language bound to the page (OptionStore.bind)", () => {
  it("reads and sets through the binding, which may refuse", () => {
    const options = new OptionStore(builtinRegistry("mac"));
    const buffer = new StringBuffer("");
    let language = "plaintext";
    options.bind("editor.language", {
      get: () => language,
      set: (_, value) => {
        if (value === "nope") return "no language nope";
        language = String(value);
        return undefined;
      },
    });
    expect(options.get("editor.language", buffer)).toBe("plaintext");
    expect(
      options.set("editor.language", "rust", "buffer", buffer),
    ).toBeUndefined();
    expect(language).toBe("rust");
    expect(options.get("editor.language", buffer)).toBe("rust");
    expect(options.set("editor.language", "nope", "buffer", buffer)).toBe(
      "no language nope",
    );
    expect(options.get("editor.language", buffer)).toBe("rust");
  });

  it("has no global value", () => {
    const options = new OptionStore(builtinRegistry("mac"));
    options.bind("editor.language", { get: () => "x", set: () => undefined });
    expect(
      options.setLayers({
        file: { global: { "editor.language": "rust" }, languages: {} },
        run: { global: {}, languages: {} },
        runRevision: 0,
      }),
    ).toEqual([
      "settings.toml: editor.language は global の範囲に値を持ちません（持てる範囲: buffer）",
    ]);
  });

  it("only a stored buffer option can be bound", () => {
    const options = new OptionStore(builtinRegistry("mac"));
    const binding = { get: () => 0, set: () => undefined };
    expect(() => options.bind("editor.tab_width", binding)).toThrow(
      /cannot be bound/u,
    );
    expect(() => options.bind("editor.ignore_case", binding)).toThrow(
      /cannot be bound/u,
    );
  });
});

describe("gq's comment leader from the language", () => {
  const leader = (ft: string, text: string) =>
    vim(text, {
      // Vim's `gq`: the Editor's `gq` is `gw`.
      entries: VIM_DISPLACED_ENTRIES,
      language: { languages: fakeLanguages },
      options: { "editor.language": ft, "editor.text_width": 7 },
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
    vim("a|", {
      language: { inline },
      options: { "editor.insert_spaces": false },
    })
      .keys("a<Tab><Esc>")
      .is("|a");
    expect(inline.done).toEqual(["accept all"]);
  });

  it("types a tab when none is shown", () => {
    const inline = new FakeInline();
    vim("a|", {
      language: { inline },
      options: { "editor.insert_spaces": false },
    })
      .keys("a<Tab>b<Esc>")
      .is("a\t|b");
    expect(inline.done).toEqual([]);
  });

  it("types a tab with no port at all", () => {
    vim("a|", { options: { "editor.insert_spaces": false } })
      .keys("a<Tab>b<Esc>")
      .is("a\t|b");
  });

  it("types a tab when . replays it, shown or not", () => {
    const inline = new FakeInline();
    const v = vim("|x\nx", {
      language: { inline },
      options: { "editor.insert_spaces": false },
    })
      .keys("I<Tab><Esc>j")
      .is("\tx\n|x");
    inline.text = "shown now";
    v.keys(".").is("\tx\n|\tx");
    // Not accepted; the replay's <Esc> leaves insert mode, which dismisses it.
    expect(inline.done).toEqual(["dismiss"]);
  });

  it("types a tab in a macro: fed keys see none shown", () => {
    const inline = new FakeInline();
    const v = vim("|x\nx", {
      language: { inline },
      options: { "editor.insert_spaces": false },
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
  const said = (keys: string, features = new FakeLanguageFeatures()) => {
    const v = vim("|ab", {
      // `<C-w>]` as Vim has it: the Editor does not bind it.
      entries: VIM_WINDOW_ENTRIES,
      options: { "editor.language": "rust" },
      language: { features },
    }).keys(keys);
    return v.engine.message?.text;
  };

  it("say a server that is still coming, or does not run, before what the others offer", () => {
    const features = new FakeLanguageFeatures();
    features.away = {
      coming: ["rust-analyzer"],
      down: ["other"],
      untrusted: [],
    };
    expect(said("K", features)).toBe(
      "言語サーバー rust-analyzer を起動しています。起動してから、もう一度実行してください",
    );
    features.away = { coming: [""], down: [], untrusted: [] };
    expect(said("K", features)).toBe(
      "言語サーバーを起動しています。起動してから、もう一度実行してください",
    );
    features.away = {
      coming: [],
      down: ["rust-analyzer", "other"],
      untrusted: [],
    };
    expect(said("K", features)).toBe(
      "言語サーバー rust-analyzer、other が動いていません。理由は :lsp info で確認できます",
    );
  });

  it("say that the servers wait for the folder's trust, and the press that gives it", () => {
    const features = new FakeLanguageFeatures();
    features.away = {
      coming: ["other"],
      down: [],
      untrusted: ["rust-analyzer"],
    };
    const says =
      "フォルダを信頼していないため、言語サーバー rust-analyzer を起動していません。ステータスバーの「未信頼」を押して信頼すると、すぐに起動します";
    for (const keys of ["K", "gd", "<C-]>"])
      expect(said(keys, features)).toBe(`${says}`);
  });

  it("say no server of the language offers the feature", () => {
    expect(said("K")).toBe(
      "rust の言語サーバーはどれもホバーを提供していません",
    );
    expect(said("<C-]>")).toBe(
      "rust の言語サーバーはどれも定義を提供していません",
    );
    expect(said("<C-w>]")).toBe(
      "rust の言語サーバーはどれも定義を提供していません",
    );
    expect(said("gy")).toBe(
      "rust の言語サーバーはどれも型定義を提供していません",
    );
    expect(said("gI")).toBe(
      "rust の言語サーバーはどれも実装を提供していません",
    );
    expect(said("gr")).toBe(
      "rust の言語サーバーはどれも参照を提供していません",
    );
    expect(said("gR")).toBe(
      "rust の言語サーバーはどれも名前の変更を提供していません",
    );
    expect(said("g.")).toBe(
      "rust の言語サーバーはどれもコードアクションを提供していません",
    );
    expect(said("vg.")).toBe(
      "rust の言語サーバーはどれもコードアクションを提供していません",
    );
    expect(said("gO")).toBe(
      "rust の言語サーバーはどれもドキュメントのシンボルを提供していません",
    );
    expect(said("]d")).toBe(
      "rust の言語サーバーはどれも診断を提供していません",
    );
    expect(said("a<C-x><C-o>")).toBe(
      "rust の言語サーバーはどれも補完を提供していません",
    );
    expect(said("a<C-n>")).toBe(
      "rust の言語サーバーはどれも補完を提供していません",
    );
  });

  it("say the language has no server, and the line that adds one, for every feature alike", () => {
    for (const keys of ["K", "gd", "gr", "]d", "a<C-n>"])
      expect(
        vim("|ab", { options: { "editor.language": "rust" } }).keys(keys).engine
          .message?.text,
      ).toBe(
        "rust の言語サーバーが設定されていません。:lsp add で追加できます",
      );
  });

  it("insert <C-s> does nothing without a server", () => {
    vim("|a").keys("i<C-s>b<Esc>").is("|ba");
  });

  it("DevHub's own keys reach the same commands", () => {
    const own = (keys: string) =>
      vim("|ab", {
        options: { "editor.language": "rust" },
        language: { features: new FakeLanguageFeatures() },
      }).keys(keys).engine.message?.text;
    const none = (what: string) =>
      `rust の言語サーバーはどれも${what}を提供していません`;
    expect(own("gh")).toBe(none("ホバー"));
    expect(own("go")).toBe(none("定義"));
    expect(own("gy")).toBe(none("型定義"));
    expect(own("gI")).toBe(none("実装"));
    expect(own("gr")).toBe(none("参照"));
    expect(own("gR")).toBe(none("名前の変更"));
    for (const keys of ["gd", "g;", "<C-n>", "<C-p>", "<M-n>", "<M-p>"]) {
      expect(own(keys), keys).toBe(none("診断"));
    }
  });

  it("the text search for a declaration has no key; bound to Vim's gd it searches the text", () => {
    vim("x = 1\n|x", { entries: VIM_DISPLACED_ENTRIES })
      .keys("gd")
      .is("|x = 1\nx");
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
    expect(() =>
      features.request("hover", { pos: { lineNumber: 1, column: 1 } }),
    ).toThrow(/not provided/u);
  });
});

describe("ctx.edits", () => {
  /** `<F2>` waits for a WorkspaceEdit and gives it to the applier, as `gR` will. */
  function editProbe(pending: FakePending<WorkspaceEdit>) {
    return defineAction({
      title: "テスト",
      english: "Test",
      id: "editProbe",
      keys: ["<F2>"],
      run: (ctx) => {
        ctx.awaitResult(
          pending,
          (then, edit) => {
            const error = then.edits.apply(edit, then);
            if (error !== undefined) then.error(uncoded(error));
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
      "ここには言語サーバーの編集を適用する仕組みがありません",
    );
    v.is("fo|o");
  });
});
