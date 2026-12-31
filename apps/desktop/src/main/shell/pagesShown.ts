/**
 * What is shown in a Workspace, and where: its pages, and the link, the file or
 * the command's terminal opened for the person.
 */

import { type NewTerminal, isFocused, paneOfAgent } from "../pane/ports.js";
import type { AgentId, PageId, PaneId, WorkspaceId } from "../../model/ids.js";
import type { WorkspaceRepositories } from "../../model/workspaceRepository.js";
import { shellIn } from "../pane/terminalPages.js";
import { isThisMachine, rootHere } from "../../model/machineId.js";
import type { LinkTarget } from "../../ipc/links.js";
import { pageSurfaceKey } from "../../ipc/terminal.js";
import { TERMINAL_SURFACE_CALLS } from "../../ipc/terminalSurface.js";
import type { AppModel } from "../../model/appModel.js";
import { sameContext } from "../../model/navigationContext.js";
import {
	BROWSER_OPENER_LABELS,
	type BrowserOpener,
} from "../../model/fileOpeners.js";
import { goTo, type NavigationReason } from "../../model/intents.js";
import {
	allPanes,
	focusedOf,
	focusedPane,
	panesOfTab,
	tabWith,
} from "../../model/layoutShape.js";
import { isPageOf, type Page } from "../../model/page.js";
import { type ExtensionKey } from "../../model/extensionKey.js";
import { newPage, onePage, pageOf } from "../../model/workspacePages.js";
import { AgentNotOpen, WorkspaceNotOpen } from "../../model/notOpen.js";
import { Refusal } from "../../model/refusal.js";
import type { FolderTrust } from "../trust/folderTrust.js";
import type { BrowserHost } from "../browser/browserHost.js";
import { NO_GROUP_ON_THE_ORCHESTRATORS_ROW } from "../group/groupService.js";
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
import type { Operations } from "./operations.js";
import type { Pushes } from "./pushes.js";

export interface PagesShownPorts {
	readonly model: () => AppModel;
	readonly notices: Notices;
	readonly keyboard: KeyboardPlace;
	readonly extensions: EnabledExtensions;
	readonly browsers: () => BrowserHost;
	readonly folderTrust: () => FolderTrust;
	readonly layout: () => TreeLayout;
	readonly panes: () => PaneService;
	readonly repositories: () => WorkspaceRepositories;
	readonly dispatch: Operations["dispatch"];
	readonly tell: Pushes["tell"];
}

export type NewTerminalTab = Pick<NewTerminal, "command" | "cwd" | "env"> &
	Required<Pick<NewTerminal, "title">>;

export class PagesShown {
	readonly #ports: PagesShownPorts;

	constructor(ports: PagesShownPorts) {
		this.#ports = ports;
	}

