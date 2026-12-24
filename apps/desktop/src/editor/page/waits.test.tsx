// @vitest-environment jsdom

/**
 * The one wait (`docs/design-language.md`, "The wait") on the Editor's
 * surfaces, on a machine that never answers: a file being read is never an
 * empty file, a folder being listed never an empty folder, a picker's
 * preview never another row's, and nothing reaches the text before it is
 * there. Every other surface is held to the same in `shell/waits.test.tsx`.
 */

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type {
  EditorFileReadWire,
  EditorListingWire,
} from "../../ipc/editorFiles";
import { monacoUnderJsdom } from "../monaco/jsdom.testKit";
import { monaco } from "../monaco/load";
import { settled, TestEditor, textFile } from "./controller.testKit";
import { FileTreeWindows } from "./fileTree/FileTree";
import { FileTree, type TreePorts } from "./fileTree/tree";
import { PreviewWindowsModel } from "./markdownPreview/preview";
import {
  PreviewWindows,
  type PreviewWindowPorts,
} from "./markdownPreview/PreviewWindows";
import { PickerLayer } from "./picker/Picker";
import { Pickers, type PickerPorts } from "./picker/pickers";
import { UnreadWindows } from "./UnreadWindows";

const never = <T,>(): Promise<T> => new Promise<T>(() => undefined);

/** Ports that never answer, but what is `given`. */
function silent<T extends object>(given: Partial<T>): T {
  return new Proxy(given as T, {
    get: (target, name) =>
      name in target ? target[name as keyof T] : () => never(),
  });
}

/** What the waits on screen say. */
const said = () =>
  [...document.querySelectorAll(".mac-wait")].map((one) => one.textContent);

