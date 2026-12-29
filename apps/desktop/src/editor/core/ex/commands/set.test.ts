/**
 * `:set`, `:setglobal`, `:setwindow`, `:setbuffer` in the Editor: the
 * command line's grammar over the settings' signatures, the scopes and the
 * one resolver, `--unset`, `|`, N cursors, the buffer's indentation, and
 * the global layers main gives (`OptionStore.setLayers`).
 */

import { loopTurn } from "../../../../model/waiting.testKit";
import { describe, expect, it, vi } from "vitest";
import { Refusal } from "../../../../model/refusal";
import { OptionStore } from "../../optionStore";
import { vim } from "../../vim.testKit";

const said = (v: ReturnType<typeof vim>) => v.engine.message?.text;

describe(":set", () => {
  it("sets at the narrowest scope the setting admits, and says which", () => {
    const v = vim("|a");
    v.keys(":set editor.text_width 20<CR>");
    expect(said(v)).toBe("editor.text_width = 20（このバッファ）");
    v.keys(":set editor.wrap false<CR>");
    expect(said(v)).toBe("editor.wrap = false（このウインドウ）");
    v.keys(":set editor.ignore_case true<CR>");
    expect(said(v)).toBe("editor.ignore_case = true（この実行のあいだ）");
    expect(v.option("editor.ignore_case")).toBe(true);
  });

  it("says the value in effect and where it comes from", () => {
    const v = vim("|a");
    v.keys(":set editor.text_width<CR>");
    expect(said(v)).toBe("editor.text_width = 0（デフォルト）");
    v.services!.options.setLayers({
      file: { global: { "editor.text_width": 72 }, languages: {} },
      run: { global: {}, languages: {} },
      runRevision: 0,
    });
    v.keys(":se editor.text_width<CR>");
    expect(said(v)).toBe("editor.text_width = 72（settings.toml）");
    v.keys(":setglobal editor.text_width 60<CR>:set editor.text_width<CR>");
    expect(said(v)).toBe("editor.text_width = 60（この実行のあいだ）");
    v.keys(":setbuffer editor.text_width 50<CR>:set editor.text_width<CR>");
    expect(said(v)).toBe("editor.text_width = 50（このバッファ）");
  });

  it("drops a narrower value with --unset, so the wider one shows through", () => {
    const v = vim("|a");
    v.keys(":setglobal editor.text_width 60<CR>:set editor.text_width 9<CR>");
    expect(v.option("editor.text_width")).toBe(9);
    v.keys(":setbuffer editor.text_width --unset<CR>");
    expect(said(v)).toBe("editor.text_width = 60（この実行のあいだ）");
    v.keys(":setglobal editor.text_width --unset<CR>");
    expect(v.option("editor.text_width")).toBe(0);
  });

  it("refuses a scope the setting does not admit, naming the ones it does", () => {
    const v = vim("|a");
    v.keys(":setwindow editor.ignore_case true<CR>");
    expect(said(v)).toMatch(/^E: key: editor\.ignore_case は /u);
    v.keys(":setbuffer editor.line_ending dos<CR>");
    expect(said(v)).toBe(
      "E: editor.line_ending はファイルから読んだままの値で、表示するだけです。設定はできません",
    );
  });

  it("checks a value by the setting's schema", () => {
    const v = vim("|a");
    v.keys(":set editor.tab_width 0<CR>");
    expect(said(v)).toBe("E: value: 0 は 1 以上の整数ではありません");
    v.keys(":set editor.ignore_case yes<CR>");
    expect(said(v)).toBe("E: value: yes は true か false ではありません");
    v.keys(":set editor.number_formats foo<CR>");
    expect(said(v)).toBe(
      'E: value: "foo" は "bin"、"hex"、"alpha" のカンマ区切りではありません: "foo" はありません',
    );
    v.keys(":set nonsense 1<CR>");
    expect(said(v)).toMatch(/^E: key: nonsense は "editor\./u);
  });

  it("has none of Vim's option forms", () => {
    const v = vim("|a");
    for (const line of [
      ":set ts=4",
      ":set noic",
      ":set ic?",
      ":setlocal tw=3",
      // A setting has its declared key alone: no short name, no alias.
      ":set lsptrace true",
      ":set ts 4",
    ]) {
      v.keys(`${line}<CR>`);
      expect(said(v)).toMatch(/^E/u);
    }
    expect(v.option("editor.ignore_case")).toBe(false);
  });

  it("lists the settings not at their default, with where each comes from", () => {
    const v = vim("|a");
    v.keys(":set<CR>");
    expect(said(v)).toBe("すべて既定値です");
    v.keys(
      ":set editor.ignore_case true | set editor.text_width 3<CR>:set<CR>",
    );
    expect(v.engine.message?.output).toBe(":set");
    expect(said(v)).toBe(
      [
        "設定",
        "editor.text_width = 3（このバッファ）",
        "editor.ignore_case = true（この実行のあいだ）",
      ].join("\n"),
    );
  });

  it("a failing :set fails the line: a `|` after it does not run", () => {
    const v = vim("|a");
    v.keys(":set nonsense 1 | set editor.ignore_case true<CR>");
    expect(v.option("editor.ignore_case")).toBe(false);
  });

  it("a store with no main sets nothing for the whole run and writes no file, and says so", async () => {
    const v = vim("|a");
    const store = new OptionStore(v.services!.registry);
    const set = (scope: "global" | "language" | "buffer") =>
      store.set("editor.text_width", 5, scope, v.buffer);
    expect(set("global")).toMatch(/ここでは/u);
    expect(set("language")).toMatch(/ここでは/u);
    expect(store.get("editor.text_width", v.buffer)).toBe(0);
    expect(set("buffer")).toBeUndefined();
    await expect(
      store.persist("editor.text_width", 5, "global", v.buffer),
    ).rejects.toThrow(/ここには設定ファイルがないため、書き込めません/u);
    v.keys(":setbuffer editor.text_width 5 --persist<CR>");
    expect(said(v)).toMatch(/^E: .* --persist というフラグはありません/u);
  });

  it("help lists the signatures", () => {
    const v = vim("|a");
    v.keys(":setwindow --help<CR>");
    expect(said(v)).toContain(
      ":setwindow editor.wrap [<value: true か false>] [--unset]",
    );
  });
});

describe("a value for the whole run, on its way to main", () => {
  /** Main, which answers and tells its layers when the test says. */
  function world() {
    const asks: {
      readonly value: unknown;
      yes(revision: number): Promise<void>;
      no(why: string): Promise<void>;
    }[] = [];
    const answered = vi.fn<(refused?: string) => void>();
    const v = vim("|a", {
      settings: {
        setRun: (_name, value) =>
          new Promise((resolve, reject) => {
            asks.push({
              value,
              yes: (revision) => {
                resolve(revision);
                return loopTurn();
              },
              no: (why) => {
                reject(new Refusal(why));
                return loopTurn();
              },
            });
          }),
        persist: () => Promise.resolve(),
        answered,
      },
    });
    const told = (runRevision: number, value?: number) =>
      v.services!.options.setLayers({
        file: { global: { "editor.tab_width": 2 }, languages: {} },
        run: {
          global: value === undefined ? {} : { "editor.tab_width": value },
          languages: {},
        },
        runRevision,
      });
    const width = () => [
      v.option("editor.tab_width"),
      v.buffer.getOptions().tabSize,
    ];
    told(0);
    return { v, asks, answered, told, width };
  }

  it("is in effect at once, and main's once its layers have it, in either order", async () => {
    for (const answerFirst of [true, false]) {
      const { v, asks, told, width } = world();
      v.keys(":setglobal editor.tab_width 7<CR>");
      expect(width()).toEqual([7, 7]);
      if (answerFirst) await asks[0]!.yes(1);
      expect(width()).toEqual([7, 7]);
      told(1, 7);
      expect(width()).toEqual([7, 7]);
      if (!answerFirst) await asks[0]!.yes(1);
      // Another page's, later: main's value is the one in effect.
      told(2, 9);
      expect(width()).toEqual([9, 9]);
    }
  });

  it("stays over layers told before main had it", async () => {
    const { v, asks, told, width } = world();
    v.keys(":setglobal editor.tab_width 7<CR>");
    told(0);
    await asks[0]!.yes(2);
    told(1, 5);
    expect(width()).toEqual([7, 7]);
    told(2, 7);
    told(3);
    expect(width()).toEqual([2, 2]);
  });

  it("is taken back with main's reason when main refuses it", async () => {
    const { v, asks, answered, width } = world();
    v.keys(":setglobal editor.tab_width 7<CR>");
    await asks[0]!.no("why not");
    expect(width()).toEqual([2, 2]);
    expect(answered.mock.calls).toEqual([["why not"]]);
  });

  it("is the last one asked, whichever is answered first", async () => {
    const { v, asks, width } = world();
    v.keys(":setglobal editor.tab_width 7<CR>");
    v.keys(":setglobal editor.tab_width 8<CR>");
    await asks[0]!.no("why not");
    expect(width()).toEqual([8, 8]);
  });

  it("drops main's value at once with --unset", () => {
    const { v, asks, told, width } = world();
    told(1, 7);
    v.keys(":setglobal editor.tab_width --unset<CR>");
    expect(asks[0]!.value).toBeUndefined();
    expect(width()).toEqual([2, 2]);
  });
});

describe(":setlanguage and the language scope", () => {
  const layers = (
    file: Record<string, Record<string, number>>,
    global: Record<string, number> = {},
  ) => ({
    file: { global, languages: file },
    run: { global: {}, languages: {} },
    runRevision: 0,
  });

  it("resolves the narrowest scope holding a value: buffer, window, the buffer's language, global; in a file-held scope this run's over the file's", () => {
    const v = vim("|a", { options: { "editor.language": "go" } });
    v.services!.options.setLayers(
      layers({ go: { "editor.tab_width": 8 } }, { "editor.tab_width": 2 }),
    );
    v.keys(":set editor.tab_width<CR>");
    expect(said(v)).toBe("editor.tab_width = 8（go、settings.toml）");
    expect(v.buffer.getOptions().tabSize).toBe(8);
    // A global value for this run does not reach over the language's.
    v.keys(":setglobal editor.tab_width 3<CR>:set editor.tab_width<CR>");
    expect(said(v)).toBe("editor.tab_width = 8（go、settings.toml）");
    v.keys(":setlanguage editor.tab_width 6<CR>");
    expect(said(v)).toBe("editor.tab_width = 6（go、この実行のあいだ）");
    expect(v.buffer.getOptions().tabSize).toBe(6);
    v.keys(":setbuffer editor.tab_width 5<CR>:set editor.tab_width<CR>");
    expect(said(v)).toBe("editor.tab_width = 5（このバッファ）");
    v.keys(":setbuffer editor.tab_width --unset<CR>");
    expect(said(v)).toBe("editor.tab_width = 6（go、この実行のあいだ）");
    v.keys(":setla editor.tab_width --unset<CR>");
    expect(said(v)).toBe("editor.tab_width = 8（go、settings.toml）");
  });

  it("follows the buffer's language when it changes", () => {
    const v = vim("|a", { options: { "editor.language": "go" } });
    v.services!.options.setLayers(
      layers({
        go: { "editor.tab_width": 8 },
        markdown: { "editor.text_width": 80 },
      }),
    );
    v.keys(":setglobal editor.tab_width 3<CR>");
    expect(v.buffer.getOptions().tabSize).toBe(8);
    v.keys(":set editor.language markdown<CR>");
    expect(v.buffer.getOptions().tabSize).toBe(3);
    expect(v.option("editor.text_width")).toBe(80);
    v.keys(":set editor.tab_width<CR>");
    expect(said(v)).toBe("editor.tab_width = 3（この実行のあいだ）");
    v.keys(":set editor.language go<CR>");
    expect(v.buffer.getOptions().tabSize).toBe(8);
  });

  it("a new language with no values of its own leaves the buffer's indent as it is", () => {
    const v = vim("|a", { options: { "editor.language": "go" } });
    v.services!.options.setLayers(layers({ go: { "editor.tab_width": 8 } }));
    expect(v.buffer.getOptions().tabSize).toBe(8);
    // As Monaco's own detection, or the page, would set it.
    v.buffer.updateOptions({ tabSize: 2 });
    v.keys(":set editor.language markdown<CR>");
    expect(v.buffer.getOptions().tabSize).toBe(4);
    v.buffer.updateOptions({ tabSize: 2 });
    v.keys(":set editor.language plaintext<CR>");
    expect(v.buffer.getOptions().tabSize).toBe(2);
    v.keys(":set editor.language go<CR>");
    expect(v.buffer.getOptions().tabSize).toBe(8);
  });

  it("sets the current buffer's language only, and tells main the run's value by language", () => {
    const run: [string, unknown, string | undefined][] = [];
    const v = vim("|a", {
      options: { "editor.language": "go" },
      settings: {
        setRun: (name, value, language) =>
          Promise.resolve(run.push([name, value, language])),
        persist: () => Promise.resolve(),
        answered: () => undefined,
      },
    });
    v.keys(":setlanguage editor.text_width 72<CR>");
    expect(run).toEqual([["editor.text_width", 72, "go"]]);
    v.keys(":set editor.language markdown<CR>");
    expect(v.option("editor.text_width")).toBe(0);
  });

  it("refuses a setting that admits no language scope", () => {
    const v = vim("|a");
    v.keys(":setlanguage editor.ignore_case true<CR>");
    expect(said(v)).toMatch(/^E: key: editor\.ignore_case は /u);
    v.keys(":setlanguage editor.wrap false<CR>");
    expect(said(v)).toMatch(/^E: key: editor\.wrap は /u);
  });

  it("--persist writes the language's value, and the global one without a language", async () => {
    const written: [string, unknown, string | undefined][] = [];
    const v = vim("|a", {
      options: { "editor.language": "gitcommit" },
      settings: {
        setRun: () => Promise.resolve(1),
        answered: () => undefined,
        persist: (name, value, language) => {
          written.push([name, value, language]);
          return Promise.resolve();
        },
      },
    });
    v.keys(":setlanguage editor.text_width 72 --persist<CR>");
    v.keys(":setglobal editor.text_width 100 --persist<CR>");
    await loopTurn();
    expect(written).toEqual([
      ["editor.text_width", 72, "gitcommit"],
      ["editor.text_width", 100, undefined],
    ]);
  });

  it("help and completion know :setlanguage's signatures", () => {
    const v = vim("|a");
    v.keys(":setlanguage --help<CR>");
    expect(said(v)).toContain(
      ":setlanguage editor.tab_width [<value: 1 以上の整数>] [--unset] [--persist]",
    );
    expect(said(v)).not.toContain("editor.ignore_case");
  });
});

describe("the buffer's indentation", () => {
  it("follows its settings; >> uses them", () => {
    const v = vim("|a");
    v.keys(
      ":set editor.tab_width 2 | set editor.indent_width 3 | set editor.insert_spaces true<CR>",
    );
    expect(v.buffer.getOptions()).toEqual({
      tabSize: 2,
      indentSize: 3,
      insertSpaces: true,
    });
    v.keys(">>");
    expect(v.buffer.getValue()).toBe("   a");
    v.keys(":set editor.tab_width --unset<CR>");
    expect(v.buffer.getOptions().tabSize).toBe(4);
  });

  it("a buffer with no value of its own follows the global layers", () => {
    const v = vim("|a");
    const store = v.services!.options;
    const refused = store.setLayers({
      file: {
        global: {
          "editor.tab_width": 2,
          "editor.ignore_case": true,
          "editor.nonsense": 1,
          "editor.wrap_scan": "yes",
        },
        languages: {},
      },
      run: { global: { "editor.indent_width": 0 }, languages: {} },
      runRevision: 0,
    });
    expect(refused).toEqual([
      "settings.toml: editor.nonsense という設定はありません",
      'settings.toml: editor.wrap_scan: "yes" は true か false ではありません',
      ":setglobal: editor.indent_width: 0 は 1 以上の整数ではありません: 1 未満です",
    ]);
    expect(v.buffer.getOptions().tabSize).toBe(2);
    expect(v.option("editor.ignore_case")).toBe(true);
  });
});

describe(":set with N cursors", () => {
  it("sets the setting once and leaves every cursor where it was", () => {
    const v = vim("|a\n|b\n|c");
    v.keys(":set editor.text_width 5<CR>");
    expect(v.option("editor.text_width")).toBe(5);
    v.is("|a\n|b\n|c");
  });
});

describe("the buffers' and windows' values over a page made anew", () => {
  it("are given back by locals and restoreLocals", () => {
    const v = vim("|a");
    v.keys(":set editor.text_width 7 | set editor.wrap false<CR>");
    const kept = v.services!.options.locals();
    const w = vim("|a");
    expect(w.services!.options.restoreLocals(kept)).toEqual([]);
    expect(w.option("editor.text_width")).toBe(7);
  });
});
