/** The tree shown again (`tree.ts`, "What it shows, kept"): revealed to the open file, else as it was left. */

import { afterAll, describe, expect, it } from "vitest";
import type {
  ContextMenuRequestWire,
  EditorFileTreeViewWire,
  EditorListingWire,
  EditorTreeOpWire,
} from "../../../ipc/contract";
import { forgetPersonBindings, setPersonBindings } from "../personKeymap";
import { addBuffer } from "../../session/buffers";
import { withFilesBuffer } from "../../session/fileTree";
import {
  addEntry,
  addWindow,
  emptySession,
  paneOf,
  type Session,
  type WindowId,
} from "../../session/model";
import { FileTree, type TreeEditor, type TreePorts } from "./tree";

/** The Workspace's files; a folder is any path's prefix. */
const DISK = ["/w/a/b/c.ts", "/w/a/d.ts", "/w/e.ts", "/w/f/g.ts"];

function listing(dir: string): EditorListingWire {
  const names = new Map<string, boolean>();
  for (const path of DISK) {
    if (!path.startsWith(`${dir}/`)) continue;
    const [name, ...rest] = path.slice(dir.length + 1).split("/");
    names.set(name!, rest.length > 0 || (names.get(name!) ?? false));
  }
  return {
    kind: "entries",
    entries: [...names].map(([name, directory]) => ({ name, directory })),
  };
}

/** A page with one Editor window on `file` (none: untitled) and the tree's window to show or hide. */
function page(file: string | undefined, restored?: EditorFileTreeViewWire) {
  let session: Session = emptySession("/w").session;
  const text =
    file === undefined
      ? addEntry(session, { kind: "untitled" })
      : addBuffer(session, file);
  session = text.session;
  const editorWindow = addWindow(session, {
    buffer: text.buffer,
    cursorsByBuffer: new Map(),
  });
  session = { ...editorWindow.session, current: editorWindow.window };
  const listeners = new Set<() => void>();
  /** What each step applied asked main for (a pane closed, focused). */
  const effects: unknown[] = [];
  const listed: string[] = [];
  const ops: EditorTreeOpWire[] = [];
  const clipboard: string[] = [];
  const panes: (readonly string[])[] = [];
  const menus: ContextMenuRequestWire[] = [];
  const choose: { next: string | undefined } = { next: undefined };
  const entries: {
    repository: string;
    id: string;
    root: string;
    paths: readonly string[];
  }[] = [];
  const set = (next: Session) => {
    session = next;
    for (const listener of [...listeners]) listener();
  };
  const ports: TreePorts = {
    list: (path) => {
      listed.push(path);
      return Promise.resolve(listing(path));
    },
    op: (op) => {
      ops.push(op);
      return Promise.resolve(
        op.kind === "transfer"
          ? {
              done: op.paths.map((from) => ({
                from,
                path: `${op.folder}/${from.slice(from.lastIndexOf("/") + 1)}`,
              })),
              failed: [],
            }
          : { done: [], failed: [] },
      );
    },
    reveal: () => Promise.resolve({ kind: "done" }),
    writeClipboard: (text) => {
      clipboard.push(text);
      return Promise.resolve();
    },
    runPane: (words) => {
      panes.push(words);
      return Promise.resolve();
    },
    showMenu: (request) => {
      menus.push(request);
      return Promise.resolve(choose.next);
    },
    entries: () =>
      Promise.resolve([
        {
          repository: "o/ext",
          entries: [
            { id: "lint", title: "Lint" },
            { id: "open", title: "Open folder", when: { pathIs: "folder" } },
          ],
        },
      ]),
    runEntry: (repository, id, root, paths) => {
      entries.push({ repository, id, root, paths });
      return Promise.resolve();
    },
    watch: () => undefined,
    ask: () => Promise.resolve(0),
    remote: undefined,
  };
  const editor = {
    get session() {
      return session;
    },
    apply: (step: {
      readonly session: Session;
      readonly effects?: unknown;
    }) => {
      effects.push(step.effects);
      set(step.session);
    },
    focus: () => undefined,
    hasKeys: () => true,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    report: () => undefined,
    waitsForKey: () => false,
    textWindow: (): WindowId => editorWindow.window,
    markJump: () => undefined,
  } as unknown as TreeEditor;
  const tree = new FileTree("/w", ports, editor, restored);
  let treeWindow: WindowId | undefined;
  return {
    tree,
    listed,
    ops,
    clipboard,
    panes,
    menus,
    choose,
    entries,
    get session() {
      return session;
    },
    effects,
    /** Another window on the tree, current: its id. */
    show(): WindowId {
      const files = withFilesBuffer(session);
      const added = addWindow(files.session, {
        buffer: files.buffer,
        cursorsByBuffer: new Map(),
      });
      treeWindow = added.window;
      set({ ...added.session, current: added.window });
      return added.window;
    },
    hide() {
      const windows = new Map(session.windows);
      if (treeWindow !== undefined) windows.delete(treeWindow);
      set({ ...session, windows, current: editorWindow.window });
    },
  };
}

