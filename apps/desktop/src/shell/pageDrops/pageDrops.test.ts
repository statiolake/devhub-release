// @vitest-environment jsdom

/**
 * Drops (`registry.ts`, `router.ts`, `agentDrop.ts`): the router hands a
 * drag to the page under the pointer, a page that declares nothing types
 * files' paths into its input and takes no page, what could not be done is
 * the page's notice, and an Agent's page asks how files from the OS go in.
 */

import { nextMoment } from "../../model/waiting.testKit";
import { aWorkspaceId } from "../../model/ids.testKit";
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DropPlacementWire } from "../../ipc/pageDrops";
import {
  connectPageNotices,
  pageNotices,
  resetPageNotices,
} from "../pageNotices/registry";
import { agentFiles } from "./agentDrop";
import {
  carryPage,
  declarePageDrop,
  DRAGGED_PAGE_TYPE,
  registerDropInput,
  resetPageDrops,
  TREE_ROW_TYPE,
  type DraggedPage,
  type DropInput,
  type FilesDropped,
  type PageDrop,
  type PageOver,
} from "./registry";
import { letGoOnPage, listenPageDrops, pageOver } from "./router";
import { NamedFailure } from "../../model/failure";
import { operationFailed } from "../failure";

let stop: () => void = () => undefined;
/** The document's bridge for its page notices: said nowhere here. */
let unhost: () => void = () => undefined;

beforeEach(() => {
  stop = listenPageDrops({ pathForFile: (file) => `/Users/me/${file.name}` });
});

afterEach(() => {
  stop();
  unhost();
  resetPageDrops();
  resetPageNotices();
  document.body.innerHTML = "";
});

/** A page `key` with an input of `quoting` in it, and what it was given. */
function page(
  key: string,
  quoting: DropInput["quoting"] = "shell",
  attach?: (files: readonly File[]) => void,
) {
  const element = document.createElement("div");
  element.setAttribute("data-drop-page", key);
  const field = document.createElement("div");
  element.append(field);
  document.body.append(element);
  const typed: string[] = [];
  registerDropInput(field, {
    quoting,
    insert: (text) => typed.push(text),
    ...(attach === undefined ? {} : { attach }),
  });
  unhost = connectPageNotices({
    tellPageNotices: () => undefined,
    onPageNoticePress: () => () => undefined,
  });
  return { element, field, typed };
}

/** What a tree row's drag carries. */
function rowDrag(path: string) {
  return {
    types: [TREE_ROW_TYPE],
    getData: (type: string) =>
      type === TREE_ROW_TYPE ? JSON.stringify({ path, folder: false }) : "",
    dropEffect: "none",
  };
}

/** What a drag of files from the OS carries. */
function filesDrag(files: readonly File[]) {
  return {
    types: ["Files"],
    items: files.map((file) => ({
      kind: "file",
      getAsFile: () => file,
      webkitGetAsEntry: () => ({ isDirectory: false }),
    })),
    dropEffect: "none",
  };
}

