/**
 * A Workspace's pages, and where they are shown (`docs/domain.md`, "Pages and
 * panes"). The layout knows a page by its id; what follows from what a page is
 * (`PAGE_KIND`) is decided here, where both are known. Pure: every operation
 * answers new ones, or says why not.
 */

import {
  type AgentId,
  mintId,
  type PageId,
  type PaneId,
  type PtyId,
} from "./ids.js";
import {
  laidAt,
  lockedTab,
  type PanePlace,
  putInNewTab,
  setBroadcast,
  show,
  withLockedTab,
  withoutLocked,
  withoutPages,
} from "./layoutTree.js";
import {
  allPanes,
  held,
  type LayoutTab,
  type PaneNode,
  paneHolding,
  panesOfTab,
  paneShown,
  type SwitchWord,
  type WorkspaceLayout,
} from "./layoutShape.js";
import {
  isPageOf,
  type Page,
  PAGE_KIND,
  type PageContent,
  type PageKind,
  type PageOf,
} from "./page.js";
import { Refusal } from "./refusal.js";

export interface WorkspacePages {
  /** Every page a pane holds, and those that live without one. */
  readonly pages: Readonly<Record<PageId, Page>>;
  /** Undefined: nothing is laid out. */
  readonly layout: WorkspaceLayout | undefined;
}

export const NO_PAGES: WorkspacePages = { pages: {}, layout: undefined };

export function newPage<C extends PageContent>(content: C): PageOf<C["kind"]> {
  return { id: mintId(), content } as unknown as PageOf<C["kind"]>;
}

export function pageOf({ pages }: WorkspacePages, id: PageId): Page {
  const page: Page | undefined = pages[id];
  if (page === undefined)
    throw new Error(`DevHub bug: page ${id} is in no Workspace's pages`);
  return page;
}

export const pagesOf = ({
  pages,
}: Pick<WorkspacePages, "pages">): readonly Page[] => Object.values(pages);

export const pagesById = (pages: readonly Page[]): WorkspacePages["pages"] =>
  Object.fromEntries(pages.map((one) => [one.id, one]));

/** The page pane `id` shows; undefined: no pane has the id. */
export function pageIn(of: WorkspacePages, id: PaneId): Page | undefined {
  const pane = paneShown(of.layout, id);
  return pane === undefined ? undefined : pageOf(of, pane.pageId);
}

export function pagesOfKind<K extends PageKind>(
  { pages }: Pick<WorkspacePages, "pages">,
  kind: K,
): readonly PageOf<K>[] {
  return pagesOf({ pages }).filter((one) => isPageOf(one, kind));
}

/** For a kind a Workspace has one page of for what it shows: that one, or a new one. */
export const onePage = (
  of: Pick<WorkspacePages, "pages">,
  content: Extract<PageContent, { readonly kind: "extension" | "group" }>,
): Page =>
  pagesOf(of).find(({ content: one }) =>
    content.kind === "extension"
      ? one.kind === "extension" && one.extension === content.extension
      : one.kind === content.kind,
  ) ?? newPage(content);

export function pageOfAgent(
  of: WorkspacePages,
  agentId: AgentId,
): PageOf<"agent"> | undefined {
  return pagesOfKind(of, "agent").find(
    (one) => one.content.agentId === agentId,
  );
}

export function pageOfPty(
  of: Pick<WorkspacePages, "pages">,
  ptyId: PtyId,
): PageOf<"terminal"> | undefined {
  return pagesOfKind(of, "terminal").find((one) => one.content.ptyId === ptyId);
}

/** What the layout is now: a page that lives in its pane is gone with it. */
export function laidOut(
  { pages }: WorkspacePages,
  layout: WorkspaceLayout | undefined,
): WorkspacePages {
  const shown = new Set(held(layout));
  const all = pagesOf({ pages });
  const kept = all.filter(
    ({ id, content }) =>
      shown.has(id) || PAGE_KIND[content.kind].livesIn === "workspace",
  );
  return {
    pages: kept.length === all.length ? pages : pagesById(kept),
    layout,
  };
}

/** A page that is there, in a pane or in none. */
export const havingPage = (
  { pages, layout }: WorkspacePages,
  page: Page,
): WorkspacePages => ({
  pages: { ...pages, [page.id]: page },
  layout,
});

