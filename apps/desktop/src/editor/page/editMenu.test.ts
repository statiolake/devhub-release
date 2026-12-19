import { describe, expect, it } from "vitest";
import { editMenu, type EditMenuFacts } from "./editMenu";

const facts = (over: Partial<EditMenuFacts> = {}): EditMenuFacts => ({
  mode: "normal",
  modifiable: true,
  provides: () => true,
  ...over,
});

const byId = (f: EditMenuFacts) =>
  Object.fromEntries(editMenu(f).map((item) => [item.id, item]));

describe("the right-click menu", () => {
  it("lists the clipboard's items, then the language server's, then the diagnostics'", () => {
    expect(editMenu(facts()).map((i) => [i.label, i.keys.join("")])).toEqual([
      ["切り取り", "<Cut>"],
      ["コピー", "<Copy>"],
      ["貼り付け", "<Paste>"],
      ["すべて選択", "<SelectAll>"],
      ["定義へ移動", "<C-]>"],
      ["参照を検索", "gr"],
      ["名前の変更", "gR"],
      ["コードアクション", "g."],
      ["診断を表示", ":diagnostic<CR>"],
      ["すべての診断を表示", ":diagnostics<CR>"],
    ]);
    expect(byId(facts()).definition.separatorBefore).toBe(true);
    expect(byId(facts()).diagnostics.separatorBefore).toBe(true);
  });

  it("greys what a read-only buffer cannot do", () => {
    const items = byId(facts({ modifiable: false }));
    expect(items.cut.enabled).toBe(false);
    expect(items.paste.enabled).toBe(false);
    expect(items.rename.enabled).toBe(false);
    expect(items.copy.enabled).toBe(true);
    expect(items.selectAll.enabled).toBe(true);
    expect(items.definition.enabled).toBe(true);
  });

  it("greys a server's item when no server provides it", () => {
    const items = byId(
      facts({ provides: (feature) => feature === "references" }),
    );
    expect(items.definition.enabled).toBe(false);
    expect(items.references.enabled).toBe(true);
    expect(items.rename.enabled).toBe(false);
    expect(items.codeAction.enabled).toBe(false);
    expect(items.diagnostics.enabled).toBe(false);
    // Every file's list asks the hosts, whatever this buffer's servers are.
    expect(items.allDiagnostics.enabled).toBe(true);
  });

  it("runs a server's item as a normal-mode command from any mode", () => {
    expect(byId(facts({ mode: "insert" })).references.keys).toEqual([
      "<C-o>",
      "g",
      "r",
    ]);
    expect(byId(facts({ mode: "visualLine" })).definition.keys).toEqual([
      "<Esc>",
      "<C-]>",
    ]);
    // The GUI keys are every mode's already.
    expect(byId(facts({ mode: "insert" })).copy.keys).toEqual(["<Copy>"]);
  });

  it("puts an extension's items after a separator", () => {
    const extra = [
      { id: "x.one", label: "一", keys: [], enabled: true },
      { id: "x.two", label: "二", keys: [], enabled: true },
    ];
    const items = editMenu(facts(), extra);
    expect(items.slice(-2).map((i) => [i.id, i.separatorBefore])).toEqual([
      ["x.one", true],
      ["x.two", undefined],
    ]);
  });
});
