// @vitest-environment jsdom

/**
 * Drops (`registry.ts`, `router.ts`, `agentDrop.ts`): the router hands a
 * drag of paths to the page under the pointer, a page that declares nothing
 * types the paths into its input, what could not be done is the page's
 * notice, and an Agent's page asks how files from the OS go in.
 */

import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DropPlacementWire } from "../../ipc/contract";
import {
  connectPageNotices,
  pageNotices,
  resetPageNotices,
} from "../pageNotices/registry";
import { agentDrop } from "./agentDrop";
import {
  declarePageDrop,
  DropRefusal,
  registerDropInput,
  resetPageDrops,
  TREE_ROW_TYPE,
  type DropInput,
  type PageDropped,
} from "./registry";
import { listenPageDrops } from "./router";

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

const settled = () => new Promise((settle) => setTimeout(settle, 0));

describe("the router", () => {
  it("types a tree row's path into the page's input, shell-quoted for a terminal", async () => {
    const { field, typed } = page("page:w1:terminal:t1");
    const dataTransfer = rowDrag("/w/a b.txt");
    fireEvent.dragOver(field, { dataTransfer });
    expect(dataTransfer.dropEffect).toBe("copy");
    fireEvent.drop(field, { dataTransfer: rowDrag("/w/a b.txt") });
    await settled();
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
    await settled();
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
    const take = vi.fn((_drop: PageDropped) =>
      Promise.reject(new DropRefusal("開けません", "/w/a.txt")),
    );
    declarePageDrop("page:w1:editor:3", {
      over: () => ({ effect: "copy" }),
      take,
    });
    fireEvent.drop(field, { dataTransfer: rowDrag("/w/a.txt") });
    await settled();
    expect(take).toHaveBeenCalledOnce();
    expect(take.mock.calls[0]?.[0].entries).toEqual([
      { path: "/w/a.txt", folder: false },
    ]);
    expect(typed).toEqual([]);
    expect(pageNotices("page:w1:editor:3")).toEqual([
      expect.objectContaining({
        key: "page-drop",
        level: "error",
        summary: "開けません",
        detail: "/w/a.txt",
      }),
    ]);
  });

  it("says a bug plainly, never its own words", async () => {
    const { field } = page("page:w1:group:g");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    declarePageDrop("page:w1:group:g", {
      over: () => ({ effect: "copy" }),
      take: () => Promise.reject(new TypeError("x is undefined")),
    });
    fireEvent.drop(field, { dataTransfer: rowDrag("/w/a.txt") });
    await settled();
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

describe("an Agent's page", () => {
  const png = new File(["p"], "shot.png", { type: "image/png" });

  function agentPage(placed: DropPlacementWire) {
    const attached: (readonly File[])[] = [];
    const made = page("page:w1:agent:a1", "plain", (files) =>
      attached.push(files),
    );
    const place = vi.fn(() => Promise.resolve(placed));
    declarePageDrop(
      "page:w1:agent:a1",
      agentDrop({ workspaceId: "w1", place }),
    );
    return { ...made, attached, place };
  }

  it("asks about the OS's files, and types them as they are", async () => {
    const { field, typed, place } = agentPage({ kind: "as-is" });
    fireEvent.drop(field, { dataTransfer: filesDrag([png]) });
    await settled();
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
    await settled();
    expect(typed).toEqual(["/w/.devhub/dropped/shot copy.png"]);
    expect(pageNotices("page:w1:agent:a1")[0]).toEqual(
      expect.objectContaining({
        level: "info",
        detail: "shot.png → shot copy.png (同じ名前がありました)",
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
    await settled();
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
    await settled();
    expect(attaching.attached).toEqual([[png]]);
    expect(attaching.typed).toEqual([]);
  });

  it("types a tree row's path unasked: it is the Workspace's already", async () => {
    const { field, typed, place } = agentPage({ kind: "cancelled" });
    fireEvent.drop(field, { dataTransfer: rowDrag("/w/src/a.ts") });
    await settled();
    expect(place).not.toHaveBeenCalled();
    expect(typed).toEqual(["/w/src/a.ts"]);
  });
});
