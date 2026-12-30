import { describe, expect, it } from "vitest";
import type { AgentId } from "./ids.js";
import {
  anAgentId,
  anExtension,
  aPaneId,
  aPtyId,
  aTabId,
} from "./ids.testKit.js";
import {
  aNewPane as t,
  laidWith,
  pageOfPane,
  tabIn,
} from "./layout.testKit.js";
import { allPanes, paneShown, type WorkspaceLayout } from "./layoutShape.js";
import {
  move,
  newTab,
  remove,
  setBroadcast,
  single,
  split,
  uncover,
  zoom,
} from "./layoutTree.js";
import { PAGE_KIND, PAGE_KINDS, type PageContent } from "./page.js";
import {
  type AgentSeat,
  agentIn,
  broadcastIn,
  broadcastReceivers,
  laidOut,
  type LockedTab,
  newPage,
  NO_PAGES,
  openPage,
  pageIn,
  pageOf,
  receivesBroadcast,
  seated,
  turnTo,
  type WorkspacePages,
} from "./workspacePages.js";
import { Refusal } from "./refusal.js";

const quiet = { focus: false };
const EDITOR: PageContent = { kind: "editor" };

describe("broadcast: a tab's terminals take what is typed in any one of them", () => {
  /** Tab 1: terminals a and b; tab 2: terminal c beside an Editor e. */
  const two = (): WorkspacePages => {
    let layout = split(single(t("a")), aPaneId("a"), "right", t("b"), quiet);
    layout = newTab(layout, t("c"), false);
    layout = split(layout, aPaneId("c"), "right", t("e"), quiet);
    return laidWith(layout, { [pageOfPane("e")]: EDITOR });
  };
  const receivers = (of: WorkspacePages) =>
    broadcastReceivers(of).map((set) => set.map((one) => one.id));
  const switched = (
    of: WorkspacePages,
    place: number,
    to: "on" | "off" | "toggle",
  ) => broadcastIn(of, of.layout!.tabs[place]!, to);
  /** `of` arranged otherwise, a pane it did not have showing a terminal. */
  const arranged = (
    { pages }: WorkspacePages,
    layout: WorkspaceLayout,
  ): WorkspacePages =>
    laidWith(
      layout,
      Object.fromEntries(
        Object.values(pages).map(({ id, content }) => [id, content]),
      ),
    );

  it("is off until turned on, per tab, and toggles", () => {
    const off = two();
    expect(receivers(off)).toEqual([]);
    const on = switched(off, 0, "toggle");
    expect(on.layout!.tabs.map((tab) => tab.broadcast)).toEqual([
      true,
      undefined,
    ]);
    expect(receivers(on)).toEqual([["a", "b"]]);
    expect(switched(on, 0, "on").layout).toBe(on.layout);
    expect(receivers(switched(on, 0, "toggle"))).toEqual([]);
    expect(receivers(switched(on, 0, "off"))).toEqual([]);
  });

  it("only terminals receive: an Editor beside them does not", () => {
    const on = switched(two(), 1, "on");
    expect(receivers(on)).toEqual([["c"]]);
    expect(receivesBroadcast(on, aPaneId("c"))).toBe(true);
    expect(receivesBroadcast(on, aPaneId("e"))).toBe(false);
    expect(receivesBroadcast(on, aPaneId("a"))).toBe(false);
  });

  it("a terminal under another page does not receive, and does again when it is on top", () => {
    const on = switched(two(), 0, "on");
    const file = newPage(EDITOR);
    const { now } = openPage(on, file, { kind: "over", paneId: aPaneId("b") });
    expect(receivers(now)).toEqual([["a"]]);
    expect(receivers(laidOut(now, uncover(now.layout!, aPaneId("b"))))).toEqual(
      [["a", "b"]],
    );
  });

  it("a zoomed pane changes nothing: every terminal of the tab still receives", () => {
    const on = switched(two(), 0, "on");
    expect(receivers(laidOut(on, zoom(on.layout!, aPaneId("a"))))).toEqual([
      ["a", "b"],
    ]);
  });

  it("a pane that comes or goes joins or leaves; one terminal left, it stays on", () => {
    let on = switched(two(), 0, "on");
    on = arranged(on, split(on.layout!, aPaneId("a"), "down", t("d"), quiet));
    expect(receivers(on)).toEqual([["a", "d", "b"]]);
    on = arranged(on, remove(remove(on.layout!, aPaneId("d"))!, aPaneId("b"))!);
    expect(on.layout!.tabs[0]!.broadcast).toBe(true);
    expect(receivers(on)).toEqual([["a"]]);
    // Moved into the tab, then out of it.
    on = arranged(
      on,
      move(on.layout!, aPaneId("c"), {
        kind: "tab",
        tabId: tabIn(on.layout!, 0),
      }),
    );
    expect(receivers(on)).toEqual([["a", "c"]]);
    on = arranged(on, move(on.layout!, aPaneId("c"), { kind: "new-tab" }));
    expect(receivers(on)).toEqual([["a"]]);
  });

  it("is refused in a tab with no terminal, and for a tab that is not there", () => {
    const editors = laidWith(single(t("e")), { [pageOfPane("e")]: EDITOR });
    expect(() => switched(editors, 0, "on")).toThrow(Refusal);
    expect(() => switched(editors, 0, "toggle")).toThrow(
      /ターミナルがありません/u,
    );
    expect(() => setBroadcast(editors.layout!, aTabId("gone"), "on")).toThrow(
      Refusal,
    );
    expect(switched(editors, 0, "off").layout).toBe(editors.layout);
  });
});