	readonly commandActs = {
		// Shown again by 「再試行」: showing it twice is showing it once.
		"show-workspace-page": (asked) => {
			this.showWorkspacePage(asked.workspaceId, asked.page, {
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
	 * Show one of `workspaceId`'s pages with the Workspace selected, its browser
	 * at the tab in front (a new one when it has none). Every way a page is shown
	 * for the person comes here: a file opened, a chord, `pane show`.
	 */
	async showWorkspacePage(
		workspaceId: WorkspaceId,
		page: WorkspacePage,
		options: {
			readonly focus: boolean;
			readonly asker?: AgentId;
			readonly reason?: NavigationReason;
		},
	): Promise<void> {
		const model = this.#ports.model();
		if (page === "editor") {
			await this.#editorWindowShown(
				workspaceId,
				options.focus,
				options.asker === undefined,
			);
			if (options.focus) await this.keysTo(workspaceId);
			return;
		}
		if (page === "browser") {
			const browsers = this.#ports.browsers();
			const front = browsers.frontTab(workspaceId);
			const shown: Page =
				front === undefined
					? newPage({ kind: "browser" })
					: { id: front, content: { kind: "browser" } };
			if (front === undefined) await browsers.newTab(workspaceId, shown.id);
			await this.pageInPane(workspaceId, shown, options.focus);
			return;
		}
		if (page === "group") {
			// The row's own menu has no such entry, but the command reaches here.
			if (workspaceId === model.orchestratorWorkspaceId)
				throw new Refusal(NO_GROUP_ON_THE_ORCHESTRATORS_ROW);
			await this.pageInPane(
				workspaceId,
				onePage(model.pages(workspaceId), { kind: "group" }),
				options.focus,
				true,
			);
			return;
		}
		if (options.focus && model.selectedWorkspaceId() !== workspaceId)
			await this.#ports.dispatch({
				kind: "select_context",
				context: { kind: "workspace", workspaceId },
				...(options.reason === undefined ? {} : { reason: options.reason }),
			});
		if (options.focus) this.#ports.keyboard.placeOnSurface();
	}

	/**
	 * Answers what puts the tree, the place and the keyboard back as they were,
	 * unless the person has gone somewhere else since.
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
			pages: tree.pages(workspaceId),
			inSidebar: keyboard.inSidebar,
		};
		await this.showWorkspacePage(workspaceId, page, { focus: true });
		const shown = {
			context: this.#ports.model().selection.context,
			pages: tree.pages(workspaceId),
		};
		return async () => {
			const stayed =
				sameContext(this.#ports.model().selection.context, shown.context) &&
				focusedOf(tree.pages(workspaceId).layout) ===
					focusedOf(shown.pages.layout);
			await tree.putBack(workspaceId, shown.pages, was.pages);
			if (!stayed) return;
			if (!sameContext(this.#ports.model().selection.context, was.context))
				await this.#ports.dispatch({
					kind: "select_context",
					context: was.context,
				});
			if (was.inSidebar) keyboard.placeInSidebar();
			else keyboard.placeOnSurface();
		};
	}

	async pageInPane(
		workspaceId: WorkspaceId,
		page: Page,
		focus: boolean,
		ownTab?: true,
	): Promise<void> {
		await this.#ports.layout().show(workspaceId, page, {
			focus,
			...(ownTab === undefined ? {} : { ownTab }),
		});
		if (focus) await this.keysTo(workspaceId);
	}

	/**
	 * The keys are placed by main for every page, also when its pane had them
	 * already, so that they leave wherever in the pane they were (a browser's
	 * toolbar, whose Back was pressed) for the page.
	 */
	async keysTo(workspaceId: WorkspaceId): Promise<void> {
		if (this.#ports.model().selectedWorkspaceId() !== workspaceId)
			await this.#ports.dispatch(goTo({ kind: "workspace", workspaceId }));
		this.#ports.keyboard.placeOnSurface();
	}

	async #editorWindowShown(
		workspaceId: WorkspaceId,
		focus: boolean,
		/** The person's own press (a link), not an Agent's asking: `orOver`. */
		over = false,
	): Promise<void> {
		const tree = this.#ports.layout();
		await tree.settled(workspaceId);
		const pages = tree.pages(workspaceId);
		const keyed = focusedPane(pages.layout);
		const shown = [...(keyed ? [keyed] : []), ...allPanes(pages.layout)]
			.map(({ pageId }) => pageOf(pages, pageId))
			.find((page) => isPageOf(page, "editor"));
		if (shown !== undefined) {
			await tree.show(workspaceId, shown, {
				focus,
			});
			return;
		}
		const beside = keyed?.id;
		const what = {
			kind: "new",
			start: { kind: "editor", editor: {} },
		} as const;
		if (beside === undefined) await tree.newTab(workspaceId, { focus, what });
		else
			await tree.split(workspaceId, beside, "right", {
				focus,
				what,
				...(over ? { orOver: true } : {}),
			});
	}

	showPage(workspaceId: WorkspaceId, repository: ExtensionKey): void {
		if (this.#ports.extensions.pointToSettings(repository)) return;
		this.pageShown(workspaceId, repository).catch(
			this.#ports.notices.sayFailure("拡張機能のページの表示", {
				retry: () => {
					this.showPage(workspaceId, repository);
				},
			}),
		);
	}

