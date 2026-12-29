/**
 * Who shows a link in the status bar (`setStatusHint`), as its source is
 * written: the document's own links under the pointer or the keys, a
 * terminal's cells, a browser tab's page.
 */

import { browserTabWritten, type BrowserTabId } from "../../model/browserTabId";
import { workspaceIdWritten, type WorkspaceId } from "../../model/ids";
import type { BrowserTabRef } from "../../ipc/browser";

const TERMINAL = "terminal:";
const TAB = "browser:";

export function terminalHintSource(surfaceKey: string): string {
  return `${TERMINAL}${surfaceKey}`;
}

export function tabHintSource(
  workspaceId: WorkspaceId,
  tab: BrowserTabId,
): string {
  return `${TAB}${workspaceId}\n${String(tab)}`;
}

/** The tab whose page `source` is (`tabHintSource`); none for another source. */
export function tabOfHintSource(source: string): BrowserTabRef | undefined {
  if (!source.startsWith(TAB)) return undefined;
  const [workspace, number] = source.slice(TAB.length).split("\n");
  const workspaceId = workspaceIdWritten(workspace);
  const tab = browserTabWritten(number);
  if (workspaceId === undefined || tab === undefined) return undefined;
  return { workspaceId, tab };
}

/** Whether the pointer is on the link: every source's but the keys'. */
export function isPointersHint(source: string): boolean {
  return (
    source === "pointer" ||
    source.startsWith(TERMINAL) ||
    source.startsWith(TAB)
  );
}
