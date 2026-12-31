import { describe, expect, it } from "vitest";
import {
  mintId,
  type PageId,
  type PaneId,
  type SplitId,
  type TabId,
} from "./ids.js";
import { anExtension } from "./ids.testKit.js";
import { splitIn, tabIn } from "./layout.testKit.js";
import { layOut } from "./layoutPlaces.js";
import { takeRendering } from "./layoutRenderings.js";
import { paneShown, type NewPane, type PaneNode } from "./layoutShape.js";
import {
  divide,
  newTab,
  remove,
  renameTab,
  setBroadcast,
  single,
  split,
  withLockedTab,
  zoom,
} from "./layoutTree.js";
import { PAGE_KINDS, type PageContent } from "./page.js";
import {
  laidOut,
  newPage,
  NO_PAGES,
  openPage,
  pagesById,
  pagesOf,
  type WorkspacePages,
} from "./workspacePages.js";
import {
  pagesFromRecord,
  pagesToRecord,
  workspacePagesRecord,
} from "./workspacePagesRecord.js";

const quiet = { focus: false };
const aPane = (content: PageContent = terminal()) => {
  const page = newPage(content);
  return { page, pane: { id: mintId<PaneId>(), pageId: page.id } };
};
function terminal(): PageContent {
  return { kind: "terminal", ptyId: mintId() };
}

const read = (value: unknown): WorkspacePages =>
  pagesFromRecord(
    workspacePagesRecord("pages", JSON.parse(JSON.stringify(value))),
  );
const throughTheFile = (of: WorkspacePages) => read(pagesToRecord(of));