beforeAll(() => {
  monacoUnderJsdom();
  Element.prototype.scrollIntoView = () => undefined;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  cleanup();
  for (const one of monaco.editor.getEditors()) one.dispose();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const A = "/w/a.txt";
const B = "/w/b.txt";
const NOTES = "/w/notes.md";

describe("a file being read", () => {
  const FILES = { [A]: "one\n", [B]: "bee\n" };

  it("is the wait for it, over the window, and not an empty file", async () => {
    const e = new TestEditor({ files: FILES });
    render(<UnreadWindows controller={e.controller} />);
    e.reads.hold();
    await act(async () => {
      e.openUnread({ file: { path: A } });
      await settled();
    });
    expect(said()).toEqual(["a.txt を読み込み中…"]);
    // Over Monaco, which has only the stand-in to draw.
    const cover = document.querySelector(".devhub-editor-unread");
    expect(cover?.parentElement).toBe(e.controller.current().host);

    await act(async () => {
      e.reads.release();
      await settled();
    });
    expect(said()).toEqual([]);
    expect(document.querySelector(".devhub-editor-unread")).toBeNull();
    expect(e.text).toBe("one");
  });

  it("takes no key and no commit until it is there, then takes them in order", async () => {
    const e = new TestEditor({ files: FILES });
    e.reads.hold();
    e.openUnread({ file: { path: A } });
    e.keys("i");
    e.controller.target.handleCommit("日本");
    e.keys("x<Esc>");
    await settled();
    expect(e.text).toBe("");
    expect(e.mode).toBe("normal");
    // Nor does Monaco's own input: a composition has nothing to type into.
    expect(
      e.controller
        .current()
        .editor.getOption(monaco.editor.EditorOption.readOnly),
    ).toBe(true);
    e.reads.release();
    await settled();
    expect(e.text).toBe("日本xone");
  });

  it("can be left while it is read, and what was typed at it goes with it", async () => {
    const e = new TestEditor({ files: FILES });
    await e.open(B);
    e.reads.hold();
    e.line("e a.txt");
    expect(e.controller.beingRead(e.controller.current().buffer)).toBe(true);
    e.keys("ddjj:");
    e.drawLine().submit("b#");
    expect(e.text).toBe("bee");
    e.reads.release();
    await settled();
    expect(e.text).toBe("bee");
    expect(e.modified()).toBe(false);
    e.line("e a.txt");
    expect(e.text).toBe("one");
  });

  it("is closed by its own :q and left by a key that is not on the text", async () => {
    const e = new TestEditor({ files: FILES });
    await e.open(B);
    e.reads.hold();
    e.line("e a.txt");
    e.keys("x[b");
    expect(e.text).toBe("bee");
    e.keys("]b");
    const window = e.controller.session.current;
    e.take();
    e.keys("x");
    e.line("q");
    expect(e.take()).toContain(`pane close editor:${String(window)} --top`);
  });

  it("takes :q after an insert as text, and as a command after <Esc>", async () => {
    const e = new TestEditor({ files: FILES });
    e.reads.hold();
    e.openUnread({ file: { path: A } });
    e.keys("ia:q");
    expect(e.controller.chrome.now().awaited).toBeUndefined();
    e.keys("<Esc>:");
    expect(e.controller.chrome.now().awaited).toBe(":");
    const line = e.drawLine();
    e.reads.release();
    await settled();
    line.cancel();
    expect(e.text).toBe("a:qone");
  });

  it("starts at the cursor it was left at, whatever was done while it was read", async () => {
    const e = new TestEditor({ files: { [A]: "one\ntwo\n", [B]: "bee\n" } });
    await e.open(A);
    e.keys("jl");
    e.line("e b.txt");
    await settled();
    e.line("bd 1");
    e.reads.hold();
    e.line("e a.txt");
    e.line("ls");
    e.reads.release();
    await settled();
    expect(e.cursor).toEqual([2, 2]);
  });

  it("is only its ground while it is asked whether to read a very large one", async () => {
    const e = new TestEditor({
      files: { [A]: { kind: "large", bytes: 12 * 1024 * 1024 } },
    });
    render(<UnreadWindows controller={e.controller} />);
    e.answers.hold();
    e.nextAnswer = 0;
    await act(async () => {
      e.openUnread({ file: { path: A } });
      await settled();
    });
    expect(
      document.querySelector(".devhub-editor-unread"),
    ).toBeEmptyDOMElement();
    e.reads.hold();
    await act(async () => {
      e.answers.release();
      await settled();
    });
    expect(said()).toEqual(["a.txt を読み込み中…"]);
  });

  it("says in the text's place that it did not come, and reads it again from there", async () => {
    const e = new TestEditor({
      files: {
        [A]: { kind: "refused", reason: "接続が切れました", failed: true },
      },
    });
    render(<UnreadWindows controller={e.controller} />);
    e.reads.hold();
    await act(async () => {
      e.openUnread({ file: { path: A } });
      e.keys("ddp");
      e.reads.release();
      await settled();
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "a.txt を読み込めませんでした接続が切れました",
    );
    // What was typed at it has no text to go to, and is said to be dropped.
    expect(e.reported.at(-1)?.summary).toBe(
      "待機中に入力した 3 個のキーを破棄しました",
    );
    const again = screen.getByRole("button", { name: "再試行" });
    // The keys stay the window's.
    expect(again).not.toHaveFocus();
    e.write(A, "one\n");
    e.reads.hold();
    await act(async () => {
      fireEvent.click(again);
      await settled();
    });
    expect(said()).toEqual(["a.txt を読み込み中…"]);
    await act(async () => {
      e.reads.release();
      await settled();
    });
    expect(e.text).toBe("one");
  });

  it("runs a line typed before it came once it is there, never on the stand-in", async () => {
    const e = new TestEditor({ files: FILES });
    await e.open(A);
    e.keys(":");
    const line = e.drawLine();
    e.reads.hold();
    // Another file opened from elsewhere, under the line.
    e.openUnread({ file: { path: B } });
    await settled();
    line.submit("s/bee/wasp/");
    await settled();
    expect(e.text).toBe("");
    expect(e.controller.chrome.now().awaited).toBeUndefined();
    e.reads.release();
    await settled();
    expect(e.text).toBe("wasp");
  });

  it("has no text for a preview until it is there", async () => {
    const e = new TestEditor({ files: FILES });
    e.reads.hold();
    e.openUnread({ file: { path: A } });
    const { buffer } = e.controller.current();
    expect(e.controller.beingRead(buffer)).toBe(true);
    expect(e.controller.modelOf(buffer)).toBeUndefined();
    e.reads.release();
    await settled();
    expect(e.controller.beingRead(buffer)).toBe(false);
    expect(e.controller.modelOf(buffer)?.getValue()).toBe("one");
  });
});

describe("the Markdown preview of a file being read", () => {
  it("is the wait for it, not an empty page nor that there is no Markdown", async () => {
    const e = new TestEditor({ files: { [NOTES]: "# Notes\n" } });
    const preview = new PreviewWindowsModel(e.controller);
    e.reads.hold();
    const from = e.openUnread({ file: { path: NOTES } });
    // The toggle asks the tree for a place beside it, which asks for its window.
    preview.toggle();
    const drawn = [...e.controller.session.buffers.values()].find(
      (one) => one.kind === "preview",
    )!;
    render(
      <PreviewWindows
        controller={e.controller}
        preview={preview}
        ports={silent<PreviewWindowPorts>({})}
      />,
    );
    await act(async () => {
      e.openUnread({ buffer: drawn.number, from });
      await settled();
    });
    expect(said()).toEqual(["notes.md を読み込み中…"]);
    expect(screen.queryByText(/バッファがありません/u)).toBeNull();

    await act(async () => {
      e.reads.release();
      await settled();
    });
    expect(said()).toEqual([]);
    expect(screen.getByRole("heading", { name: "Notes" })).toBeInTheDocument();
  });
});

describe("a folder being listed", () => {
  const ROOT: EditorListingWire = {
    kind: "entries",
    entries: [{ name: "src", directory: true }],
  };

  /** The tree drawn in a window of its own; `list` is the machine's answer. */
  async function tree(list: (path: string) => Promise<EditorListingWire>) {
    const e = new TestEditor();
    const made = new FileTree(
      "/w",
      silent<TreePorts>({ list, remote: undefined }),
      e.controller,
    );
    render(<FileTreeWindows controller={e.controller} tree={made} />);
    await act(async () => {
      e.openUnread({ buffer: "files" });
      await settled();
    });
    return made;
  }

  it("says so in the rows' place for the root", async () => {
    await tree(never);
    expect(screen.queryAllByRole("treeitem")).toEqual([]);
    expect(said()).toEqual(["w の中を読み込み中…"]);
  });

  it("says so at its row's end for a folder opened", async () => {
    const made = await tree((path) =>
      path === "/w" ? Promise.resolve(ROOT) : never(),
    );
    expect(said()).toEqual([]);
    await act(async () => {
      made.clickRow("/w/src");
      await settled();
    });
    const row = screen.getByRole("treeitem", { name: /src/u });
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(row).toHaveTextContent("中を読み込み中…");
  });

  it("says there that it could not be, and lists it again from there", async () => {
    const refused: EditorListingWire = {
      kind: "failed",
      reason: "接続が切れました",
    };
    let answer: EditorListingWire = refused;
    const asked: string[] = [];
    const made = await tree((path) => {
      asked.push(path);
      return Promise.resolve(answer);
    });
    const again = () => screen.getByRole("button", { name: "再試行" });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "w の中を読み込めません接続が切れました",
    );
    answer = ROOT;
    await act(async () => {
      fireEvent.click(again());
      await settled();
    });
    expect(screen.queryByRole("alert")).toBeNull();

    answer = refused;
    await act(async () => {
      made.clickRow("/w/src");
      await settled();
    });
    const row = () => screen.getByRole("treeitem", { name: /src/u });
    expect(row()).toHaveTextContent("中を読み込めません");
    asked.length = 0;
    answer = { kind: "entries", entries: [{ name: "a.ts", directory: false }] };
    await act(async () => {
      fireEvent.click(again());
      await settled();
    });
    // The button is not the row's press, which closes the folder.
    expect(row()).toHaveAttribute("aria-expanded", "true");
    expect(asked).toEqual(["/w/src"]);
    expect(
      screen.getByRole("treeitem", { name: /a\.ts/u }),
    ).toBeInTheDocument();
  });
});

describe("a picker's preview", () => {
  /** The files picker on `paths`, drawn; `readFile` is the preview's own read. */
  async function picker(
    e: TestEditor,
    paths: readonly string[],
    readFile: PickerPorts["readFile"],
  ): Promise<Pickers> {
    let search = 0;
    const ports: PickerPorts = {
      search: ({ id }) => {
        search = id;
      },
      cancelSearch: () => undefined,
      readFile,
    };
    const pickers = new Pickers(e.controller, ports);
    render(
      <PickerLayer pickers={pickers} controller={e.controller} ports={ports} />,
    );
    await act(async () => {
      pickers.show("files");
      pickers.searchEvent({ id: search, kind: "files", paths });
      pickers.searchEvent({
        id: search,
        kind: "done",
        count: paths.length,
        capped: false,
      });
      await settled();
    });
    return pickers;
  }
  const pane = () =>
    document.querySelector<HTMLElement>(".devhub-picker-preview")!;
  const text = () =>
    monaco.editor
      .getEditors()
      .find((one) => pane().contains(one.getContainerDomNode()))
      ?.getModel()
      ?.getValue();

  it("waits for the read of the buffer that has the file, and reads nothing itself", async () => {
    const e = new TestEditor({ files: { [A]: "one\n" } });
    e.reads.hold();
    e.openUnread({ file: { path: A } });
    const read = vi.fn<PickerPorts["readFile"]>(never);
    await picker(e, ["a.txt"], read);
    expect(said()).toEqual(["a.txt を読み込み中…"]);
    await act(async () => {
      e.reads.release();
      await settled();
    });
    expect(said()).toEqual([]);
    expect(text()).toBe("one");
    expect(read).not.toHaveBeenCalled();
  });

  it("says there that it did not come, and reads it again from there", async () => {
    const e = new TestEditor({ files: { [A]: "one\n" } });
    await e.open(A);
    let answer: EditorFileReadWire = {
      kind: "refused",
      reason: "接続が切れました",
      failed: true,
    };
    await picker(e, ["b.txt"], () => Promise.resolve(answer));
    expect(pane()).toHaveTextContent(
      "b.txt を読み込めませんでした接続が切れました",
    );
    answer = textFile("bee\n");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "再試行" }));
      await settled();
    });
    expect(text()).toBe("bee\n");
    expect(pane().querySelector('[role="alert"]')).toBeNull();
    expect(document.querySelector(".picker-input")).toHaveFocus();
  });

  it("is its row's or the wait for it, never the row's before", async () => {
    const e = new TestEditor({ files: { [A]: "one\n" } });
    await e.open(A);
    const pickers = await picker(e, ["c.txt", "b.txt"], (path) =>
      path === B ? never() : Promise.resolve(textFile("alpha\n")),
    );
    expect(text()).toBe("alpha\n");
    expect(said()).toEqual([]);

    await act(async () => {
      // The preview's Monaco has a field of its own: the picker's is meant.
      fireEvent.keyDown(document.querySelector(".picker-input")!, {
        key: "ArrowDown",
      });
      await settled();
    });
    expect(pickers.previewTarget()?.path).toBe(B);
    expect(text()).toBeUndefined();
    expect(said()).toEqual(["b.txt を読み込み中…"]);
    expect(pane()).toContainElement(document.querySelector(".mac-wait"));
  });
});
