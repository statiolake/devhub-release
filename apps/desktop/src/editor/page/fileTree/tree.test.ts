/** The tree shown again (`tree.ts`, "What it shows, kept"): revealed to the open file, else as it was left. */

import { nextMoment } from "../../../model/waiting.testKit";
import { withOwnBuffer } from "../../session/ownBuffers";
import { parseKeys } from "../../../model/vimKeys";
import { placeTables } from "../placeTables.testKit";
import { machineFile } from "../../../model/workspaceFile";
import { afterAll, describe, expect, it } from "vitest";
import type {
  EditorListingWire,
  EditorTreeOpWire,
} from "../../../ipc/editorFiles";
import type { EditorFileTreeViewWire } from "../../../ipc/editor";
import type { ContextMenu } from "../../../ipc/contextMenu";
import { forgetPersonBindings, setPersonBindings } from "../personKeymap";
import { addBuffer, movedBuffers, unsavedAt } from "../../session/buffers";
import {
  addEntry,
  addWindow,
  bufferOf,
  emptySession,
  paneOf,
  withBuffer,
  type BufferEntry,
  type Session,
  type WindowId,
} from "../../session/model";
import { FileTree, type TreeEditor, type TreePorts } from "./tree";
import { fakeOf } from "../../../model/fake.testKit";
import type { Notice } from "../../../model/notice";
import type { QuickPickRequestWire } from "../../../ipc/quickPick";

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
      : addBuffer(session, machineFile(file));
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
  /** The folders main was told to follow, each time it was. */
  const followed: (readonly string[])[] = [];
  const ops: EditorTreeOpWire[] = [];
  const clipboard: string[] = [];
  const reported: Notice[] = [];
  /** What the person types where the tree asks for a name, then gives up. */
  const names: string[] = [];
  const asked: QuickPickRequestWire[] = [];
  const panes: (readonly string[])[] = [];
  const menus: ContextMenu[] = [];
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
    watch: (directories) => {
      followed.push(directories);
    },
    ask: (request) => {
      asked.push(request);
      return Promise.resolve(names.shift() ?? 0);
    },
    remote: undefined,
  };
  const did = (step: {
    readonly session: Session;
    readonly effects?: unknown;
  }) => {
    effects.push(step.effects);
    set(step.session);
  };
  const editor = fakeOf<TreeEditor>("TreeEditor", {
    get session() {
      return session;
    },
    apply: did,
    runStep: did,
    moved: (from: string, to: string) => {
      did(movedBuffers(session, from, to));
    },
    unsavedAt: (path: string) => unsavedAt(session, path),
    focus: () => undefined,
    hasKeys: () => true,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    report: (notice: Notice) => {
      reported.push(notice);
    },
    waitsForKey: () => false,
    textWindow: (): WindowId => editorWindow.window,
    markJump: () => undefined,
  });
  const tree = new FileTree("/w", ports, editor, restored);
  let treeWindow: WindowId | undefined;
  return {
    tree,
    listed,
    followed,
    ops,
    clipboard,
    reported,
    names,
    asked,
    /** A buffer of `path`, which is not on the disk, with unsaved text. */
    unsaved(path: string) {
      const added = addBuffer(session, machineFile(path));
      set(
        withBuffer(added.session, {
          ...bufferOf(added.session, added.buffer),
          loaded: true,
          text: { empty: false, modified: true } as BufferEntry["text"],
        }),
      );
    },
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
      const files = withOwnBuffer(session, "files");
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
const paths = (tree: FileTree) => tree.view().rows.map((row) => row.path);

describe("the tree of a page discarded and made again", () => {
  it("is as the page that went left it: its folders, listed again, its cursor and its scroll", async () => {
    const first = page(undefined);
    first.show();
    await nextMoment();
    first.tree.clickRow("/w/f");
    await nextMoment();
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
    await nextMoment();
    expect(paths(again.tree)).toEqual(before);
    expect(again.listed).toContain("/w/f");
    expect(again.tree.scrollTop).toBe(48);
    const view = again.tree.view();
    expect(view.rows[view.cursor]?.path).toBe("/w/f");
    // The cursor given back did not move: the kept scroll stays.
    expect(view.sight).toBe(false);
  });
});

describe("the folders main follows", () => {
  it("are those whose listing has come, never one still waited for", async () => {
    const p = page(undefined);
    p.show();
    expect(p.followed.flat()).toEqual([]);
    await nextMoment();
    expect(p.followed.at(-1)).toEqual(["/w"]);
    p.tree.clickRow("/w/f");
    expect(p.followed.at(-1)).toEqual(["/w"]);
    await nextMoment();
    expect(p.followed.at(-1)).toEqual(["/w", "/w/f"]);
  });

  it("are asked again when they are opened again, their last listing staying, and followed once that has answered", async () => {
    const p = page(undefined);
    p.show();
    await nextMoment();
    p.tree.clickRow("/w/f");
    await nextMoment();
    p.tree.clickRow("/w/f");
    expect(p.followed.at(-1)).toEqual(["/w"]);
    p.listed.length = 0;
    p.tree.clickRow("/w/f");
    expect(p.listed).toEqual(["/w/f"]);
    expect(paths(p.tree)).toContain("/w/f/g.ts");
    expect(p.followed.at(-1)).toEqual(["/w"]);
    await nextMoment();
    expect(p.followed.at(-1)).toEqual(["/w", "/w/f"]);
  });
});

describe("the tree shown", () => {
  it("opens the folders down to the open file, its row the cursor's, brought into sight", async () => {
    const p = page("/w/a/b/c.ts");
    p.show();
    await nextMoment();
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
    await nextMoment();
    p.tree.clickRow("/w/f");
    await nextMoment();
    p.tree.sighted(0);
    p.tree.scrolled(48);
    const before = paths(p.tree);
    expect(before).toContain("/w/f/g.ts");
    p.hide();
    p.show();
    await nextMoment();
    expect(paths(p.tree)).toEqual(before);
    expect(p.tree.scrollTop).toBe(48);
    expect(p.tree.view().sight).toBe(false);
  });

  it("lists its shown folders again each time it is shown, keeping their rows meanwhile", async () => {
    const p = page(undefined);
    p.show();
    await nextMoment();
    p.tree.clickRow("/w/f");
    await nextMoment();
    p.hide();
    p.listed.length = 0;
    p.show();
    expect(paths(p.tree)).toContain("/w/f/g.ts");
    expect([...p.listed].sort()).toEqual(["/w", "/w/f"]);
  });

  it("keeps its rows while the machine does not answer, not when the folder is gone", async () => {
    const p = page(undefined);
    p.show();
    await nextMoment();
    const before = paths(p.tree);
    p.tree.listingChanged({
      directory: "/w",
      listing: { kind: "failed", reason: "接続が切れました", unanswered: true },
    });
    expect(paths(p.tree)).toEqual(before);
    expect(p.tree.view().failed).toBeUndefined();
    p.tree.listingChanged({
      directory: "/w",
      listing: { kind: "failed", reason: "ありません" },
    });
    expect(p.tree.view().failed).toBe("ありません");
  });

  it("a listing that comes does not ask for sight; a cursor move does", async () => {
    const p = page(undefined);
    p.show();
    await nextMoment();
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
    await nextMoment();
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

const UNSAVED = (name: string) =>
  `${name} には、保存していない変更を持つバッファがあります。先にそのバッファを保存するか閉じてください`;

describe("the file operations", () => {
  const keys = (p: ReturnType<typeof page>, ...typed: string[]) => {
    for (const key of typed) p.tree.handleKey(key);
  };
  // DevHub's defaults for `files`, as main sends them.
  const row = (keys: string, command: string) => ({
    keys: parseKeys(keys),
    place: "files" as const,
    command,
    args: [],
    source: "default" as const,
  });
  setPersonBindings({
    bindings: [],
    taken: [],
    places: placeTables({
      files: [
        row("<D-c>", "files:copy"),
        row("<D-x>", "files:cut"),
        row("<D-v>", "files:paste"),
        row("<D-d>", "files:duplicate"),
        row("gy", "files:copyPath"),
        row("Y", "files:copyRelativePath"),
        row("<CR>", "files:cut"),
      ],
    }),
  });

  it("a press on a folder opens it, whatever the person has `<CR>` for", async () => {
    const p = page(undefined);
    p.show();
    await nextMoment();
    p.tree.clickRow("/w/f");
    await nextMoment();
    expect(p.listed).toContain("/w/f");
  });

  it("copy and paste: one copy into the folder of the row, main naming it", async () => {
    const p = page(undefined);
    p.show();
    await nextMoment();
    p.tree.clickRow("/w/e.ts");
    keys(p, "<D-c>");
    p.tree.clickRow("/w/f");
    await nextMoment();
    keys(p, "<D-v>");
    await nextMoment();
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
    await nextMoment();
    p.tree.clickRow("/w/e.ts");
    keys(p, "<D-x>");
    expect(p.tree.view().cut).toBe("/w/e.ts");
    p.tree.clickRow("/w/a");
    await nextMoment();
    // Pressed again before it was moved: once.
    keys(p, "<D-v>", "<D-v>");
    await nextMoment();
    expect(p.ops.map((op) => op.kind === "transfer" && op.way)).toEqual([
      "move",
    ]);
    expect(p.tree.view().cut).toBeUndefined();
    keys(p, "<D-v>");
    await nextMoment();
    expect(p.ops).toHaveLength(1);
  });

  it("a sequence of the table waits, and one that goes nowhere is the list's (gg)", async () => {
    const p = page(undefined);
    p.show();
    await nextMoment();
    p.tree.clickRow("/w/e.ts");
    keys(p, "g", "y");
    await nextMoment();
    expect(p.clipboard).toEqual(["/w/e.ts"]);
    keys(p, "Y");
    await nextMoment();
    expect(p.clipboard).toEqual(["/w/e.ts", "e.ts"]);
    keys(p, "g", "g");
    expect(p.tree.view().cursor).toBe(0);
  });

  it("the right-click menu: the row's commands with their keys, the extensions' entries that hold", async () => {
    const p = page(undefined);
    p.show();
    await nextMoment();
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
    await nextMoment();
    await p.tree.openMenu(undefined, { x: 0, y: 0 });
    const items = p.menus[0]!.items;
    expect(items.find((item) => item.id === "cut")?.enabled).toBe(false);
    expect(
      items.find((item) => item.id === "newFile")?.enabled,
    ).toBeUndefined();
    expect(items.map((item) => item.label)).toContain("Open folder");
  });

  it("a file is not renamed onto the path of an unsaved buffer: the name is asked again, saying why", async () => {
    const p = page("/w/e.ts");
    p.show();
    await nextMoment();
    p.unsaved("/w/new.ts");
    p.names.push("new.ts");
    await p.tree.command("rename", "/w/e.ts");
    expect(p.ops).toEqual([]);
    expect(p.asked.map((one) => one.input?.problem)).toEqual([
      undefined,
      UNSAVED("new.ts"),
    ]);
  });

  it("nor is a file moved there, alone or under a folder: the others go", async () => {
    const p = page("/w/e.ts");
    p.show();
    await nextMoment();
    p.unsaved("/w/f/e.ts");
    p.unsaved("/w/f/a/b/new.ts");
    await p.tree.dropped("/w/f", "tree", false, [
      "/w/e.ts",
      "/w/a",
      "/w/a/d.ts",
    ]);
    expect(p.ops).toMatchObject([{ kind: "transfer", paths: ["/w/a/d.ts"] }]);
    expect(p.reported.map((one) => one.detail)).toEqual([
      `e.ts: ${UNSAVED("e.ts")}\na: ${UNSAVED("new.ts")}`,
    ]);
  });

  it("a row is not marked to land in itself or under itself", async () => {
    const p = page(undefined);
    p.show();
    await nextMoment();
    p.tree.clickRow("/w/a");
    await nextMoment();
    expect(p.tree.dropFolder("/w/a/b", "/w/a")).toBeUndefined();
    expect(p.tree.dropFolder("/w/f", "/w/a")).toBe("/w/f");
    expect(p.tree.dropFolder(undefined, "/w/a")).toBe("/w");
  });
});