describe("a Workspace's pages through the state file", () => {
  const a = aPane();
  const b = aPane({ kind: "editor" });
  const c = aPane({ kind: "browser" });
  const pages = pagesById([a.page, b.page, c.page]);
  const row = () =>
    split(single(a.pane), a.pane.id, "right", b.pane, { focus: true });

  it("come back as they were: the tabs, their names, the pane before, the zoom", () => {
    const layout = renameTab(
      zoom(newTab(row(), c.pane, false), a.pane.id),
      "named",
    );
    const of = { pages, layout };
    expect(throughTheFile(of)).toEqual(of);
    expect(throughTheFile(NO_PAGES)).toEqual(NO_PAGES);
  });

  it("come back in every pane that shows them, and in none", () => {
    const again: NewPane = { id: mintId(), pageId: c.page.id };
    const twice = takeRendering(
      newTab(newTab(row(), c.pane, false), again, false),
      c.pane.id,
    );
    expect(throughTheFile({ pages, layout: twice })).toEqual({
      pages,
      layout: twice,
    });
    const hidden = laidOut({ pages, layout: twice }, row());
    expect(hidden.pages[c.page.id]).toBeDefined();
    expect(throughTheFile(hidden)).toEqual(hidden);
  });

  it("come back whatever their kind", () => {
    const contents = {
      terminal: { kind: "terminal", ptyId: mintId() },
      agent: { kind: "agent", agentId: mintId() },
      leader: { kind: "leader" },
      editor: { kind: "editor" },
      browser: { kind: "browser" },
      extension: {
        kind: "extension",
        extension: anExtension("owner/repo:side"),
      },
      group: { kind: "group" },
      board: { kind: "board" },
    } satisfies Record<PageContent["kind"], PageContent>;
    let of = NO_PAGES;
    for (const kind of PAGE_KINDS)
      of = openPage(of, newPage(contents[kind]), {
        kind: "tab",
        focus: false,
      }).now;
    expect(throughTheFile(of)).toEqual(of);
    expect(pagesOf(of)).toHaveLength(PAGE_KINDS.length);
  });

  it("come back covered, under what was opened over them", () => {
    const { now } = openPage(
      { pages: pagesById([a.page]), layout: single(a.pane) },
      b.page,
      { kind: "over", paneId: a.pane.id },
    );
    expect(paneShown(throughTheFile(now).layout, a.pane.id)).toMatchObject({
      pageId: b.page.id,
      coveredIds: [a.page.id],
    });
    expect(throughTheFile(now)).toEqual(now);
  });

  it("come back in a locked tab and in a bound pair", () => {
    const board = aPane({ kind: "board" });
    const leader = aPane({ kind: "leader" });
    const bound = split(single(a.pane), a.pane.id, "right", b.pane, {
      focus: false,
      bound: true,
    });
    const of = {
      pages: pagesById([a.page, b.page, board.page, leader.page]),
      layout: withLockedTab(bound, [board.pane, leader.pane], "Orchestrator"),
    };
    expect(of.layout.tabs[0]!.locked).toBe(true);
    expect(throughTheFile(of)).toEqual(of);
  });

  it("have a fixed pane's size", () => {
    const node: PaneNode = {
      kind: "pane",
      ...a.pane,
      coveredIds: [],
      fixed: { width: 300 },
    };
    const tabId = mintId<TabId>();
    const back = throughTheFile({
      pages,
      layout: {
        activeId: tabId,
        tabs: [
          {
            id: tabId,
            focusedId: a.pane.id,
            root: {
              kind: "split",
              id: mintId<SplitId>(),
              axis: "row",
              children: [
                { node, weight: 1 },
                {
                  node: { kind: "pane", ...b.pane, coveredIds: [] },
                  weight: 2,
                },
              ],
            },
          },
        ],
      },
    });
    expect(paneShown(back.layout, a.pane.id)?.fixed).toEqual({ width: 300 });
  });

  it("have the sizes the person dragged to give back once what came is gone", () => {
    const dragged = (() => {
      const three = split(row(), b.pane.id, "right", c.pane, quiet);
      return divide(three, splitIn(three, 0), [60, 36, 24]);
    })();
    const came = aPane();
    const one = split(dragged, a.pane.id, "right", came.pane, quiet);
    const back = throughTheFile({
      pages: { ...pages, [came.page.id]: came.page },
      layout: one,
    });
    const widths = layOut(remove(back.layout!, came.pane.id)!, {
      cols: 120,
      rows: 60,
    }).map((place) => place.width);
    expect(widths).toEqual([60, 36, 24]);
  });

  it("have no broadcast: it is of this run only", () => {
    const layout = row();
    const on = setBroadcast(layout, tabIn(layout, 0), "on");
    const back = throughTheFile({ pages, layout: on });
    expect(back.layout!.tabs.map((tab) => tab.broadcast)).toEqual([undefined]);
  });
});

describe("what are no Workspace's pages", () => {
  const { page, pane } = aPane({ kind: "editor" });
  const web = newPage({ kind: "browser" });
  const node = (id: PaneId, pageId: PageId, coveredIds: PageId[] = []) => ({
    kind: "pane",
    id,
    pageId,
    coveredIds,
  });
  const alone = (root: ReturnType<typeof node>, focusedId = root.id) => ({
    id: mintId<TabId>(),
    root,
    focusedId,
  });
  const laid = (...tabs: ReturnType<typeof alone>[]) => ({
    pages: [page, web],
    layout: { tabs, activeId: tabs[0]?.id ?? mintId<TabId>() },
  });

  it("is read where it is one", () => {
    expect(read(laid(alone(node(pane.id, page.id)))).layout).toBeDefined();
  });

  it.each([
    ["no tab", laid()],
    [
      "a pane twice",
      laid(alone(node(pane.id, web.id)), alone(node(pane.id, web.id))),
    ],
    [
      "a page that lives in its pane in two",
      laid(alone(node(mintId(), page.id)), alone(node(mintId(), page.id))),
    ],
    ["such a page over itself", laid(alone(node(pane.id, page.id, [page.id])))],
    ["a page there is not", laid(alone(node(pane.id, mintId())))],
    [
      "the keyboard in a pane that is not there",
      laid(alone(node(pane.id, page.id), mintId())),
    ],
  ])("%s is refused", (_what, value) => {
    expect(() => read(value)).toThrow();
  });
});
