import type { PageId } from "../../model/ids";
import { aPageId, aPaneId } from "../../model/ids.testKit";
import type { PageContent } from "../../model/page";
import type { TreePane, TreeTabs } from "./treeTabs";

/** Pane `id`, on a page of its own unless told which. */
export const aTreePane = (
  id: string,
  content: PageContent,
  label = id,
  pageId: PageId = aPageId(`page-${id}`),
): TreePane => ({
  id: aPaneId(id),
  page: { id: pageId, content },
  label,
});

/** The first pane has the keyboard. */
export const aTreeTab = (
  first: TreePane,
  ...rest: readonly TreePane[]
): TreeTabs["tabs"][number] => ({
  panes: [first, ...rest],
  focusedId: first.id,
});