const settle = () => new Promise((done) => setTimeout(done, 0));
const paths = (tree: FileTree) => tree.view().rows.map((row) => row.path);

describe("the tree of a page discarded and made again", () => {
  it("is as the page that went left it: its folders, listed again, its cursor and its scroll", async () => {
    const first = page(undefined);
    first.show();
    await settle();
    first.tree.clickRow("/w/f");
    await settle();
    first.tree.sighted(0);
    first.tree.scrolled(48);
    const before = paths(first.tree);
    expect(before).toContain("/w/f/g.ts");
    const kept = first.tree.kept();
    expect(kept).toEqual({
      root: "/w",
      expanded: ["/w/f"],
      cursor: "/w/f",
      scrollTop: 48,
    });

    const again = page(undefined, kept);
    again.show();
    await settle();
    expect(paths(again.tree)).toEqual(before);
    expect(again.listed).toContain("/w/f");
    expect(again.tree.scrollTop).toBe(48);
    const view = again.tree.view();
    expect(view.rows[view.cursor]?.path).toBe("/w/f");
    // The cursor given back did not move: the kept scroll stays.
    expect(view.sight).toBe(false);
  });
});

describe("the tree shown", () => {
  it("opens the folders down to the open file, its row the cursor's, brought into sight", async () => {
    const p = page("/w/a/b/c.ts");
    p.show();
    await settle();
    const view = p.tree.view();
    expect(paths(p.tree)).toEqual([
      "/w/a",
      "/w/a/b",
      "/w/a/b/c.ts",
      "/w/a/d.ts",
      "/w/f",
      "/w/e.ts",
    ]);
    expect(view.rows[view.cursor]?.path).toBe("/w/a/b/c.ts");
    expect(view.sight).toBe(true);
    p.tree.sighted(120);
    expect(p.tree.view().sight).toBe(false);
    expect(p.tree.scrollTop).toBe(120);
  });

  it("with no file open, is as it was left: its folders and its scroll", async () => {
    const p = page(undefined);
    p.show();
    await settle();
    p.tree.clickRow("/w/f");
    await settle();
    p.tree.sighted(0);
    p.tree.scrolled(48);
    const before = paths(p.tree);
    expect(before).toContain("/w/f/g.ts");
    p.hide();
    p.show();
    await settle();
    expect(paths(p.tree)).toEqual(before);
    expect(p.tree.scrollTop).toBe(48);
    expect(p.tree.view().sight).toBe(false);
  });

  it("lists its shown folders again each time it is shown, keeping their rows meanwhile", async () => {
    const p = page(undefined);
    p.show();
    await settle();
    p.tree.clickRow("/w/f");
    await settle();
    p.hide();
    p.listed.length = 0;
    p.show();
    expect(paths(p.tree)).toContain("/w/f/g.ts");
    expect([...p.listed].sort()).toEqual(["/w", "/w/f"]);
  });

  it("a listing that comes does not ask for sight; a cursor move does", async () => {
    const p = page(undefined);
    p.show();
    await settle();
    p.tree.sighted(0);
    p.tree.listingChanged({ directory: "/w", listing: listing("/w") });
    expect(p.tree.view().sight).toBe(false);
    p.tree.handleKey("j");
    expect(p.tree.view().sight).toBe(true);
  });
});

describe("two windows on the one tree", () => {
  it("the keys and q are the current window's; the other stays, showing the tree", async () => {
    const p = page(undefined);
    p.show(); // the other window on the tree, which stays
    const second = p.show();
    await settle();
    expect(p.tree.focused).toBe(true);
    p.effects.length = 0;
    // The close is main's: its pane is asked closed, the other's is not.
    p.tree.close();
    expect(p.effects).toEqual([
      [{ type: "pane", words: ["close", paneOf(second), "--top"] }],
    ]);
    expect(p.tree.open).toBe(true);
  });
});

// The table "the file operations" set (at collection) is put away after the
// file: the files run after this one in its worker read their own.
afterAll(forgetPersonBindings);

