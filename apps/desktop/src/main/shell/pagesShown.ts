/**
 * What is shown in a Workspace, and where: its terminal, its Editor, its
 * browser, its group chat or an extension's page, at its pane in the
 * Workspace's tree; a link and a file in whichever of them it opens in; a
 * terminal of its own for a command. The keyboard goes along where the person
 * asked (`keyboardPlace.ts`).
 */

import { isThisMachine } from "../../model/machineId.js";
import type { Pushed } from "../../ipc/calls.js";
import type { LinkTarget } from "../../ipc/links.js";
import type { RepositoryStatusWire } from "../../ipc/repositoryStatus.js";
import { pageSurfaceKey } from "../../ipc/terminal.js";
import { TERMINAL_SURFACE_CALLS } from "../../ipc/terminalSurface.js";
import type { AppModel } from "../../model/appModel.js";
import {
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
	type AgentId,
	type WorkspaceId,
} from "../../model/ids.js";
import { sameContext } from "../../model/navigationContext.js";
import type { BrowserOpener } from "../../model/fileOpeners.js";
import type { IntentOutcome, UserIntent } from "../../model/intents.js";
import { focusedOf, allPanes, paneIdsOf } from "../../model/layoutShape.js";
import { pageHeld, type PageKind } from "../../model/pageKinds.js";
import { AgentNotOpen, WorkspaceNotOpen } from "../../model/notOpen.js";
import { Refusal } from "../../model/refusal.js";
import type { FolderTrust } from "../trust/folderTrust.js";
import type { BrowserHost } from "../browser/browserHost.js";
import { NO_GROUP_ON_THE_ORCHESTRATORS_ROW } from "../group/groupService.js";
import { GROUP_PAGE } from "../pane/groupPages.js";
import type { PaneService } from "../pane/paneService.js";
import type { TreeLayout } from "../pane/treeLayout.js";
import { localRuntime } from "../runtime/registry.js";
import type { WorkspacePage } from "./chords.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import { localKindOf, openFileInBrowser } from "./fileInBrowser.js";
import type { KeyboardPlace } from "./keyboardPlace.js";
import { linkWorkspace } from "./linkRoute.js";
import type { Notices } from "./notices.js";
import {
	notAWebPage,
	outsideLink,
	quotedUrl,
} from "../../model/outsideLinks.js";
import type { ChordEffects } from "./keyboard.js";
import { openOutside } from "./systemHandoff.js";
import { THIS_MACHINE } from "../../model/machineId.js";

export interface PagesShownPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly notices: Notices;
	readonly keyboard: KeyboardPlace;
	readonly extensions: EnabledExtensions;
	readonly browsers: () => BrowserHost;
	readonly folderTrust: () => FolderTrust;
	/** The Workspaces' trees. */
	readonly layout: () => TreeLayout;
	readonly panes: () => PaneService;
	/** What git last said of each Workspace: whose a web page is (`linkRoute.ts`). */
	readonly repositories: () => RepositoryStatusWire;
	readonly dispatch: (intent: UserIntent) => Promise<IntentOutcome>;
	/** To the window's document alone. */
	readonly tell: <T>(push: Pushed<T>, payload: NoInfer<T>) => void;
}

/** A Workspace's pages put on screen, for the person and on an Agent's behalf. */
export class PagesShown {
	readonly #ports: PagesShownPorts;

	constructor(ports: PagesShownPorts) {
		this.#ports = ports;
	}

