/**
 * What the window is told of the arrangement: the layout, every Workspace's
 * tree, and which pages (an Editor's, a page host's) are in the window
 * (`docs/window-and-pages.md`). Here is what was last said of each, which
 * pages those shown most recently keep (`livePages.ts` has the rule), and
 * what follows the arrangement: the pty host's broadcasts, the browsers'
 * pages and the notice of one an Agent operates off screen.
 *
 * The window decides what a page's rectangle is (`model/windowLayout.ts`) and
 * says nothing that has not moved (`ShellWindow.setLayoutState`,
 * `syncTrees`).
 */

import type { BrowserTabId } from "../../model/browserTabId.js";
import { boardAlone } from "../../model/navigationContext.js";
import type { WorkspaceId, AgentId } from "../../model/ids.js";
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
import { broadcastReceivers } from "../../model/layoutTree.js";
import {
	allPanes,
	panesSeen,
	tabOnScreen,
	type PaneNode,
} from "../../model/layoutShape.js";
import { type PageKind } from "../../model/pageKinds.js";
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
 * The kinds drawn on their Workspace's port (its region instance): an
 * extension's page, the group chat, a browser tab, and the Editor, whose
 * server's word may open its extension's page over the status bar
 * (`statusPage`, `shell/pageHost/PageHostPages.tsx` `StatusPageCard`).
 */
const ON_THE_PORT: ReadonlySet<PageKind> = new Set([
	"page",
	"group",
	"browser",
	"editor",
]);

/** How long the arrangement has rested before an Editor page is made ahead. */
export const EDITOR_AHEAD_MS = 1000;

export interface PagePublicationPorts {
	readonly window: () => ShellWindow;
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	/** Its projection as a page is handed it. */
	readonly snapshot: () => AppSnapshotWire;
	readonly appearance: () => Config["appearance"];
	readonly notices: Notices;
	/** The keyboard is in the Sidebar because the person asked for it there. */
	readonly keyboardInSidebar: () => boolean;
	/** Every Agent the model has, by id. */
	readonly agentIds: () => ReadonlySet<AgentId>;
	/** Each Workspace's name, as the Sidebar says it. */
	readonly workspaceLabels: Projection["labels"];
	/**
	 * What else follows which Workspaces are open, settled before their trees
	 * are read: their settings, their extension hosts, and a Workspace for the
	 * Orchestrator's row.
	 */
	readonly followWorkspaces: () => void;
	/** What is on screen has settled: the pages' notices follow it. */
	readonly settled: () => void;
	/** A browser's tab shown in its Workspace's tree, with the keys in it. */
	readonly showBrowserTab: (
		workspaceId: WorkspaceId,
		tab: BrowserTabId,
	) => Promise<void>;
	/** Each of these is there once the runtimes run. */
	readonly browsers: () => BrowserHost;
	readonly editors: () => EditorHost;
	readonly ptyHost: () => PtyHostClient | undefined;
}

/** What the window was last told, and the telling. */
export class PagePublication {
	readonly #ports: PagePublicationPorts;
	/** The browsers' operated pages as they were last followed (`publishLayoutState`). */
	#operationsSaid = "";
	/**
	 * The Workspaces whose tree was on screen, most recent first: whose
	 * pages are in the window is decided from it (`livePages.ts`).
	 */
	#shownRecency: readonly WorkspaceId[] = [];
	/** The Workspace whose tree is on screen now, if any. */
	#treeOnScreen: ReadonlySet<WorkspaceId> = new Set();
	/** Every Workspace's tree as the model holds it, last said (`followPages`). */
	#treeEntries: readonly WorkspaceTree[] = [];
	/** The Workspace whose tree on screen has an Editor window in any of its tabs. */
	#editorInTree: ReadonlySet<WorkspaceId> = new Set();
	/** The Workspace an Editor window of which is seen now: in the tab on screen, under no zoom. */
	#editorSeen: WorkspaceId | undefined;

	/** Whether an Editor window of the Workspace is seen, as last arranged. */
	editorSeen(workspaceId: WorkspaceId): boolean {
		return this.#editorSeen === workspaceId;
	}