/** A page in a new pane, or over what a pane shows. */
export function openPage(
  of: WorkspacePages,
  page: Page,
  place: PanePlace,
): { readonly now: WorkspacePages; readonly paneId: PaneId } {
  const { livesIn, word } = PAGE_KIND[page.content.kind];
  if (livesIn === "pane" && paneHolding(of.layout, page.id) !== undefined)
    throw new Refusal(
      `${word}はすでに別のペーンに表示されていて、2 か所には表示しません。そのペーンを 'pane focus' か 'pane move' してください。`,
      `${word}はすでに別のペーンに表示されていて、2 か所には表示しません。そのペーンに移るか、そのペーンを動かしてください。`,
    );
  const paneId = place.kind === "over" ? place.paneId : mintId<PaneId>();
  const now = havingPage(of, page);
  return {
    now: laidOut(
      now,
      laidAt(of.layout, { id: paneId, pageId: page.id }, place),
    ),
    paneId,
  };
}

/** Pane `id` turned to another page of its strip. */
export function turnTo(
  of: WorkspacePages,
  id: PaneId,
  pageId: PageId,
): WorkspacePages {
  const from = pageIn(of, id);
  const { kind } = pageOf(of, pageId).content;
  if (from !== undefined && !PAGE_KIND[from.content.kind].inStrip) {
    const { word } = PAGE_KIND[from.content.kind];
    throw new Refusal(
      `${word}のペーンは自分のページだけを表示します。別のものには替えられません。`,
    );
  }
  if (from !== undefined && from.content.kind !== kind)
    throw new Error(
      `DevHub bug: a pane of ${from.content.kind} was given a page of ${kind}`,
    );
  return laidOut(of, show(of.layout ?? noLayout(), id, pageId));
}

function noLayout(): never {
  throw new Refusal(
    "このワークスペースのペーンは変わりました。もう一度操作してください。",
  );
}

/**
 * Of the panes with a strip in a tab, the one a page of `kind` is shown in: the
 * one with the keys, else the one shown a page last.
 */
export function stripIn(
  of: WorkspacePages,
  tab: LayoutTab,
  kind: PageKind,
): PaneNode | undefined {
  if (!PAGE_KIND[kind].inStrip) return undefined;
  const there = panesOfTab(tab).filter(
    (one) => pageOf(of, one.pageId).content.kind === kind,
  );
  return (
    there.find((one) => one.id === tab.focusedId) ??
    there.toSorted((a, b) => (b.given ?? 0) - (a.given ?? 0))[0]
  );
}

/**
 * Without the pages that ended. A pane with a strip turns to another page of
 * it: one no pane shows, else the last. Any other shows what it covered, or
 * goes.
 */
export function pagesEnded(
  of: WorkspacePages,
  ended: ReadonlySet<PageId>,
): WorkspacePages {
  let { layout } = of;
  const left = pagesOf(of).filter((one) => !ended.has(one.id));
  for (const pane of allPanes(layout)) {
    if (layout === undefined || !ended.has(pane.pageId)) continue;
    const { kind } = pageOf(of, pane.pageId).content;
    if (!PAGE_KIND[kind].inStrip) continue;
    const others = left.filter((one) => one.content.kind === kind);
    const shown = new Set(allPanes(layout).map((one) => one.pageId));
    const next = others.findLast((one) => !shown.has(one.id)) ?? others.at(-1);
    if (next !== undefined) layout = show(layout, pane.id, next.id);
  }
  return laidOut(
    { pages: pagesById(left), layout },
    layout && withoutPages(layout, ended),
  );
}

const terminalsIn = (of: WorkspacePages, tab: LayoutTab) =>
  panesOfTab(tab).filter((one) => isPageOf(pageOf(of, one.pageId), "terminal"));

/** Refused, on, in a tab with no terminal: nothing there would receive. */
export function broadcastIn(
  of: WorkspacePages,
  tab: LayoutTab,
  to: SwitchWord,
): WorkspacePages {
  const layout = setBroadcast(of.layout ?? noLayout(), tab.id, to);
  const on = layout.tabs.find((one) => one.id === tab.id)?.broadcast === true;
  if (on && terminalsIn(of, tab).length === 0)
    throw new Refusal(
      "このタブにはターミナルがありません。ブロードキャストは、1 つのターミナルに入力した内容をタブのほかのターミナルにも送ります。",
    );
  return { ...of, layout };
}