	/** The commands carried out here (`chords.ts`): rows of the keys' table. */
	readonly commandActs = {
		// Shown again by 「再試行」: showing it twice is showing it once.
		"show-workspace-page": (asked) => {
			this.showWorkspacePage(parseWorkspaceId(asked.workspaceId), asked.page, {
				focus: true,
			}).catch((failure: unknown) => {
				this.#ports.notices.answerFailure(failure, "ページの表示", {
					retry: () => {
						this.commandActs["show-workspace-page"](asked);
					},
				});
			});
		},
		"terminal-scroll-mode": ({ workspaceId }) =>
			this.terminalScrollMode(workspaceId),
	} satisfies Partial<ChordEffects>;

	/**
	 * Show one of `workspaceId`'s pages, on screen with the Workspace
	 * selected: its tree (`terminal`), its browser's tab in front at its
	 * pane (a new tab when it has none), its Editor at its pane, its group
	 * chat at its pane, else in a tab of its own, as its row of the "+"
	 * picker opens it (`TreeLayout.show`). Every way a page is shown for the
	 * person comes here: a file opened (`devhub <file>`, a link, the review,
	 * an extension's `editor.open` with `reveal`), a chord, `pane show`.
	 *
	 * The one Workspace shown elsewhere is the Orchestrator row's: its
	 * terminal and its Editor, unless a helper Agent of it asks, are the
	 * board's Terminal and Editor tabs, and the screen stays the
	 * Orchestrator's (`docs/orchestrator.md`).
	 */
	async showWorkspacePage(
		workspaceId: WorkspaceId,
		page: WorkspacePage,
		options: {
			readonly focus: boolean;
			readonly asker?: AgentId;
			readonly reason?: "explicit";
		},
	): Promise<void> {
		const model = this.#ports.model();
		if (page === "editor") {
			await this.#editorWindowShown(
				workspaceId,
				options.focus,
				options.asker === undefined,
			);
			if (options.focus && model.selectedWorkspaceId() !== workspaceId)
				await this.#ports.dispatch({
					type: "select_context",
					context: { kind: "workspace", workspaceId },
					reason: "explicit",
				});
			// The keys are placed by main, as for every other page: the
			// Editor's own focus never takes them from another region (the
			// Sidebar, a terminal; `EditorController.mayTakeKeys`).
			if (options.focus) this.#ports.keyboard.placeOnSurface();
			return;
		}
		if (page === "browser") {
			const browsers = this.#ports.browsers();
			const tab =
				browsers.frontTab(workspaceId) ?? (await browsers.newTab(workspaceId));
			await this.pageInPane(workspaceId, "browser", String(tab), options.focus);
			return;
		}
		if (page === "group") {
			// The row's own menu has no such entry; the command, on the line or
			// by a key, says why and where a group is opened.
			if (workspaceId === model.orchestratorWorkspaceId)
				throw new Refusal(NO_GROUP_ON_THE_ORCHESTRATORS_ROW);
			await this.pageInPane(
				workspaceId,
				"group",
				GROUP_PAGE,
				options.focus,
				true,
			);
			return;
		}
		if (options.focus && model.selectedWorkspaceId() !== workspaceId)
			await this.#ports.dispatch({
				type: "select_context",
				context: { kind: "workspace", workspaceId },
				...(options.reason === undefined ? {} : { reason: options.reason }),
			});
		if (options.focus) this.#ports.keyboard.placeOnSurface();
	}

	/**
	 * The page shown and focused, and what puts back what was on screen
	 * before: the tree as it was (`TreeLayout.putBack`), and the place and
	 * the keyboard where they were — unless the person has gone somewhere
	 * else since, where they stay.
	 */
	async showWorkspacePageForNow(
		workspaceId: WorkspaceId,
		page: WorkspacePage,
	): Promise<() => Promise<void>> {
		const tree = this.#ports.layout();
		await tree.settled(workspaceId);
		const { keyboard } = this.#ports;
		const was = {
			context: this.#ports.model().selection.context,
			layout: tree.current(workspaceId),
			inSidebar: keyboard.inSidebar,
		};
		await this.showWorkspacePage(workspaceId, page, { focus: true });
		const shown = {
			context: this.#ports.model().selection.context,
			layout: tree.current(workspaceId),
		};
		return async () => {
			const stayed =
				sameContext(this.#ports.model().selection.context, shown.context) &&
				focusedOf(tree.current(workspaceId)) === focusedOf(shown.layout);
			await tree.putBack(workspaceId, shown.layout, was.layout);
			if (!stayed) return;
			if (!sameContext(this.#ports.model().selection.context, was.context))
				await this.#ports.dispatch({
					type: "select_context",
					context: was.context,
				});
			if (was.inSidebar) keyboard.placeInSidebar();
			else keyboard.placeOnSurface();
		};
	}

	/**
	 * One of a Workspace's pages shown in its tree: where it is drawn,
	 * else right of the focused pane (`TreeLayout.show`); with the keys and
	 * the Workspace in view on `focus`.
	 */
	async pageInPane(
		workspaceId: WorkspaceId,
		of: PageKind,
		page: string,
		focus: boolean,
		/** With no pane yet, in a tab of its own (`TreeLayout.show`). */
		ownTab?: true,
	): Promise<void> {
		await this.#ports.layout().show(workspaceId, of, page, {
			focus,
			...(ownTab === undefined ? {} : { ownTab }),
		});
		const model = this.#ports.model();
		if (focus && model.selectedWorkspaceId() !== workspaceId)
			await this.#ports.dispatch({
				type: "select_context",
				context: { kind: "workspace", workspaceId },
				reason: "explicit",
			});
		// Asked for with the keys: placed there again even when its pane had
		// them already, so they leave wherever in the pane they were (a
		// browser's toolbar, whose Back was pressed) for the page.
		if (focus) this.#ports.keyboard.placeOnSurface();
	}

	/**
	 * A Workspace's Editor shown in its tree: its window with the keyboard
	 * in the tab on screen, else its first in reading order; with none, a
	 * new window right of the pane with the keys (`livePages.ts`).
	 */
	async #editorWindowShown(
		workspaceId: WorkspaceId,
		focus: boolean,
		/**
		 * The person's own press (a link), not an Agent's asking: where the
		 * tab is locked it opens over the pane with the keys, not in
		 * another tab.
		 */
		over = false,
	): Promise<void> {
		const tree = this.#ports.layout();
		// Where it goes is read from the tree: as the requests before this
		// one leave it.
		await tree.settled(workspaceId);
		const layout = tree.current(workspaceId);
		const tab = layout?.tabs[layout.active];
		const windows =
			layout === undefined
				? []
				: allPanes(layout).filter((pane) => pane.of === "editor");
		const shown =
			windows.find((pane) => pane.id === tab?.focused) ?? windows[0];
		if (shown !== undefined) {
			await tree.show(workspaceId, "editor", pageHeld(shown), { focus });
			return;
		}
		const beside = tab?.focused;
		const what = { kind: "new", of: "editor", editor: {} } as const;
		if (beside === undefined) await tree.newTab(workspaceId, { focus, what });
		else
			await tree.split(workspaceId, beside, "right", {
				focus,
				what,
				...(over ? { orOver: true } : {}),
			});
	}

	/**
	 * `show_page:<owner/repo>`: the extension's page, a pane of the
	 * Workspace's tree right of the focused one (`TreeLayout.show`). A chord
	 * whose extension has no page (not installed, disabled, no page) is
	 * said, not swallowed.
	 */
	showPage(workspaceId: WorkspaceId, repository: string): void {
		if (this.#ports.extensions.pointToSettings(repository)) return;
		this.pageShown(workspaceId, repository).catch(
			this.#ports.notices.sayFailure("拡張機能のページの表示", {
				retry: () => {
					this.showPage(workspaceId, repository);
				},
			}),
		);
	}

	/**
	 * The page shown, as `showPage` does; a refusal (no page) is the
	 * rejection. An extension's `pages.show` too.
	 */
	async pageShown(workspaceId: WorkspaceId, repository: string): Promise<void> {
		const extension = this.#ports.extensions.withPage.find(
			(one) => one.repository === repository,
		);
		const page = extension?.manifest.page;
		if (page === undefined) {
			throw new Refusal(
				`${repository} には表示するページがありません (入っていないか、オフか、ページがありません)`,
			);
		}
		await this.pageInPane(workspaceId, "page", repository, true);
	}

	/**
	 * A page shown on an Agent's behalf opens beside the Agent's pane and
	 * never takes the keys (`docs/decisions/layout.md`): an Agent started
	 * using the browser, and the tab of its pane holds no browser view, so
	 * one opens right of its pane at the Agent's web tab. With a view there
	 * nothing is done (the web tab is in its strip), nor for an Agent that
	 * has no pane.
	 */
	async browserShownBeside(
		workspaceId: WorkspaceId,
		tab: string,
		agentId: string,
	): Promise<void> {
		const tree = this.#ports.layout();
		const pane = await tree.holder(
			workspaceId,
			"agent",
			(page) => page.id === agentId,
		);
		const layout = this.#ports.model().terminalLayout(workspaceId);
		if (pane === undefined || layout === undefined) return;
		const around = layout.tabs.find((one) =>
			paneIdsOf(one.root).includes(pane),
		);
		if (
			around === undefined ||
			allPanes({ tabs: [around], active: 0 }).some(
				(one) => one.of === "browser",
			)
		)
			return;
		// (Beside a pane of a locked tab it is made in an ordinary tab.)
		await tree.split(workspaceId, pane, "right", {
			focus: false,
			what: { kind: "existing", of: "browser", page: tab },
		});
	}

	/**
	 * A link clicked anywhere in DevHub (`docs/browser.md`): a web page opens
	 * in a Workspace's own browser, on screen — the Workspace `linkWorkspace`
	 * reads from where it came from (`target`), else Scratch. Any other
	 * scheme (`mailto:`…) goes to the system's handler.
	 */
	async openLink(
		url: string,
		target: LinkTarget | undefined,
		where: BrowserOpener = "builtin",
	): Promise<void> {
		// The one rule for a URL opened outside a page (`outsideLinks.ts`).
		const link = outsideLink(url);
		if (link.kind === "refused") throw new Refusal(link.reason);
		// システムブラウザで開く: the web only; mail and another app's
		// scheme have their own roads below.
		if (where === "system") {
			if (link.kind !== "web") throw new Refusal(notAWebPage(url));
			await openOutside(url, "システムブラウザで開く (a link)");
			return;
		}
		if (link.kind === "mail") {
			await openOutside(url, "a mail link");
			return;
		}
		const browsers = this.#ports.browsers();
		const workspaceId = linkWorkspace(
			this.#ports.model(),
			this.#ports.repositories().workspaces,
			url,
			target ?? {},
		);
		// Shown at its tab's pane, the Workspace selected (`BrowserHost.showFront`);
		// another app's link: the person is asked in the browser's pane.
		if (link.kind === "ask")
			await browsers.questions.askExternal(workspaceId, url);
		else await browsers.openLink(workspaceId, url);
	}

	/**
	 * A link one of DevHub's pages let go of, opened as a clicked one is. No
	 * page waits for it, so what became of it is said here, by its address: a
	 * refusal, or a failure with 「再試行」, which opens it again.
	 */
	linkLetGo(url: string): Promise<void> {
		return this.openLink(url, undefined).catch((failure: unknown) => {
			this.#ports.notices.answerFailure(
				failure,
				`${quotedUrl(url)} を開く処理`,
				{ retry: () => this.linkLetGo(url) },
			);
		});
	}

	/**
	 * 内蔵ブラウザで開く / システムブラウザで開く on an HTML file
	 * (`model/fileOpeners.ts`, `fileInBrowser.ts`): a link's menu, or the
	 * command line on the Editor's file. `target` says whose file it is and whose
	 * browser it opens in: an Agent's (its Workspace's), a Workspace's, or —
	 * neither, the Orchestrator's files on this Mac — the Orchestrator row's
	 * Workspace's. A file of a Workspace on another machine is refused.
	 */
	async openFileInBrowser(
		path: string,
		where: BrowserOpener,
		target: LinkTarget,
	): Promise<void> {
		const model = this.#ports.model();
		const asker =
			target.agentId === undefined ? undefined : parseAgentId(target.agentId);
		const workspace =
			target.workspaceId !== undefined
				? model.workspace(parseWorkspaceId(target.workspaceId))
				: asker !== undefined
					? model.workspaceForAgent(asker)
					: undefined;
		if (
			(target.workspaceId !== undefined || asker !== undefined) &&
			workspace === undefined
		)
			throw target.workspaceId === undefined && asker !== undefined
				? new AgentNotOpen(asker)
				: new WorkspaceNotOpen(target.workspaceId ?? "?", {
						of: "このファイル",
					});
		const workspaceId =
			workspace?.id ??
			model.orchestratorWorkspaceId ??
			model.scratchWorkspaceId;
		// The folder it is opened from: the trust it opens under
		// (`fileInBrowser.ts`).
		const from =
			workspace ??
			(workspaceId === undefined ? undefined : model.workspace(workspaceId));
		await openFileInBrowser(
			path,
			where,
			workspace === undefined || isThisMachine(workspace.machine),
			{
				kindOf: localKindOf,
				folder:
					from !== undefined && from.location.kind === "local"
						? from.location.path
						: undefined,
				trusted: async (folder) =>
					(
						await this.#ports
							.folderTrust()
							.trustOf(localRuntime(), THIS_MACHINE, folder)
					).trusted,
				openExternal: (url) =>
					openOutside(url, "システムブラウザで開く (an HTML file)"),
				openInBuiltin: async (url, root) => {
					await this.showWorkspacePage(workspaceId, "browser", {
						focus: true,
						...(asker === undefined ? {} : { asker }),
					});
					await this.#ports.browsers().openFile(workspaceId, url, root);
				},
			},
		);
	}

	/**
	 * A tab of its own in the Workspace's terminal running `window.argv`
	 * (empty: the login shell), with the keyboard, and the terminal shown
	 * (an extension's command, an Agent's CLI by hand). The tab closes when
	 * the program ends. Answers its pane's id.
	 */
	async openTerminalTab(
		workspaceId: WorkspaceId,
		window: {
			readonly name: string;
			readonly argv: readonly string[];
			readonly cwd?: string;
			readonly env?: Readonly<Record<string, string>>;
		},
	): Promise<string> {
		const pane = await this.#ports.layout().newTab(workspaceId, {
			focus: true,
			what: {
				kind: "new",
				of: "terminal",
				terminal: {
					command: window.argv,
					...(window.cwd === undefined ? {} : { cwd: window.cwd }),
					...(window.env === undefined ? {} : { env: window.env }),
					keep: false,
					title: window.name,
				},
			},
			// A command DevHub was asked to run there is not the person's.
			laid: (made) => {
				if (window.argv.length > 0)
					this.#ports.panes().rights.markUsed(workspaceId, made);
			},
		});
		await this.showWorkspacePage(workspaceId, "terminal", { focus: true });
		return pane;
	}

	/**
	 * `DevHub: Open Container Terminal`: a tab of the Workspace's tree with
	 * a terminal in its container (the terminal kind's one creation rule,
	 * `PaneContext`), shown with the keyboard. The container is found (and
	 * started when it was stopped) before the terminal is made, so a
	 * container that is gone is said here, not by a tab that opens and
	 * closes. Refuses, in words, a Workspace without one.
	 */
	async openContainerTerminal(workspaceId: string): Promise<void> {
		const id = parseWorkspaceId(workspaceId);
		await this.#ports.layout().newTab(id, {
			focus: true,
			what: {
				kind: "new",
				of: "terminal",
				terminal: { command: [], keep: false, container: true },
			},
		});
		await this.showWorkspacePage(id, "terminal", { focus: true });
	}

	/**
	 * `terminal_scroll_mode` (`<D-q>[`): the focused terminal of the tab on
	 * screen enters its scrollback mode; said when the keyboard is not in a
	 * terminal.
	 */
	async terminalScrollMode(workspaceId: string): Promise<void> {
		const id = parseWorkspaceId(workspaceId);
		const focused = ((await this.#ports.layout().list(id)) ?? []).find(
			(one) => one.tabActive && one.active,
		);
		if (focused?.of !== "terminal") {
			// An answer to the key, not a failure.
			this.#ports.notices.report({
				summary: "さかのぼって読めるのは、ターミナルのペーンです。",
				level: "info",
			});
			return;
		}
		this.#ports.tell(
			TERMINAL_SURFACE_CALLS.onTerminalScrollMode,
			pageSurfaceKey(id, focused.page),
		);
	}
}