	/** An extension's `pages.show` too. */
	async pageShown(
		workspaceId: WorkspaceId,
		repository: ExtensionKey,
	): Promise<void> {
		if (
			!this.#ports.extensions.pages.some((one) => one.repository === repository)
		) {
			throw new Refusal(
				`${repository} には表示するページがありません (入っていないか、オフか、ページがありません)`,
			);
		}
		await this.pageInPane(
			workspaceId,
			onePage(this.#ports.model().pages(workspaceId), {
				kind: "extension",
				extension: repository,
			}),
			true,
		);
	}

	/**
	 * An Agent's browser tab beside its pane (`docs/browser.md`, "Where an Agent's
	 * browsing is seen").
	 */
	async browserShownBeside(
		workspaceId: WorkspaceId,
		tabId: PageId,
		agentId: AgentId,
	): Promise<void> {
		const tree = this.#ports.layout();
		const paneId = await paneOfAgent(tree, workspaceId, agentId);
		const pages = this.#ports.model().pages(workspaceId);
		if (paneId === undefined || pages.layout === undefined) return;
		const around = tabWith(pages.layout, paneId);
		if (
			around === undefined ||
			panesOfTab(around).some(({ pageId }) =>
				isPageOf(pageOf(pages, pageId), "browser"),
			)
		)
			return;
		await tree.split(workspaceId, paneId, "right", {
			focus: false,
			what: {
				kind: "existing",
				page: { id: tabId, content: { kind: "browser" } },
			},
		});
	}

	/**
	 * A link clicked anywhere in DevHub (`docs/browser.md`, "Links in DevHub open
	 * here").
	 */
	async openLink(
		url: string,
		target: LinkTarget | undefined,
		where: BrowserOpener = "builtin",
	): Promise<void> {
		const link = outsideLink(url);
		if (link.kind === "refused") throw new Refusal(link.reason);
		if (where === "system") {
			if (link.kind !== "web") throw new Refusal(notAWebPage(url));
			await openOutside(url, `${BROWSER_OPENER_LABELS.system} (a link)`);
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
		if (link.kind === "ask")
			await browsers.questions.askExternal(workspaceId, url);
		else await browsers.openLink(workspaceId, url);
	}

	/** No page waits for the link, so what became of it is said here. */
	linkLetGo(url: string): Promise<void> {
		return this.openLink(url, undefined).catch((failure: unknown) => {
			this.#ports.notices.answerFailure(
				failure,
				`${quotedUrl(url)} を開く処理`,
				{ retry: () => this.linkLetGo(url) },
			);
		});
	}

	async openFileInBrowser(
		path: string,
		where: BrowserOpener,
		target: LinkTarget,
	): Promise<void> {
		const model = this.#ports.model();
		const asker = target.agentId;
		const workspace =
			target.workspaceId !== undefined
				? model.workspace(target.workspaceId)
				: asker !== undefined
					? model.workspaceForAgent(asker)
					: undefined;
		if (
			(target.workspaceId !== undefined || asker !== undefined) &&
			workspace === undefined
		)
			throw target.workspaceId === undefined && asker !== undefined
				? new AgentNotOpen(asker)
				: new WorkspaceNotOpen(target.workspaceId, {
						of: "このファイル",
					});
		const workspaceId =
			workspace?.id ??
			model.orchestratorWorkspaceId ??
			model.scratchWorkspaceId;
		// The folder whose trust the file opens under.
		const from =
			workspace ??
			(workspaceId === undefined ? undefined : model.workspace(workspaceId));
		await openFileInBrowser(
			path,
			where,
			workspace === undefined || isThisMachine(workspace.machine),
			{
				kindOf: localKindOf,
				folder: rootHere(from),
				trusted: async (folder) =>
					(await this.#ports.folderTrust().trustOf(localRuntime(), folder))
						.trusted,
				openExternal: (url) =>
					openOutside(url, `${BROWSER_OPENER_LABELS.system} (an HTML file)`),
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
	 * For a command (an extension's, an Agent's CLI by hand; empty: the login
	 * shell). Answers its pane's id.
	 */
	async openTerminalTab(
		workspaceId: WorkspaceId,
		window: NewTerminalTab,
	): Promise<PaneId> {
		const paneId = await this.#ports.layout().newTab(workspaceId, {
			focus: true,
			what: {
				kind: "new",
				start: { kind: "terminal", terminal: { ...window, keep: false } },
			},
			laid: (made) => {
				this.#ports
					.panes()
					.rights.startedWith(workspaceId, made.id, window.command);
			},
		});
		await this.showWorkspacePage(workspaceId, "terminal", { focus: true });
		return paneId;
	}

	/**
	 * `DevHub: Open Container Terminal`. A container that is gone is said here,
	 * not by a tab that opens and closes: it is found, and started when it was
	 * stopped, before the terminal is made.
	 */
	async openContainerTerminal(workspaceId: WorkspaceId): Promise<void> {
		await this.#ports.layout().newTab(workspaceId, {
			focus: true,
			what: {
				kind: "new",
				start: { kind: "terminal", terminal: shellIn({ container: true }) },
			},
		});
		await this.showWorkspacePage(workspaceId, "terminal", { focus: true });
	}

	async terminalScrollMode(workspaceId: WorkspaceId): Promise<void> {
		const focused = ((await this.#ports.layout().list(workspaceId)) ?? []).find(
			isFocused,
		);
		if (focused === undefined || !isPageOf(focused.page, "terminal")) {
			this.#ports.notices.report({
				summary: "さかのぼって読めるのは、ターミナルのペーンです。",
				level: "info",
			});
			return;
		}
		this.#ports.tell(
			TERMINAL_SURFACE_CALLS.onTerminalScrollMode,
			pageSurfaceKey(focused.page.id),
		);
	}
}