describe("the file operations", () => {
  const keys = (p: ReturnType<typeof page>, ...typed: string[]) => {
    for (const key of typed) p.tree.handleKey(key);
  };
  // DevHub's defaults for `files`, as main sends them.
  setPersonBindings({
    bindings: [],
    taken: [],
    places: {
      files: [
        { keys: "<D-c>", command: "files:copy", source: "default" },
        { keys: "<D-x>", command: "files:cut", source: "default" },
        { keys: "<D-v>", command: "files:paste", source: "default" },
        { keys: "<D-d>", command: "files:duplicate", source: "default" },
        { keys: "gy", command: "files:copyPath", source: "default" },
        { keys: "Y", command: "files:copyRelativePath", source: "default" },
      ],
      picker: [],
      field: [],
    },
  });

  it("copy and paste: one copy into the folder of the row, main naming it", async () => {
    const p = page(undefined);
    p.show();
    await settle();
    p.tree.clickRow("/w/e.ts");
    keys(p, "<D-c>");
    p.tree.clickRow("/w/f");
    await settle();
    keys(p, "<D-v>");
    await settle();
    expect(p.ops).toEqual([
      {
        kind: "transfer",
        root: "/w",
        way: "copy",
        paths: ["/w/e.ts"],
        folder: "/w/f",
      },
    ]);
  });

  it("cut and paste moves once, the cut row drawn dragged meanwhile", async () => {
    const p = page(undefined);
    p.show();
    await settle();
    p.tree.clickRow("/w/e.ts");
    keys(p, "<D-x>");
    expect(p.tree.view().cut).toBe("/w/e.ts");
    p.tree.clickRow("/w/a");
    await settle();
    keys(p, "<D-v>");
    await settle();
    expect(p.ops.map((op) => op.kind === "transfer" && op.way)).toEqual([
      "move",
    ]);
    expect(p.tree.view().cut).toBeUndefined();
    keys(p, "<D-v>");
    await settle();
    expect(p.ops).toHaveLength(1);
  });

  it("a sequence of the table waits, and one that goes nowhere is the list's (gg)", async () => {
    const p = page(undefined);
    p.show();
    await settle();
    p.tree.clickRow("/w/e.ts");
    keys(p, "g", "y");
    await settle();
    expect(p.clipboard).toEqual(["/w/e.ts"]);
    keys(p, "Y");
    await settle();
    expect(p.clipboard).toEqual(["/w/e.ts", "e.ts"]);
    keys(p, "g", "g");
    expect(p.tree.view().cursor).toBe(0);
  });

  it("the right-click menu: the row's commands with their keys, the extensions' entries that hold", async () => {
    const p = page(undefined);
    p.show();
    await settle();
    await p.tree.openMenu("/w/e.ts", { x: 1, y: 2 });
    const menu = p.menus[0]!;
    expect(menu.at).toEqual({ x: 1, y: 2 });
    expect(p.tree.view().rows[p.tree.view().cursor]?.path).toBe("/w/e.ts");
    const copy = menu.items.find((item) => item.id === "copy");
    expect(copy).toMatchObject({ label: "コピー", accelerator: "Cmd+C" });
    // Nothing kept: no paste.
    expect(menu.items.find((item) => item.id === "paste")?.enabled).toBe(false);
    // A file row: the folder entry is not offered.
    expect(menu.items.map((item) => item.label)).toContain("Lint");
    expect(menu.items.map((item) => item.label)).not.toContain("Open folder");
    p.choose.next = menu.items.find((item) => item.label === "Lint")!.id;
    await p.tree.openMenu("/w/e.ts", { x: 1, y: 2 });
    expect(p.entries).toEqual([
      { repository: "o/ext", id: "lint", root: "/w", paths: ["/w/e.ts"] },
    ]);
    p.choose.next = "openInTerminal";
    await p.tree.openMenu("/w/e.ts", { x: 1, y: 2 });
    expect(p.panes).toEqual([["tab", "new", "--cwd", "/w", "--focus"]]);
  });

  it("below the rows, the menu is the root's: nothing to cut, a folder's entries", async () => {
    const p = page(undefined);
    p.show();
    await settle();
    await p.tree.openMenu(undefined, { x: 0, y: 0 });
    const items = p.menus[0]!.items;
    expect(items.find((item) => item.id === "cut")?.enabled).toBe(false);
    expect(
      items.find((item) => item.id === "newFile")?.enabled,
    ).toBeUndefined();
    expect(items.map((item) => item.label)).toContain("Open folder");
  });

  it("a row is not marked to land in itself or under itself", async () => {
    const p = page(undefined);
    p.show();
    await settle();
    p.tree.clickRow("/w/a");
    await settle();
    expect(p.tree.dropFolder("/w/a/b", "/w/a")).toBeUndefined();
    expect(p.tree.dropFolder("/w/f", "/w/a")).toBe("/w/f");
    expect(p.tree.dropFolder(undefined, "/w/a")).toBe("/w");
  });
});
