/** What a browser pane draws around its page: the toolbar, the strip, the address (`BrowserChromeWire`). */

import type { FindStatus } from "../../model/find.js";
import { ownerOf } from "../../model/browserContainer.js";
import { pageName } from "../../model/browserStates.js";
import { isBlankTab } from "../../model/browserAddress.js";
import { basename } from "node:path";
import type {
	BrowserChromeWire,
	BrowserPromptWire,
} from "../../ipc/pageHost.js";
import type { BrowserTab } from "./types.js";
import type { WorkspaceBrowserImpl } from "./workspaceBrowser.js";
import type { PageEntry } from "../pane/ports.js";
import type { BrowserHostPorts } from "./browserHost.js";

/** What a pane showing a tab is called: the page it shows (`pageName`, `shownPage`). */
export function tabLabel(
	browser: WorkspaceBrowserImpl,
	tab: BrowserTab,
): string {
	if (tab.contents.isDestroyed()) return "";
	const page = browser.shownPage(tab);
	const name = pageName(page);
	return name === page.url && isBlankTab(name) ? "新しいタブ" : name;
}

/** `tabLabel`, and the address where the title is the label (`PageEntry.detail`). */
export function browserTabPlace(
	browser: WorkspaceBrowserImpl,
	tab: BrowserTab,
): Pick<PageEntry, "label" | "detail"> {
	const label = tabLabel(browser, tab);
	const { url } = browser.shownPage(tab);
	return isBlankTab(url) || url === label ? { label } : { label, detail: url };
}

/** A Workspace's browser as its toolbar draws it; one not made yet has no tab. */
export function chromeOf(
	browser: WorkspaceBrowserImpl | undefined,
	around: {
		readonly comments: BrowserChromeWire["comments"];
		/** What the pane asks the person, in the order asked: the first is on screen. */
		readonly prompts: readonly BrowserPromptWire[];
		readonly agentName: BrowserHostPorts["agentName"];
		/** What the find bar found on a tab's page, while it searches it. */
		foundOn(tab: BrowserTab): FindStatus | undefined;
	},
): BrowserChromeWire {
	const { comments } = around;
	if (browser === undefined) {
		return {
			...(comments === undefined ? {} : { comments }),
			holder: "agent",
			connections: 0,
			tabs: [],
			downloads: [],
		};
	}
	const state = browser.control.state();
	const active = browser.activeTab();
	const operated = browser.operated();
	const nameOf = (tab: BrowserTab | undefined): string | undefined => {
		const agentId = tab === undefined ? undefined : operated.get(tab);
		return agentId === undefined ? undefined : around.agentName(agentId);
	};
	const [prompt] = around.prompts;
	return {
		...(comments === undefined ? {} : { comments }),
		holder: state.holder,
		...(state.lastAction === undefined ? {} : { lastAction: state.lastAction }),
		...(state.ask === undefined
			? {}
			: {
					ask: {
						by: around.agentName(state.ask.agentId),
						text: state.ask.text,
					},
				}),
		connections: state.connections,
		tabs: browser.tabs().map((tab) => ({
			id: tab.id,
			url: browser.shownPage(tab).url,
			title: tabLabel(browser, tab),
			loading: !tab.contents.isDestroyed() && tab.contents.isLoading(),
			canGoBack:
				!tab.contents.isDestroyed() &&
				tab.contents.navigationHistory.canGoBack(),
			canGoForward:
				!tab.contents.isDestroyed() &&
				tab.contents.navigationHistory.canGoForward(),
			container: tab.container,
			...((agent) =>
				agent === undefined ? {} : { owner: around.agentName(agent) })(
				ownerOf(tab.container),
			),
			...(tab.problem === undefined ? {} : { problem: tab.problem }),
			...(tab.unloaded === undefined ? {} : { unloaded: true }),
			...(browser.handedOut(tab) ? {} : { awaited: true as const }),
			...((name) => (name === undefined ? {} : { actor: name }))(nameOf(tab)),
			...((found) => (found === undefined ? {} : { found }))(
				around.foundOn(tab),
			),
		})),
		...(active === undefined ? {} : { activeTab: active.id }),
		...(prompt === undefined ? {} : { prompt }),
		downloads: browser.downloads.all().map((one) => ({
			id: one.id,
			name: basename(one.path),
			state: one.state,
			received: one.received,
			total: one.total,
			...(one.waiting === true ? { waiting: true as const } : {}),
		})),
	};
}
