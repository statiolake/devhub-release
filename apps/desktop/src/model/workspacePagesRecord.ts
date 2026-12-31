/** A Workspace's pages and layout in the state file (`stateRecord.ts`). */

import {
  type AgentId,
  type PageId,
  type PaneId,
  type PtyId,
  type SplitId,
  type TabId,
  isId,
} from "./ids.js";
import {
  allPanes,
  held,
  type LayoutNode,
  mayBind,
  normal,
  paneIdsOf,
  type WorkspaceLayout,
} from "./layoutShape.js";
import { type Page, PAGE_KIND } from "./page.js";
import { type ExtensionKey } from "./extensionKey.js";
import {
  checked,
  listOf,
  memberOf,
  number,
  optional,
  type Read,
  type ReadBy,
  record,
  tagged,
  text,
} from "./stateReading.js";
import { isWhole } from "./wholeNumber.js";
import { pagesById, pagesOf, type WorkspacePages } from "./workspacePages.js";

const pageId = checked(text, isId<PageId>, "a page's id");
const paneId = checked(text, isId<PaneId>, "a pane's id");
const tabId = checked(text, isId<TabId>, "a tab's id");
const splitId = checked(text, isId<SplitId>, "a split's id");
const extent = checked(number, (value) => value > 0, "more than 0");
const count = checked(number, (value) => isWhole(value, 0), "a whole number");
const TRUE = [true] as const;
const only: Read<true> = (where, value) =>
  checked(
    (_where, given) => given as true,
    (given) => TRUE.includes(given),
    "true or absent",
  )(where, value);

const page = record({
  id: pageId,
  content: tagged("kind", {
    terminal: {
      ptyId: checked(text, isId<PtyId>, "a PTY's id"),
    },
    agent: {
      agentId: checked(text, isId<AgentId>, "an Agent's id"),
    },
    leader: {},
    editor: {},
    browser: {},
    extension: { extension: text as unknown as Read<ExtensionKey> },
    group: {},
    board: {},
  }),
});

const node: Read<LayoutNode> = (where, value, mends) =>
  checked(
    tagged("kind", {
      pane: {
        id: paneId,
        pageId,
        given: optional(count),
        coveredIds: listOf(pageId),
        fixed: optional(
          record({ width: optional(extent), height: optional(extent) }),
        ),
      },
      split: {
        id: splitId,
        axis: memberOf(["row", "column"]),
        children: checked(
          listOf(record({ node, weight: extent, had: optional(extent) })),
          (children) => children.length > 0,
          "one child or more",
        ),
        bound: optional(only),
      },
    }),
    (read) =>
      read.kind === "pane" ||
      read.bound === undefined ||
      mayBind(read.children),
    "a bound pair of panes",
  )(where, value, mends);

const tab = record({
  id: tabId,
  root: node,
  name: optional(text),
  focusedId: paneId,
  previousId: optional(paneId),
  zoomedId: optional(paneId),
  locked: optional(only),
});

const layout = checked(
  record({
    tabs: listOf(tab),
    activeId: tabId,
  }) as Read<WorkspaceLayout>,
  ({ tabs, activeId }) =>
    tabs.some((one) => one.id === activeId) &&
    tabs.every(({ root, focusedId, previousId, zoomedId }) =>
      [focusedId, previousId, zoomedId].every(
        (id) => id === undefined || paneIdsOf(root).includes(id),
      ),
    ),
  "tabs that hold the panes they name",
);

const once = (ids: readonly string[]) => new Set(ids).size === ids.length;

/** Every page a pane holds is among `pages`, one that lives in its pane once. */
function agrees(
  pages: readonly Page[],
  shown: WorkspaceLayout | undefined,
): boolean {
  const inPane = new Map(
    pages.map(({ id, content }) => [
      id,
      PAGE_KIND[content.kind].livesIn === "pane",
    ]),
  );
  const ids = held(shown);
  return (
    once(pages.map((one) => one.id)) &&
    once(allPanes(shown).map((one) => one.id)) &&
    ids.every((id) => inPane.has(id)) &&
    once(ids.filter((id) => inPane.get(id)))
  );
}

/** As the file has it. A tab's broadcast is not kept (`LayoutTab.broadcast`). */
export const workspacePagesRecord = checked(
  record({ pages: listOf(page as Read<Page>), layout: optional(layout) }),
  (read) => agrees(read.pages, read.layout),
  "panes and the pages they show",
);

export type WorkspacePagesRecord = ReadBy<typeof workspacePagesRecord>;

export const pagesFromRecord = (
  read: WorkspacePagesRecord,
): WorkspacePages => ({
  pages: pagesById(read.pages),
  layout: read.layout && {
    ...read.layout,
    tabs: read.layout.tabs.map((one) => ({ ...one, root: normal(one.root) })),
  },
});

export const pagesToRecord = ({
  pages,
  layout: laid,
}: WorkspacePages): WorkspacePagesRecord => ({
  pages: [...pagesOf({ pages })],
  layout: laid,
});
