// @vitest-environment jsdom
/**
 * A view's keys over a real Monaco under jsdom (`viewKeys.ts`): an
 * action handed both numbers of an inline diff's line, a side by side's
 * side, the composer by `a`, a changing key's beep, the Editor's keys.
 */

import { anEditorBinding } from "../../../model/keybindings.testKit";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  ActionItem,
  DiffViewNode,
} from "../../../../../../packages/extension-api/devhub";
import { monacoUnderJsdom } from "../../monaco/jsdom.testKit";
import { monaco } from "../../monaco/load";
import { editorOptions } from "../../monaco/options";
import { mergeDiff } from "../../../model/lineDiff";
import type { ExtensionPage, PageView } from "./surface";
import { HAS_KEYS } from "../../monaco/view";
import { ViewKeys } from "./viewKeys";
import { forgetPersonBindings, setPersonBindings } from "../personKeymap";
import { placeTables } from "../placeTables.testKit";
import { fakeOf } from "../../../model/fake.testKit";

beforeAll(monacoUnderJsdom);

const made: { dispose(): void }[] = [];
afterEach(() => {
  forgetPersonBindings();
  for (const one of made.splice(0)) one.dispose();
});

function editorOf(
  text: string,
  options: monaco.editor.IEditorOptions = {},
): monaco.editor.ICodeEditor {
  const host = document.createElement("div");
  document.body.append(host);
  const model = monaco.editor.createModel(text);
  const editor = monaco.editor.create(host, {
    ...editorOptions(model),
    ...options,
    model,
    dimension: { width: 400, height: 200 },
  });
  made.push(editor, model);
  return editor;
}

/** A page that records what a view hands it. */
function fakePage() {
  const acted: { name: string; item: ActionItem }[] = [];
  const helps: unknown[] = [];
  const views = new Map<string, PageView>();
  const said: { summary: string; level: "error" | "info" }[] = [];
  const page = fakeOf<ExtensionPage>("ExtensionPage", {
    say: (one: { summary: string; level: "error" | "info" }) => said.push(one),
    state: {},
    attachView: (region: string, view: PageView) => {
      views.set(region, view);
      return () => views.delete(region);
    },
    act: (name: string, item: ActionItem) => acted.push({ name, item }),
    viewHelp: (choices: unknown) => helps.push(choices),
    writeClipboard: () => undefined,
    clickView: () => undefined,
    viewMoved: () => undefined,
    shown: false,
  });
  return { page, acted, helps, views, said };
}

const node = (layout: "inline" | "sideBySide"): DiffViewNode => ({
  type: "diffView",
  id: "file",
  layout,
  old: { text: "a\nb\nc\n" },
  new: { text: "a\nB\nc\n" },
  composer: {
    id: "k",
    line: 2,
    side: "new",
    value: "",
    change: "draft",
    submit: { name: "send", label: "Send" },
    cancel: { name: "drop", label: "Cancel" },
  },
  actions: [
    { name: "comment", label: "Comment", key: "c" },
    { name: "open", label: "Open", key: "e", overrides: ["e"] },
    { name: "taken", label: "Taken", key: "w" },
  ],
});