/**
 * The panes that receive together what is typed in one of them, a set per tab
 * that broadcasts.
 */
export function broadcastReceivers(
  of: WorkspacePages,
): readonly (readonly PaneNode[])[] {
  return (of.layout?.tabs ?? [])
    .filter((tab) => tab.broadcast === true)
    .map((tab) => terminalsIn(of, tab))
    .filter((set) => set.length > 0);
}

export function receivesBroadcast(of: WorkspacePages, id: PaneId): boolean {
  return broadcastReceivers(of).some((set) => set.some((one) => one.id === id));
}

/**
 * Where an Agent is shown.
 *
 * - `pane`: in a pane of its own.
 * - `may`: in the one it was given, and in none of its own accord: a session
 *   of DevHub's own that nobody's conversation shows, until it is selected,
 *   and an Agent whose pane was closed with it, while its close runs.
 * - `elsewhere`: in the Orchestrator row's locked tab, or in its parent's
 *   conversation.
 */
export type AgentSeat = "pane" | "may" | "elsewhere";

export type LockedTab =
  /** It is this Workspace's. */
  | { readonly kind: "own"; readonly name: string }
  /** It is another Workspace's. */
  | { readonly kind: "none" }
  /** Main has not said whose it is: what the layout has stands. */
  | { readonly kind: "unsaid" };

/**
 * With every Agent where it is now, and the locked tab where it belongs. The
 * very same when nothing is to be moved.
 */
export function seated(
  was: WorkspacePages,
  seats: ReadonlyMap<AgentId, AgentSeat>,
  locked: LockedTab,
): WorkspacePages {
  const gone = pagesOfKind(was, "agent").filter(
    ({ content }) =>
      (seats.get(content.agentId) ?? "elsewhere") === "elsewhere",
  );
  let now =
    gone.length === 0
      ? was
      : pagesEnded(was, new Set(gone.map(({ id }) => id)));
  const tab = lockedTab(now.layout);
  if (locked.kind === "own" && !holdsLead(now, tab)) {
    if (tab !== undefined) now = laidOut(now, withoutLocked(now.layout!));
    const board = pagesOfKind(now, "board")[0] ?? newPage({ kind: "board" });
    const leader = newPage({ kind: "leader" });
    now = {
      pages: { ...now.pages, [board.id]: board, [leader.id]: leader },
      layout: withLockedTab(
        now.layout,
        [
          { id: mintId(), pageId: board.id },
          { id: mintId(), pageId: leader.id },
        ],
        locked.name,
      ),
    };
  } else if (locked.kind === "none" && tab !== undefined)
    now = laidOut(now, withoutLocked(now.layout!));
  // (Those nobody has arranged yet are in the order of their rows.)
  for (const [agentId, seat] of seats)
    if (seat === "pane" && pageOfAgent(now, agentId) === undefined) {
      const page = newPage({ kind: "agent", agentId });
      now = {
        pages: { ...now.pages, [page.id]: page },
        layout: putInNewTab(
          now.layout,
          { id: mintId(), pageId: page.id },
          false,
        ),
      };
    }
  return now;
}

/** The board on the left, whoever leads on the right. */
function holdsLead(of: WorkspacePages, tab: LayoutTab | undefined): boolean {
  if (tab === undefined) return false;
  const kinds = panesOfTab(tab).map(
    (one) => pageOf(of, one.coveredIds[0] ?? one.pageId).content.kind,
  );
  return kinds.length === 2 && kinds[0] === "board" && kinds[1] === "leader";
}

/** The Agent, or the leader, pane `id` shows; undefined: neither. */
export function agentIn(
  of: WorkspacePages,
  id: PaneId,
  leaderId: AgentId | undefined,
): AgentId | undefined {
  const content = pageIn(of, id)?.content;
  if (content?.kind === "agent") return content.agentId;
  return content?.kind === "leader" ? leaderId : undefined;
}
