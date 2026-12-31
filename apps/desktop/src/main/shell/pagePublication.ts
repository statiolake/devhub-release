/**
 * What the window is told of the arrangement: the layout, every Workspace's
 * tree, and which pages (an Editor's, a page host's) are in the window
 * (`docs/window-and-pages.md`, "Pages of Workspaces not shown recently";
 * `livePages.ts` has the rule); and what follows the arrangement: the pty
 * host's broadcasts, the browsers' pages and the notice of one an Agent
 * operates off screen.
 */

import { entriesIn } from "../../model/record.js";
import { boardAlone } from "../../model/navigationContext.js";
import type { AgentId, PageId, WorkspaceId } from "../../model/ids.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import type { Config } from "../../model/config.js";
import {
	DISCARD_KEEPS,
	type KeyboardHalf,
	type SurfaceArrangement,
	type WorkspaceTree,
} from "../../model/windowLayout.js";
import type { BrowserHost } from "../browser/browserHost.js";
import type { EditorHost } from "../editorHost/editorHost.js";
import { machineStreamKey } from "../terminal/machineWatch.js";
import {
	broadcastReceivers,
	pageOf,
	type WorkspacePages,
} from "../../model/workspacePages.js";
import {
	allPanes,
	panesSeen,
	tabOnScreen,
	type PaneNode,
} from "../../model/layoutShape.js";
import { isPageOf, type PageKind } from "../../model/page.js";
import type { PtyHostClient } from "../ptyHost/client.js";
import {
	editorPagesWanted,
	liveWorkspaces,
	touched,
	treesInWindow,
} from "./livePages.js";
import { operatedBrowserNotices } from "../browser/operatedNotices.js";
import type { AppModel } from "../../model/appModel.js";
import { type Notices } from "./notices.js";
import type { ShellWindow } from "./shellWindow.js";
import type { Projection } from "./projection.js";

export const SHOWING_A_BROWSER_TAB = "ブラウザのタブの表示";

/**
 * The kinds drawn on their Workspace's port (its region instance): the Editor
 * too, whose server's word may open its extension's page over the status bar
 * (`HostedServer.statusPage`).
 */
const ON_THE_PORT: ReadonlySet<PageKind> = new Set([
	"extension",
	"group",
	"browser",
	"editor",
]);

const isBrowser = ({ pages }: WorkspacePages, pageId: PageId): boolean =>
	pages[pageId]?.content.kind === "browser";

/** How long the arrangement has rested before an Editor page is made ahead. */
export const EDITOR_AHEAD_MS = 1000;

export interface PagePublicationPorts {
	readonly window: () => ShellWindow;
	readonly model: () => AppModel;
	readonly snapshot: () => AppSnapshotWire;
	readonly appearance: () => Config["appearance"];
	readonly notices: Notices;
	readonly keyboardInSidebar: () => boolean;
	readonly agentIds: () => ReadonlySet<AgentId>;
	readonly workspaceLabels: Projection["labels"];
	/**
	 * What else follows which Workspaces are open, settled before their trees are
	 * read: their settings, their extension hosts, and a Workspace for the
	 * Orchestrator's row.
	 */
	readonly followWorkspaces: () => void;
	/** What is on screen has settled: the pages' notices follow it. */
	readonly settled: () => void;
	/** In its Workspace's tree, with the keys in it. */
	readonly showBrowserTab: (
		workspaceId: WorkspaceId,
		pageId: PageId,
	) => Promise<void>;
	readonly browsers: () => BrowserHost;
	readonly editors: () => EditorHost;
	readonly ptyHost: () => PtyHostClient | undefined;
}

export class PagePublication {
	readonly #ports: PagePublicationPorts;
	/** The browsers' operated pages as they were last followed. */
	#operationsSaid = "";
	/** The Workspaces whose tree was on screen, most recent first. */
	#shownRecency: readonly WorkspaceId[] = [];
	/** The one Workspace whose tree is on screen, or empty. */
	#treeOnScreen: ReadonlySet<WorkspaceId> = new Set();
	/** As the model holds them, last said. */
	#treeEntries: readonly WorkspaceTree[] = [];
	/** The Workspace whose tree on screen has an Editor window in any of its tabs. */
	#editorInTree: ReadonlySet<WorkspaceId> = new Set();
	/**
	 * The Workspace an Editor window of which is seen now: in the tab on screen,
	 * under no zoom.
	 */
	#editorSeen: WorkspaceId | undefined;

	editorSeen(workspaceId: WorkspaceId): boolean {
		return this.#editorSeen === workspaceId;
	}