describe("a view's keys", () => {
  it("hands an inline diff's action both numbers, and a visual range", () => {
    const lines = mergeDiff("a\nb\nc\n", "a\nB\nc\n");
    const editor = editorOf(lines.map((l) => l.text).join("\n"));
    const { page, acted } = fakePage();
    const keys = new ViewKeys({
      page,
      region: "r",
      sides: [{ editor, merged: () => lines }],
      selectedText: () => "",
    });
    keys.update(node("inline"));
    // Line 2 is the removed `b` (old 2), line 3 the added `B` (new 2).
    expect(keys.key("j")).toBe("done");
    expect(keys.key("c")).toBe("done");
    expect(acted[0]).toEqual({
      name: "comment",
      item: {
        node: "file",
        view: { cursor: { line: 2, column: 1, old: 2 } },
      },
    });
    keys.key("V");
    keys.key("j");
    keys.key("e");
    expect(acted[1].name).toBe("open");
    expect(acted[1].item.view?.range).toEqual({
      start: { line: 2, column: 1, old: 2 },
      end: { line: 3, column: 1, new: 2 },
    });
    expect(keys.refused()).toEqual([
      "taken（w）: w はビューの w です。使うには overrides に指定してください",
    ]);
    keys.dispose();
  });

  it("says where its cursor is, on which side, and its search but while the line is open", () => {
    const { page } = fakePage();
    const moved = vi.spyOn(page, "viewMoved");
    const keys = new ViewKeys({
      page,
      region: "r",
      sides: [
        { editor: editorOf("a\nb\nc"), side: "old" },
        { editor: editorOf("a\nB\nc"), side: "new" },
      ],
      selectedText: () => "",
    });
    expect(keys.status()).toBeUndefined();
    keys.update(node("sideBySide"));
    moved.mockClear();
    keys.key("j");
    expect(moved).toHaveBeenCalled();
    expect(keys.status()).toEqual({
      mode: "normal",
      line: 2,
      column: 1,
      side: "new",
    });
    // The other side, at the line beside it.
    keys.key("<Tab>");
    keys.key("/");
    expect(keys.status()).toMatchObject({ line: 2, side: "old" });
    expect(keys.status()?.search).toBeUndefined();
    keys.lineContext("/", () => undefined).target?.handleLine("c");
    expect(keys.status()).toMatchObject({
      line: 3,
      side: "old",
      search: { pattern: "c", index: 1, total: 1 },
    });
    keys.dispose();
  });

  it("says its keys as they are bound now", () => {
    const { page, helps } = fakePage();
    const keys = new ViewKeys({
      page,
      region: "r",
      sides: [{ editor: editorOf("a\nb") }],
      selectedText: () => "",
    });
    keys.update(node("inline"));
    const said = () => {
      keys.key("g");
      keys.key("?");
      const choices = helps.at(-1) as { label: string; detail: string }[];
      return choices.find((one) => one.label === "移動")?.detail.split(" ");
    };
    // `e` is an action's here.
    expect(said()).toEqual([..."hjklwb", "gg", "G", "%", "<C-d>", "<C-u>"]);
    setPersonBindings({
      bindings: [
        anEditorBinding({
          keys: ["<C-n>"],
          place: "normal",
          command: "motion:down",
          source: ["keybindings", 0],
        }),
      ],
      taken: [],
      places: placeTables(),
    });
    expect(said()?.[1]).toBe("<C-n>");
    keys.dispose();
  });

  it("moves over a view drawn with folding off, as viewParts draws it: no folds", () => {
    const editor = editorOf("a\nb\nc", { folding: false });
    const { page, said } = fakePage();
    const keys = new ViewKeys({
      page,
      region: "r",
      sides: [{ editor }],
      selectedText: () => "",
    });
    keys.update(node("inline"));
    expect(keys.key("j")).toBe("done");
    expect(keys.key("G")).toBe("done");
    expect(said).toEqual([]);
    expect(editor.getPosition()?.lineNumber).toBe(3);
    keys.dispose();
  });

  it("enters the composer by a, beeps on a changing key", () => {
    const editor = editorOf("a\nb");
    const { page, said } = fakePage();
    let composed = 0;
    const keys = new ViewKeys({
      page,
      region: "r",
      sides: [{ editor }],
      selectedText: () => "",
      compose: () => {
        composed += 1;
      },
    });
    keys.update(node("inline"));
    expect(keys.key("a")).toBe("done");
    expect(composed).toBe(1);
    expect(keys.key("x")).toBe("beep");
    // Said as a notice, in plain words without Vim's code; there is no
    // message line under the view.
    expect(said).toEqual([
      { summary: "読み取り専用のため変更できません", level: "error" },
    ]);
    // `q` is no macro in a view (the page's own, unbound here).
    expect(keys.key("q")).toBe("beep");
    // `m` waits for its mark: `:` is no mark, and not the Editor's then.
    expect(keys.key("m")).toBe("done");
    expect(keys.key(":")).toBe("beep");
    keys.key("/");
    expect(keys.line).toBe("/");
    // The one command line runs in this view's engine (`lineContext`).
    let focused = 0;
    const line = keys.lineContext("/", () => {
      focused += 1;
    });
    line.target?.lineOpened({ take: () => undefined, text: "" });
    line.target?.previewSearch("/", "b");
    expect(keys.lineNote).toEqual({ text: "1/1", error: false });
    line.target?.handleLine("b");
    expect(keys.line).toBeUndefined();
    expect(keys.lineNote).toBeUndefined();
    line.target?.focus();
    expect(focused).toBe(1);
    keys.dispose();
  });

  it("moves between a side by side diff's sides by <Tab>", () => {
    const old = editorOf("a\nb\nc");
    const now = editorOf("a\nB\nc");
    const { page, acted } = fakePage();
    const keys = new ViewKeys({
      page,
      region: "r",
      sides: [
        { editor: old, side: "old" },
        { editor: now, side: "new" },
      ],
      selectedText: () => "",
    });
    keys.update(node("sideBySide"));
    keys.key("j");
    keys.key("c");
    expect(acted[0].item.view?.cursor).toEqual({
      line: 2,
      column: 1,
      new: 2,
      side: "new",
    });
    expect(keys.key("<Tab>")).toBe("done");
    keys.key("G");
    keys.key("c");
    expect(acted[1].item.view?.cursor).toEqual({
      line: 3,
      column: 1,
      old: 3,
      side: "old",
    });
    keys.dispose();
  });

  it("fills the caret of the side the keys act on alone, and none while they are elsewhere", () => {
    const old = editorOf("a\nb\nc");
    const now = editorOf("a\nB\nc");
    const { page } = fakePage();
    const keys = new ViewKeys({
      page,
      region: "r",
      sides: [
        { editor: old, side: "old" },
        { editor: now, side: "new" },
      ],
      selectedText: () => "",
    });
    const filled = () =>
      [old, now].map((one) =>
        one.getContainerDomNode().classList.contains(HAS_KEYS),
      );
    keys.setKeys(true);
    keys.update(node("sideBySide"));
    expect(filled()).toEqual([false, true]);
    keys.key("<Tab>");
    expect(filled()).toEqual([true, false]);
    keys.setKeys(false);
    expect(filled()).toEqual([false, false]);
    keys.dispose();
  });

  it("keeps its cursor in the text when the part gives a shorter one", () => {
    const editor = editorOf("a\nb\nc");
    const { page, acted } = fakePage();
    const keys = new ViewKeys({
      page,
      region: "r",
      sides: [{ editor }],
      selectedText: () => "",
    });
    const same = node("inline");
    keys.update(same);
    keys.key("G");
    editor.getModel()?.setValue("x");
    keys.update(same);
    for (const key of ["j", "k", "v", "y", "c"]) keys.key(key);
    expect(acted.at(-1)?.item.view?.cursor).toMatchObject({ line: 1 });
    keys.dispose();
  });
});
