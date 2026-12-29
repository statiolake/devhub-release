/**
 * A browser an Agent operates, as a notice bound to that condition
 * (`NoticeBoard.conditions`, `docs/browser.md`, "Operated pages").
 *
 * The condition: a page of a Workspace's browser is operated (an Agent's
 * turn acted on it, `AppModel.touchPage`), from the turn's first act on it
 * until the turn ends or the person takes it over. One notice per browser,
 * keyed by its Workspace, for that whole span. It is drawn while no pane on
 * screen shows an operated page of it (another Workspace is in front,
 * another tab of the layout, another web tab in its pane); going to the
 * page (its 開く, or any way at all) puts it out of sight (`inView`), and
 * leaving the page while the Agent still operates it draws it again. The
 * person may put it away: it stays away until the span ends, and the next
 * span is a new notice. Its 引き継ぐ goes to the page and takes it over, as
 * the toolbar's 引き継ぐ and `Cmd+Q Cmd+T` do.
 *
 * A pure function of the facts: the controller says the whole set again
 * whenever they may have moved, and the board keeps one notice per key.
 */

import type { BrowserTabId } from "../../model/browserTabId.js";
import { TAKE_OVER_LABEL } from "../../model/noticeWords.js";
import type { WorkspaceId } from "../../model/ids.js";
import type { ConditionNotice } from "../shell/noticeBoard.js";

/** One Workspace's browser, as far as the condition reads it. */
export interface OperatedBrowser {
	readonly workspaceId: WorkspaceId;
	/** Its name, as the Sidebar says it. */
	readonly label: string;
	/** The tabs Agents operate, in the order they are in its strip. */
	readonly operated: readonly BrowserTabId[];
}

/** The key of a browser's notice: its Workspace's. */
export function operatedBrowserKey(workspaceId: WorkspaceId): string {
	return `browser-operated:${workspaceId}`;
}

export function operatedBrowserNotices(facts: {
	readonly browsers: readonly OperatedBrowser[];
	/** Whether a pane on screen shows the tab now. */
	readonly shown: (workspaceId: WorkspaceId, tab: BrowserTabId) => boolean;
	/** Bring the tab on screen: its Workspace, its pane, its web tab. */
	readonly open: (workspaceId: WorkspaceId, tab: BrowserTabId) => void;
	/** The person takes the Workspace's browser over (`BrowserHost.takeOver`). */
	readonly takeOver: (workspaceId: WorkspaceId) => void;
}): ConditionNotice[] {
	return facts.browsers.flatMap((browser) => {
		const first = browser.operated[0];
		if (first === undefined) return [];
		const unseen = browser.operated.find(
			(tab) => !facts.shown(browser.workspaceId, tab),
		);
		const tab = unseen ?? first;
		return [
			{
				key: operatedBrowserKey(browser.workspaceId),
				level: "info" as const,
				summary: `${browser.label} のブラウザをエージェントが操作しています。`,
				...(unseen === undefined ? { inView: true as const } : {}),
				actions: [
					{
						label: "開く",
						run: () => {
							facts.open(browser.workspaceId, tab);
						},
					},
					{
						label: TAKE_OVER_LABEL,
						run: () => {
							facts.open(browser.workspaceId, tab);
							facts.takeOver(browser.workspaceId);
						},
					},
				],
			},
		];
	});
}
