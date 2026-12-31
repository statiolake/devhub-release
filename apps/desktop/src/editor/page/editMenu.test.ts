import { anEditorBinding } from "../../model/keybindings.testKit";
import { describe, expect, it } from "vitest";
import { builtinRegistry } from "../core/builtins";
import { parseKeys } from "../core/keys";
import {
  FakeLanguageFeatures,
  fakeLanguages,
} from "../core/languageFeatures.testKit";
import { vim } from "../core/vim.testKit";
import type { EditorBinding } from "../../model/keybindings";
import type { Feature } from "../../model/languageRequests";
import { editMenu, type EditMenuFacts } from "./editMenu";
import { menuLabel } from "./menuKeys";

const facts = (
  over: Partial<EditMenuFacts> = {},
  bindings: readonly EditorBinding[] = [],
): EditMenuFacts => ({
  mode: "normal",
  modifiable: true,
  provides: () => true,
  keysOf: builtinRegistry("mac").withBindings(bindings, []).keysOf,
  ...over,
});

const byId = (f: EditMenuFacts) =>
  Object.fromEntries(editMenu(f).map((item) => [item.id, item]));

const bind = (keys: string, command: string): EditorBinding =>
  anEditorBinding({
    place: "normal",
    keys: parseKeys(keys),
    command,
    source: { kind: "person", row: 0 },
  });

describe("the right-click menu", () => {
  it("lists the clipboard's items, then the language server's, then the diagnostics', each by its act's title and keys", () => {
    expect(editMenu(facts()).map((i) => [i.label, i.accelerator])).toEqual([
      ["切り取り", "Cmd+X"],
      ["コピー", "Cmd+C"],
      ["貼り付け", "Cmd+V"],
      ["すべて選択", "Cmd+A"],
      ["定義へ移動", "Ctrl+]"],
      ["参照を一覧で表示（gr）", undefined],
      ["シンボルの名前を変更（gR）", undefined],
      ["コードアクションを選ぶ（g.）", undefined],
      ["カーソル行の診断を表示（gd）", undefined],
      ["ワークスペースの診断を一覧で表示（gp）", undefined],
    ]);
    expect(byId(facts()).definitionJump.separatorBefore).toBe(true);
    expect(byId(facts()).diagnosticFloat.separatorBefore).toBe(true);
  });

  it("shows the keys an act is bound to now, and none when it has none", () => {
    const items = byId(
      facts({}, [
        bind("gr", "action:hover"),
        bind("gR", "action:references"),
        bind("<M-c>", "action:codeAction"),
        bind("<M-v>", "alias:guiPaste"),
        bind("<D-v>", ""),
      ]),
    );
    expect(items.references.label).toBe("参照を一覧で表示（gR）");
    expect(items.rename.label).toBe("シンボルの名前を変更");
    expect(items.codeAction).toMatchObject({
      label: "コードアクションを選ぶ",
      accelerator: "Alt+C",
    });
    expect(items.guiPaste.accelerator).toBe("Alt+V");
  });

  it("greys what a read-only buffer cannot do", () => {
    const items = byId(facts({ modifiable: false }));
    expect(items.guiCut.enabled).toBe(false);
    expect(items.guiPaste.enabled).toBe(false);
    expect(items.rename.enabled).toBe(false);
    expect(items.guiCopy.enabled).toBe(true);
    expect(items.guiSelectAll.enabled).toBe(true);
    expect(items.definitionJump.enabled).toBe(true);
  });

  it("greys a server's item when no server provides it", () => {
    const items = byId(
      facts({ provides: (feature) => feature === "references" }),
    );
    expect(items.definitionJump.enabled).toBe(false);
    expect(items.references.enabled).toBe(true);
    expect(items.rename.enabled).toBe(false);
    expect(items.codeAction.enabled).toBe(false);
    expect(items.diagnosticFloat.enabled).toBe(false);
    // Every file's list asks the hosts, whatever this buffer's servers are.
    expect(items.diagnosticsList.enabled).toBe(true);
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

describe("an item chosen", () => {
  /** What `id`, chosen in the mode `before` leaves, asks a server for, with the person's keys elsewhere. */
  const asked = (id: string, before: string) => {
    const provided: Feature[] = ["references", "definition", "codeAction"];
    const features = new FakeLanguageFeatures(new Set(provided), "fake-ls");
    const v = vim("a |b c", {
      language: { languages: fakeLanguages, features },
      options: { "editor.language": "rust" },
      bindings: [
        { in: "normal", keys: "gr", command: "action:hover" },
        { in: "normal", keys: ":", command: "motion:right" },
        { in: "visual", keys: ":", command: "motion:right" },
        { in: "insert", keys: "<C-o>", command: "" },
      ],
    });
    v.keys(before);
    v.engine.feed(byId(facts({ mode: v.engine.mode }))[id].keys);
    return features.requests.map(({ feature, at }) => [feature, at]);
  };

  it.each([
    ["normal", ""],
    ["insert", "i"],
    ["visual", "v"],
  ])("runs its act from %s mode whatever its keys are now", (_, before) => {
    expect(asked("references", before).map(([one]) => one)).toEqual([
      "references",
    ]);
    expect(asked("definitionJump", before).map(([one]) => one)).toEqual([
      "definition",
    ]);
  });

  it("asks a code action for the selection", () => {
    expect(asked("codeAction", "vl")).toEqual([
      [
        "codeAction",
        expect.objectContaining({
          range: expect.objectContaining({ startColumn: 3, endColumn: 5 }),
        }),
      ],
    ]);
  });
});

describe("a menu's keys", () => {
  it("are a chord in the key column, else a bare key, else the sequence after the title", () => {
    const of = (...keys: string[]) =>
      menuLabel(
        "x",
        keys.map((one) => parseKeys(one)),
      );
    expect(of("gy", "r", "<D-c>")).toEqual({
      label: "x",
      accelerator: "Cmd+C",
    });
    expect(of("gy", "R")).toEqual({ label: "x", accelerator: "Shift+R" });
    expect(of("gy")).toEqual({ label: "x（gy）" });
    expect(of()).toEqual({ label: "x" });
  });
});