	/** Told when each closes. */
	readonly #editorHad = new Set<WorkspaceId>();
	/** The Editor page made ahead, once the arrangement has rested. */
	#ahead: ReturnType<typeof setTimeout> | undefined;
	readonly #editorLive = new Set<WorkspaceId>();
	/** Being flushed to be discarded (`EditorHost.retire`). */
	readonly #editorRetiring = new Set<WorkspaceId>();
	/** The Workspaces whose page host is in the window. */
	readonly #pageHosts = new Set<WorkspaceId>();

	constructor(ports: PagePublicationPorts) {
		this.#ports = ports;
	}

	/**
	 * Tell the window what the arrangement is: everything the layout is a function
	 * of that is not the window's own size, read off the model in one breath so no
	 * half of it can be newer than the other.
	 */
	publishLayoutState(snapshot: AppSnapshotWire = this.#ports.snapshot()): void {
		const shell = this.#ports.window();
		if (shell.window.isDestroyed()) return;
		const appearance = this.#ports.appearance();
		this.#ports.followWorkspaces();
		const trees = this.#ports.model().rows.map((workspace) => ({
			editorKey: workspace.key,
			workspaceId: workspace.id,
			...this.#ports.model().pages(workspace.id),
		}));
		const shown = trees.find((tree) => tree.workspaceId === snapshot.showing);
		this.#treeEntries = trees;
		// Every Workspace's, on screen or not: the pty host is where the person's
		// typing is written.
		this.#ports.ptyHost()?.setBroadcast(
			this.#ports.model().workspaces.flatMap((workspace) => {
				const pages = this.#ports.model().pages(workspace.id);
				const stream = machineStreamKey(workspace.machine);
				return broadcastReceivers(pages).map((panes) => ({
					stream,
					ids: panes.flatMap(({ pageId }) => {
						const page = pageOf(pages, pageId);
						return isPageOf(page, "terminal") ? [page.content.ptyId] : [];
					}),
				}));
			}),
		);
		const surface: SurfaceArrangement =
			snapshot.readiness !== "ready"
				? { kind: "none" }
				: boardAlone(snapshot)
					? { kind: "agent" }
					: shown === undefined
						? { kind: "none" }
						: { kind: "editor", editorKey: shown.editorKey };
		const model = this.#ports.model();
		const onScreen =
			snapshot.readiness === "ready" && shown !== undefined
				? shown.workspaceId
				: undefined;
		if (onScreen !== undefined)
			this.#shownRecency = touched(this.#shownRecency, onScreen);
		this.#treeOnScreen = new Set(onScreen === undefined ? [] : [onScreen]);
		const isEditor = ({ pageId }: PaneNode) =>
			shown !== undefined && isPageOf(pageOf(shown, pageId), "editor");
		const laid = onScreen === undefined ? undefined : shown?.layout;
		// In every tab: a tab is switched to at once.
		this.#editorInTree = new Set(
			onScreen !== undefined && allPanes(laid).some(isEditor) ? [onScreen] : [],
		);
		const tab = tabOnScreen(laid);
		this.#editorSeen =
			tab !== undefined && panesSeen(tab).some(isEditor) ? onScreen : undefined;
		const open = new Set<WorkspaceId>(model.rows.map((one) => one.id));
		this.#shownRecency = this.#shownRecency.filter((id) => open.has(id));
		for (const id of [...this.#editorHad]) {
			if (open.has(id)) continue;
			this.#editorHad.delete(id);
			this.#editorLive.delete(id);
			// Its modified buffers were asked about: hot exit keeps none.
			this.#ports.editors().workspaceClosed(id);
		}
		this.followPages();
		this.#makeAhead(onScreen);
		this.publishTabs();
		this.#ports.browsers()?.prune(open, this.#ports.agentIds());
		const keyboard: KeyboardHalf = this.#ports.keyboardInSidebar()
			? "sidebar"
			: surface.kind === "editor"
				? "editor"
				: "agents";
		shell.setLayoutState({
			// The window was built with one of the two chromes and the setting can have
			// moved since; the setting wins, because it is what the page is drawing.
			titleBar: appearance.title_bar,
			sidebar: {
				width: snapshot.sidebar.width,
				collapsed: snapshot.sidebar.collapsed,
			},
			surface,
			keyboard,
		});
		this.#ports.browsers().screenChanged();
		this.#ports.browsers().commentTargetsMoved();
		// Which pages Agents operate is the model's (`touches`): the browsers follow
		// it when it moved, every Workspace's.
		const operations = JSON.stringify(
			snapshot.workspaces.map(({ id, touches }) =>
				entriesIn(touches ?? {}).filter(([pageId]) =>
					isBrowser(model.pages(id), pageId),
				),
			),
		);
		if (operations !== this.#operationsSaid) {
			this.#operationsSaid = operations;
			this.#ports.browsers().operationsChanged();
		}
		this.#ports.settled();
		// Here, where both what is operated and what is on screen have just been
		// settled.
		const labels = this.#ports.workspaceLabels();
		this.#ports.notices.board.conditions(
			"browser-operated",
			operatedBrowserNotices({
				browsers: this.#ports
					.browsers()
					.operatedTabs()
					.map((one) => ({
						workspaceId: one.workspaceId,
						label: labels.get(one.workspaceId) ?? one.workspaceId,
						operated: one.tabIds,
					})),
				shown: (pageId) => shell.pageInView(pageId),
				open: (workspaceId, tabId) => {
					this.#ports
						.showBrowserTab(workspaceId, tabId)
						.catch(this.#ports.notices.sayFailure(SHOWING_A_BROWSER_TAB));
				},
				takeOver: (workspaceId) => {
					this.#ports.browsers().takeOver(workspaceId);
				},
			}),
		);
	}

	/**
	 * The Workspace on screen is given its first Editor page before anything asks
	 * for it: the first file or file tree the person opens is then a window in a
	 * page that is there, as every later one is. It holds no window and starts
	 * nothing: the Workspace's extension hosts are up since it opened. One
	 * discarded is made again only when it is wanted, since that starts its hosts
	 * anew.
	 */
	#makeAhead(onScreen: WorkspaceId | undefined): void {
		clearTimeout(this.#ahead);
		this.#ahead = undefined;
		if (onScreen === undefined || this.#editorHad.has(onScreen)) return;
		this.#ahead = setTimeout(() => {
			const shell = this.#ports.window();
			if (shell.window.isDestroyed()) return;
			this.#editorLive.add(onScreen);
			this.#editorHad.add(onScreen);
			this.followPages();
		}, EDITOR_AHEAD_MS);
		this.#ahead.unref();
	}

	/**
	 * Put in the window the pages that are live, and take out the rest. An Editor
	 * page no longer wanted is flushed and, once it has sent everything,
	 * discarded, unless it was wanted again meanwhile; its Workspace's tree's
	 * pages go with it, not before (its windows are panes of that tree). A page
	 * host is in the window while its tree is and places a kind drawn on its port,
	 * and while an extension's page of it is (`DISCARD_KEEPS`).
	 */
	followPages(): void {
		const shell = this.#ports.window();
		if (shell.window.isDestroyed()) return;
		const live = liveWorkspaces(this.#shownRecency, this.#treeOnScreen);
		const wanted = this.#editorPagesWanted(live);
		for (const id of wanted) {
			this.#editorLive.add(id);
			this.#editorHad.add(id);
		}
		for (const id of this.#editorLive) {
			if (wanted.has(id) || this.#editorRetiring.has(id)) continue;
			const editors = this.#ports.editors();
			this.#editorRetiring.add(id);
			void editors.retire(id).then((flushed) => {
				this.#editorRetiring.delete(id);
				if (!flushed) return;
				const still = this.#editorPagesWanted(
					liveWorkspaces(this.#shownRecency, this.#treeOnScreen),
				);
				if (still.has(id) || !this.#editorLive.has(id)) return;
				editors.discarding(id);
				this.#editorLive.delete(id);
				this.followPages();
			});
		}
		shell.syncEditorViews([...this.#editorLive]);
		const inWindow = treesInWindow(live, this.#editorLive);
		shell.syncTrees(
			this.#treeEntries.map((tree) =>
				inWindow.has(tree.workspaceId)
					? tree
					: { ...tree, discarded: true as const },
			),
		);
		const hosts = new Set<WorkspaceId>();
		for (const tree of this.#treeEntries) {
			const places = allPanes(tree.layout).map(
				({ pageId }) => pageOf(tree, pageId).content.kind,
			);
			const id = tree.workspaceId;
			if (
				(inWindow.has(id) && places.some((of) => ON_THE_PORT.has(of))) ||
				(this.#pageHosts.has(id) && places.some((of) => DISCARD_KEEPS.has(of)))
			)
				hosts.add(id);
		}
		this.#pageHosts.clear();
		for (const id of hosts) this.#pageHosts.add(id);
		shell.syncPageHosts([...this.#pageHosts]);
	}

	#editorPagesWanted(live: ReadonlySet<WorkspaceId>): ReadonlySet<WorkspaceId> {
		const asking = new Set<WorkspaceId>();
		for (const id of this.#ports.model().workspaces.map((one) => one.id))
			if (this.#ports.editors().asking(id)) asking.add(id);
		return editorPagesWanted(
			live,
			this.#editorLive,
			this.#editorInTree,
			asking,
		);
	}

	publishTabs(): void {
		for (const id of this.#pageHosts) this.#ports.browsers().publish(id);
	}
}