describe("the router", () => {
  it("types a tree row's path into the page's input, shell-quoted for a terminal", async () => {
    const { field, typed } = page("page:w1:terminal:t1");
    const dataTransfer = rowDrag("/w/a b.txt");
    fireEvent.dragOver(field, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe("copy");
    fireEvent.drop(field, { dataTransfer: rowDrag("/w/a b.txt") });
    await nextMoment();
    expect(typed).toEqual(["'/w/a b.txt' "]);
  });

  it("reads the OS's files' paths, and a plain field takes them as they are", async () => {
    const { field, typed } = page("page:w1:browser:1", "plain");
    fireEvent.drop(field, {
      dataTransfer: filesDrag([
        new File(["x"], "a.png"),
        new File(["y"], "b.txt"),
      ]),
    });
    await nextMoment();
    expect(typed).toEqual(["/Users/me/a.png /Users/me/b.txt"]);
  });

  it("refuses a drag where there is no page", () => {
    const outside = document.createElement("div");
    document.body.append(outside);
    const dataTransfer = rowDrag("/w/a.txt");
    fireEvent.dragOver(outside, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe("none");
  });

  it("hands the drop to the page's own handling, and says its refusal as the page's notice", async () => {
    const { field, typed } = page("page:w1:editor:3");
    const take = vi.fn((_drop: FilesDropped) =>
      Promise.reject(
        new NamedFailure(operationFailed("開けません", "/w/a.txt")),
      ),
    );
    declarePageDrop("page:w1:editor:3", {
      files: { over: () => ({ effect: "copy" }), take },
    });
    fireEvent.drop(field, { dataTransfer: rowDrag("/w/a.txt") });
    await nextMoment();
    expect(take).toHaveBeenCalledOnce();
    expect(take.mock.calls[0]?.[0].entries).toEqual([
      { path: "/w/a.txt", folder: false },
    ]);
    expect(typed).toEqual([]);
    expect(pageNotices("page:w1:editor:3")).toEqual([
      expect.objectContaining({
        key: "page-drop",
        summary: "開けません",
        detail: "/w/a.txt",
      }),
    ]);
  });

  it("says a bug plainly, never its own words", async () => {
    const { field } = page("page:w1:group:g");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    declarePageDrop("page:w1:group:g", {
      files: {
        over: () => ({ effect: "copy" }),
        take: () => Promise.reject(new TypeError("x is undefined")),
      },
    });
    fireEvent.drop(field, { dataTransfer: rowDrag("/w/a.txt") });
    await nextMoment();
    expect(pageNotices("page:w1:group:g")[0]?.summary).toBe(
      "ドロップしたものを受け取れませんでした",
    );
    expect(JSON.stringify(pageNotices("page:w1:group:g"))).not.toContain(
      "x is undefined",
    );
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});

describe("a page over a page", () => {
  const dragged: DraggedPage = {
    by: "row",
    workspaceId: aWorkspaceId("w1"),
    of: "agent",
    page: "a1",
  };
  /** What a Sidebar row's drag carries: which page it is cannot be read. */
  const carried = () => ({ types: [DRAGGED_PAGE_TYPE], dropEffect: "none" });
  const words = () => document.querySelector(".drag-words")?.textContent;

  function taking(over: NonNullable<PageDrop["page"]>["over"]) {
    const { field } = page("page:w1:agent:a2");
    const take = vi.fn((_drop: PageOver) => Promise.resolve());
    const left = vi.fn();
    declarePageDrop("page:w1:agent:a2", { page: { over, left, take } });
    return { field, take, left };
  }

  it("says beside the pointer what letting go does, and does it", async () => {
    const { field, take } = taking(() => ({
      effect: "move",
      says: "グループにする",
      more: "Option を押すと入れ替え",
    }));
    carryPage(dragged);
    const dataTransfer = carried();
    fireEvent.dragOver(field, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe("move");
    expect(words()).toContain("グループにする");
    fireEvent.drop(field, { dataTransfer: carried() });
    await nextMoment();
    expect(words()).toBeUndefined();
    expect(take.mock.calls[0]?.[0].dragged).toBe(dragged);
  });

  it("says why not while it is dragged, and letting go does nothing", async () => {
    const { field, take } = taking(() => ({
      refused: "グループにできません",
      reason: "すでに入っています",
    }));
    carryPage(dragged);
    const dataTransfer = carried();
    fireEvent.dragOver(field, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe("none");
    expect(words()).toContain("すでに入っています");
    fireEvent.drop(field, { dataTransfer: carried() });
    await nextMoment();
    expect(take).not.toHaveBeenCalled();
  });

  it("is taken by no page that does not say so, nor with nothing in the air", () => {
    const { field } = page("page:w1:terminal:t1");
    carryPage(dragged);
    const over = { dataTransfer: carried() };
    fireEvent.dragOver(field, over);
    expect(over.dataTransfer.dropEffect).toBe("none");
    expect(words()).toBeUndefined();
    const asked = vi.fn(() => ({ effect: "move" }) as const);
    const other = taking(asked);
    carryPage(undefined);
    fireEvent.dragOver(other.field, { dataTransfer: carried() });
    expect(asked).not.toHaveBeenCalled();
  });

  it("is the same page's answer when the layout drags the pane", async () => {
    const { field, take, left } = taking(() => ({ effect: "move" }));
    const again = vi.fn();
    expect(pageOver(field, dragged, again)).toEqual({ effect: "move" });
    expect(pageOver(document.body, dragged, again)).toBeUndefined();
    expect(left).toHaveBeenCalledOnce();
    letGoOnPage(field, dragged);
    await nextMoment();
    expect(take).toHaveBeenCalledOnce();
  });
});

describe("an Agent's page", () => {
  const png = new File(["p"], "shot.png", { type: "image/png" });

  function agentPage(placed: DropPlacementWire) {
    const attached: (readonly File[])[] = [];
    const made = page("page:w1:agent:a1", "plain", (files) =>
      attached.push(files),
    );
    const place = vi.fn(() => Promise.resolve(placed));
    declarePageDrop("page:w1:agent:a1", {
      files: agentFiles({ workspaceId: aWorkspaceId("w1"), place }),
    });
    return { ...made, attached, place };
  }

  it("asks about the OS's files, and types them as they are", async () => {
    const { field, typed, place } = agentPage({ kind: "as-is" });
    fireEvent.drop(field, { dataTransfer: filesDrag([png]) });
    await nextMoment();
    // Every file a picture and the input attaches: attaching is offered.
    expect(place).toHaveBeenCalledWith("w1", ["/Users/me/shot.png"], true);
    expect(typed).toEqual(["/Users/me/shot.png"]);
  });

  it("types the copies' paths, and says which got another name", async () => {
    const { field, typed } = agentPage({
      kind: "copied",
      done: [
        {
          from: "/Users/me/shot.png",
          path: "/w/.devhub/dropped/shot copy.png",
        },
      ],
      failed: [],
    });
    fireEvent.drop(field, { dataTransfer: filesDrag([png]) });
    await nextMoment();
    expect(typed).toEqual(["/w/.devhub/dropped/shot copy.png"]);
    expect(pageNotices("page:w1:agent:a1")[0]).toEqual(
      expect.objectContaining({
        level: "info",
        detail: "shot.png → shot copy.png（同じ名前がありました）",
      }),
    );
  });

  it("says what could not be copied, with why", async () => {
    const { field, typed } = agentPage({
      kind: "copied",
      done: [],
      failed: [{ path: "/Users/me/shot.png", reason: "権限がありません" }],
    });
    fireEvent.drop(field, { dataTransfer: filesDrag([png]) });
    await nextMoment();
    expect(typed).toEqual([]);
    expect(pageNotices("page:w1:agent:a1")[0]).toEqual(
      expect.objectContaining({
        level: "error",
        summary: "ワークツリーにコピーできませんでした",
        detail: "shot.png: 権限がありません",
      }),
    );
  });

  it("attaches the pictures when that is chosen", async () => {
    const attaching = agentPage({ kind: "attach" });
    fireEvent.drop(attaching.field, { dataTransfer: filesDrag([png]) });
    await nextMoment();
    expect(attaching.attached).toEqual([[png]]);
    expect(attaching.typed).toEqual([]);
  });

  it("types a tree row's path unasked: it is the Workspace's already", async () => {
    const { field, typed, place } = agentPage({ kind: "cancelled" });
    fireEvent.drop(field, { dataTransfer: rowDrag("/w/src/a.ts") });
    await nextMoment();
    expect(place).not.toHaveBeenCalled();
    expect(typed).toEqual(["/w/src/a.ts"]);
  });
});