describe("a page in a pane", () => {
  const TAB = { kind: "tab", focus: true } as const;
  const EXTENSION: PageContent = {
    kind: "extension",
    extension: anExtension("owner/repo"),
  };

  it("lives in its pane and ends with it, or in its Workspace", () => {
    expect(
      PAGE_KINDS.filter((kind) => PAGE_KIND[kind].livesIn === "pane").sort(),
    ).toEqual(["agent", "editor", "leader", "terminal"]);
    const file = newPage(EDITOR);
    const web = newPage({ kind: "browser" });
    const one = openPage(NO_PAGES, file, TAB);
    const both = openPage(one.now, web, TAB);
    const left = laidOut(
      both.now,
      remove(remove(both.now.layout!, one.paneId)!, both.paneId),
    );
    expect(Object.keys(left.pages)).toEqual([web.id]);
  });

  it("that lives in it is shown in one, shown or covered there; any other in as many as it is opened in", () => {
    const file = newPage(EDITOR);
    const shown = openPage(NO_PAGES, file, TAB);
    expect(() => openPage(shown.now, file, TAB)).toThrow(
      /2 か所には表示しません/u,
    );
    const covered = openPage(shown.now, newPage(EDITOR), {
      kind: "over",
      paneId: shown.paneId,
    });
    expect(() => openPage(covered.now, file, TAB)).toThrow(
      /2 か所には表示しません/u,
    );
    const web = newPage({ kind: "browser" });
    const twice = openPage(openPage(NO_PAGES, web, TAB).now, web, TAB).now;
    expect(allPanes(twice.layout).map((one) => one.pageId)).toEqual([
      web.id,
      web.id,
    ]);
  });

  it("is turned to another of its strip; with no strip, a pane keeps the page it was made for", () => {
    const first = newPage({ kind: "browser" });
    const second = newPage({ kind: "browser" });
    const one = openPage(NO_PAGES, first, TAB);
    const both = openPage(one.now, second, TAB).now;
    expect(pageIn(turnTo(both, one.paneId, second.id), one.paneId)).toBe(
      second,
    );
    for (const content of [
      { kind: "terminal", ptyId: aPtyId("p1") },
      EXTENSION,
      { kind: "group" },
      { kind: "board" },
    ] satisfies PageContent[]) {
      const { now, paneId } = openPage(NO_PAGES, newPage(content), TAB);
      const other = newPage(content);
      const with_ = openPage(now, other, TAB).now;
      expect(() => turnTo(with_, paneId, other.id)).toThrow(/替えられません/u);
    }
  });
});

describe("where a Workspace's Agents are", () => {
  const LEADER = anAgentId("leader");
  const HELPER = anAgentId("helper");
  const OWN: LockedTab = { kind: "own", name: "Orchestrator" };
  const seats = (...all: (readonly [AgentId, AgentSeat])[]) => new Map(all);
  const shown = (of: WorkspacePages) =>
    allPanes(of.layout).map((pane) => pageOf(of, pane.pageId).content.kind);

  it("the Orchestrator row's has a locked tab first, the board and whoever leads, and the very same when read again", () => {
    const was = laidWith(single(t("a")));
    const now = seated(was, seats([LEADER, "elsewhere"]), OWN);
    expect(now.layout!.tabs.map((tab) => [tab.locked, tab.name])).toEqual([
      [true, "Orchestrator"],
      [undefined, undefined],
    ]);
    expect(shown(now)).toEqual(["board", "leader", "terminal"]);
    // What was on screen stays there.
    expect(now.layout!.activeId).toBe(was.layout!.activeId);
    expect(seated(now, seats([LEADER, "elsewhere"]), OWN)).toBe(now);
    // Not said whose it is, it stands; another Workspace's, it goes.
    expect(seated(now, seats(), { kind: "unsaid" })).toBe(now);
    expect(shown(seated(now, seats(), { kind: "none" }))).toEqual(["terminal"]);
  });

  it("the leader's pane is of whoever leads now", () => {
    const now = seated(NO_PAGES, seats([LEADER, "elsewhere"]), OWN);
    const [board, lead] = allPanes(now.layout);
    expect(agentIn(now, lead!.id, LEADER)).toBe(LEADER);
    expect(agentIn(now, lead!.id, undefined)).toBeUndefined();
    expect(agentIn(now, board!.id, LEADER)).toBeUndefined();
  });

  it("each has a pane, one is given none of its own accord, and one shown elsewhere loses its own", () => {
    const none = { kind: "none" } as const;
    const now = seated(
      NO_PAGES,
      seats([HELPER, "pane"], [LEADER, "may"]),
      none,
    );
    expect(
      allPanes(now.layout).map((p) => agentIn(now, p.id, undefined)),
    ).toEqual([HELPER]);
    expect(seated(now, seats([HELPER, "may"]), none)).toBe(now);
    expect(seated(now, seats([HELPER, "elsewhere"]), none).layout).toBe(
      undefined,
    );
  });

  it("an Agent gone from over a page uncovers it", () => {
    const helper = newPage({ kind: "agent", agentId: HELPER });
    const { now } = openPage(laidWith(single(t("a"))), helper, {
      kind: "over",
      paneId: aPaneId("a"),
    });
    const left = seated(now, seats(), { kind: "none" });
    expect(paneShown(left.layout, aPaneId("a"))?.pageId).toBe(pageOfPane("a"));
  });
});