	/** The Workspaces that have had an Editor page: told when each closes. */
	readonly #editorHad = new Set<WorkspaceId>();
	/** The Editor page made ahead, once the arrangement has rested (`#makeAhead`). */
	#ahead: ReturnType<typeof setTimeout> | undefined;
	/** The Workspaces that have an Editor page now. */
	readonly #editorLive = new Set<WorkspaceId>();
	/** The pages being flushed to be discarded (`EditorHost.retire`). */
	readonly #editorRetiring = new Set<WorkspaceId>();
	/** The Workspaces whose page host is in the window: each has its port. */
	readonly #pageHosts = new Set<WorkspaceId>();

	constructor(ports: PagePublicationPorts) {
		this.#ports = ports;
	}

	/**
	 * Tell the window what the arrangement is.
	 *
	 * Everything the layout is a function of that is not the window's own size,
	 * read off the model in one breath so no half of it can be newer than the
	 * other.
	 *
	 * A drag preview is the one number the page does own while it lasts: the
	 * pointer is in the page, and the model learns where the person stopped
	 * rather than where they are. See `previewLayout`
	 * (`shell/window/arrangement.tsx`).
	 */
	publishLayoutState(snapshot: AppSnapshotWire = this.#ports.snapshot()): void {
		const shell = this.#ports.window();
		if (shell.window.isDestroyed()) return;
		const appearance = this.#ports.appearance();
		this.#ports.followWorkspaces();
		// Every Workspace's tree is said to the window; the pages of those
		// shown most recently are in it, the one on screen shown and every
		// other kept, hidden, so coming back to one is showing what is there;
		// every other Workspace's are discarded and made again when it is
		// shown (`livePages.ts`, `followPages`).
		const trees = this.#ports.model().rows.map((workspace) => {
			const tree = this.#ports.model().terminalLayout(workspace.id);
			return {
				editorKey: workspace.key,
				workspaceId: workspace.id,
				...(tree === undefined ? {} : { layout: tree }),
			};
		});
		const shown = trees.find((tree) => tree.workspaceId === snapshot.showing);
		this.#treeEntries = trees;
		// Each broadcasting tab's terminals, said to the pty host, where the
		// person's typing is written (`ptyHost/host.ts`): every Workspace's,
		// on screen or not, as its tree has them now.
		this.#ports.ptyHost()?.setBroadcast(
			this.#ports.model().workspaces.flatMap((workspace) => {
				const tree = this.#ports.model().terminalLayout(workspace.id);
				if (tree === undefined) return [];
				const stream = machineStreamKey(workspace.machine);
				return broadcastReceivers(tree).map((ids) => ({ stream, ids }));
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
		// The Workspace on screen is the most recently used: its pages, and
		// those of the few shown before it, are in the window
		// (`livePages.ts`).
		const onScreen =
			snapshot.readiness === "ready" && shown !== undefined
				? shown.workspaceId
				: undefined;
		if (onScreen !== undefined)
			this.#shownRecency = touched(this.#shownRecency, onScreen);
		this.#treeOnScreen = new Set(onScreen === undefined ? [] : [onScreen]);
		const isEditor = (place: PaneNode) => place.of === "editor";
		const laid = onScreen === undefined ? undefined : shown?.layout;
		// Its page is there for its windows in every tab: a tab is switched to at once.
		this.#editorInTree = new Set(
			onScreen !== undefined && allPanes(laid).some(isEditor) ? [onScreen] : [],
		);
		const tab = tabOnScreen(laid);
		this.#editorSeen =
			tab !== undefined && panesSeen(tab).some(isEditor) ? onScreen : undefined;
		// A Workspace closed (a done task's worktree among them) holds nothing.
		const open = new Set<WorkspaceId>(model.rows.map((one) => one.id));
		this.#shownRecency = this.#shownRecency.filter((id) => open.has(id));
		for (const id of [...this.#editorHad]) {
			if (open.has(id)) continue;
			this.#editorHad.delete(id);
			this.#editorLive.delete(id);
			// Closed, its modified buffers asked about: hot exit keeps none.
			this.#ports.editors().workspaceClosed(id);
		}
		this.followPages();
		this.#makeAhead(onScreen);
		this.publishTabs();
		this.#ports.browsers()?.prune(open, this.#ports.agentIds());
		// Every Agent is drawn at its pane in its Workspace's tree
		// (`PageApp.tsx`), the leader in the Orchestrator row's locked tab.
		const keyboard: KeyboardHalf = this.#ports.keyboardInSidebar()
			? "sidebar"
			: surface.kind === "editor"
				? "editor"
				: "agents";
		shell.setLayoutState({
			// The window was built with one of the two chromes and the setting
			// can have moved since; the setting wins, because it is what the
			// page is drawing.
			titleBar: appearance.title_bar,
			sidebar: {
				width: snapshot.sidebar.width,
				collapsed: snapshot.sidebar.collapsed,
			},
			surface,
			keyboard,
		});
		// Whether a browser's page is on screen may have moved with it: what
		// is drawn over the page follows (`BrowserHost.screenChanged`).
		this.#ports.browsers().screenChanged();
		// Whom the comments in a browser's drawer go to may have moved too.
		this.#ports.browsers().commentTargetsMoved();
		// Which pages Agents operate is the model's (`touches`): the browsers
		// follow it when it moved, every Workspace's.
		const operations = JSON.stringify(
			snapshot.workspaces.map((workspace) =>
				workspace.touches?.filter((one) => one.of === "browser"),
			),
		);
		if (operations !== this.#operationsSaid) {
			this.#operationsSaid = operations;
			this.#ports.browsers().operationsChanged();
		}
		this.#ports.settled();
		// A browser operated is a notice while it is so, drawn while it is
		// off screen: said whole, here, where both what is operated and what
		// is on screen have just been settled.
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
						operated: one.tabs,
					})),
				shown: (workspaceId, tab) => shell.browserInView(workspaceId, tab),
				open: (workspaceId, tab) => {
					this.#ports
						.showBrowserTab(workspaceId, tab)
						.catch(this.#ports.notices.sayFailure(SHOWING_A_BROWSER_TAB));
				},
				takeOver: (workspaceId) => {
					this.#ports.browsers().takeOver(workspaceId);
				},
			}),
		);
	}

	/**
	 * The Workspace on screen is given its first Editor page before anything
	 * asks for it, once the arrangement has rested for `EDITOR_AHEAD_MS`: the
	 * first file or file tree the person opens is then a window in a page
	 * that is there, as every later one is. It holds no window and starts
	 * nothing: the Workspace's extension hosts are up since it opened
	 * (`extensionHosts/hosts.ts`). One discarded is made again only when it
	 * is wanted, since that starts its hosts anew.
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
	 * Put in the window the pages `livePages.ts` keeps, and take out the
	 * rest. An Editor page wanted is made (again); one no longer wanted is
	 * flushed and, once it has sent everything, discarded — unless it was
	 * wanted again meanwhile — and its Workspace's tree's pages go with it,
	 * not before (its windows are panes of that tree). A page host is in the
	 * window while its tree is and places a kind drawn on its port, and
	 * while an extension's page of it is (`DISCARD_KEEPS`).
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
		// A tree that places a kind drawn on the Workspace's port (an
		// extension's page, the group chat, a browser tab, an Editor for the
		// page its status bar may open): that port is the Workspace's region
		// instance (`shell/pageHost/pageHostBridge.tsx`).
		const hosts = new Set<WorkspaceId>();
		for (const tree of this.#treeEntries) {
			const places =
				tree.layout === undefined
					? []
					: allPanes(tree.layout).map((place) => place.of);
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

	/**
	 * The Workspaces whose Editor page is wanted (`editorPagesWanted`): every
	 * one the tree waits on about its windows (`EditorHost.asking`) among them.
	 */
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

	/** Each page host's page says its tab as the model has it. */
	publishTabs(): void {
		for (const id of this.#pageHosts) this.#ports.browsers().publish(id);
	}
}
