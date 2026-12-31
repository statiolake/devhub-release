/**
 * The Workspaces' panes: every Workspace's tree, made of the kinds of page
 * there are, the one service that acts on it, and what the person's own line,
 * key or press ends in: what is shown, what a lock refuses, where the keyboard
 * goes.
 */

import type { PtyId, WorkspaceId } from "../../model/ids.js";
import {
	onePage,
	pagesOfKind,
	type WorkspacePages,
} from "../../model/workspacePages.js";
import { type MachineId } from "../../model/machineId.js";
import { reasonOf } from "../../model/failure.js";
import type { ClosedPageRecord } from "../../model/recentlyClosed.js";
import type { RecentlyClosed } from "./recentlyClosed.js";
import { dirname, join } from "node:path";
import { type Notices, COMMAND_RUN } from "./notices.js";
import { isClosing } from "../../model/close.js";
import { shellWindow } from "./shellWindow.js";
import { typedAnswer, type Questions } from "../questions/questions.js";
import { PaneOwners, paneOwnersFile } from "../pane/owners.js";
import { TerminalNames } from "../pane/terminalNames.js";
import { TerminalPlaces } from "../pane/terminalPlaces.js";
import { PaneService, type PaneServicePorts } from "../pane/paneService.js";
import type { PaneAnswer, PaneCaller } from "../pane/paneCall.js";
import { type TreeLayoutHost, TreeLayout } from "../pane/treeLayout.js";
import { agentPages, type AgentPagesHost } from "../pane/agentPages.js";
import { extensionPages } from "../pane/extensionPages.js";
import { groupPages } from "../pane/groupPages.js";
import { browserPages } from "../pane/browserPages.js";
import { editorPages } from "../pane/editorPages.js";
import { held, paneIds, tabOnScreen } from "../../model/layoutShape.js";
import { LockedRefusal, NothingThereRefusal } from "../../model/layoutTree.js";
import { shellIn, terminalPages } from "../pane/terminalPages.js";
import { TmuxPtyServer } from "../pty/tmux/tmuxPtyServer.js";
import type { AppModel } from "../../model/appModel.js";
import type { LateServices } from "./lateServices.js";
import type { Containers } from "./workspaceContainers.js";
import type { AgentProfiles } from "./agentProfiles.js";
import type { AskedAgents } from "./askedAgent.js";
import type { CloseQuestions } from "./closeQuestions.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import type { PagesShown } from "./pagesShown.js";
import type { KeyboardPlace } from "./keyboardPlace.js";
import type { EditorHost } from "../editorHost/editorHost.js";
import type { BrowserHost } from "../browser/browserHost.js";
import type { GrantStore } from "../../model/grantStore.js";
import type { TerminalGrant } from "../../model/grants.js";
import { childEnvironmentMade } from "./loginEnvironment.js";
import type { Pushes } from "./pushes.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import { PANE_CALLS, type KeyRefusedAt } from "../../ipc/panes.js";
import type { ChordEffects } from "./keyboard.js";
import type { PaneCommandName } from "../../model/paneCommands.js";
import { STATE_FILES } from "../storage/recordFiles.js";
import { quitSignal } from "./lifecycle.js";
import { openWorkspace } from "./openNamed.js";
import { PanesWait } from "./panesWait.js";
import type { Operations } from "./operations.js";
import type { CliOpens } from "./cliOpens.js";

/** The person, at their own keyboard: the `:` line and their key bindings. */
export const PERSON: PaneCaller = { actor: { kind: "person" } };
/**
 * The person's own hand in the window: a key, a `:` line, a press on the tree's
 * UI.
 */
export const PERSON_OWN: PaneCaller = { actor: { kind: "person" }, own: true };

export interface PanesPorts {
	readonly model: () => AppModel;
	readonly services: Pick<LateServices, "terminals">;
	readonly containers: Pick<Containers, "containerShell">;
	readonly notices: Pick<
		Notices,
		"answer" | "answerFailure" | "fileSaid" | "report" | "sayFailure" | "stands"
	>;
	readonly questions: Questions;
	readonly keyboard: Pick<KeyboardPlace, "inSidebar" | "placeOnSurface">;
	readonly pagesShown: Pick<PagesShown, "pageInPane" | "showWorkspacePage">;
	readonly extensions: Pick<EnabledExtensions, "pages">;
	readonly agentProfiles: Pick<AgentProfiles, "offeredIn">;
	readonly askedAgents: () => Pick<AskedAgents, "held" | "start">;
	readonly closeQuestions: Pick<CloseQuestions, "closeAgent">;
	readonly editors: () => Pick<
		EditorHost,
		"closeWindows" | "openWindow" | "saveWindows" | "windows"
	>;
	readonly browsers: () => Pick<
		BrowserHost,
		"closedPage" | "newTab" | "openLink" | "paneClosed" | "tabPages" | "tabUrl"
	>;
	readonly recentlyClosed: Pick<RecentlyClosed, "rememberPages">;
	readonly terminalAccess: GrantStore<TerminalGrant, PtyId>;
	/** The shell a terminal of the machine starts, by its path; undefined: only the machine knows. */
	readonly shellOf: (machine: MachineId) => string | undefined;
	/** `state.json`'s path: the panes' own files are kept beside it. */
	readonly statePath: string;
	readonly workspaces: PaneServicePorts["workspaces"];
	readonly canonicalPath: PaneServicePorts["canonicalPath"];
	readonly sessions: AgentPagesHost["sessions"];
	readonly dispatchOwn: Operations["dispatchOwn"];
	readonly endPageWaits: CliOpens["endPageWaits"];
	readonly pushes: Pick<Pushes, "tell">;
}

function holdsBrowser(pages: WorkspacePages): boolean {
	const shown = new Set(held(pages.layout));
	return pagesOfKind(pages, "browser").some(({ id }) => shown.has(id));
}

export class Panes {
	readonly #ports: PanesPorts;
	#treeLayout: TreeLayout | undefined;
	#places: TerminalPlaces | undefined;
	#paneService: PaneService | undefined;

	constructor(ports: PanesPorts) {
		this.#ports = ports;
	}

	readonly commandActs = {
		"pane-words": ({ words }) => {
			this.runFromKey("pane", words);
		},
		"rename-tab": () => {
			this.renameTab();
		},
	} satisfies Partial<ChordEffects>;

	readonly names = new TerminalNames((machine) => this.#ports.shellOf(machine));

	places(): TerminalPlaces {
		if (this.#places === undefined) {
			this.#places = new TerminalPlaces(
				join(dirname(this.#ports.statePath), STATE_FILES.terminalPlaces),
			);
			this.#ports.notices.fileSaid(this.#places.refused);
		}
		return this.#places;
	}

	layout(): TreeLayout {
		if (this.#treeLayout !== undefined) return this.#treeLayout;
		const workspaceOf = (workspaceId: WorkspaceId) =>
			openWorkspace(this.#ports.model(), workspaceId);
		const terminals = terminalPages({
			places: this.places(),
			names: this.names,
			machine: (workspaceId) => workspaceOf(workspaceId).machine,
			root: (workspaceId) => workspaceOf(workspaceId).root,
			containerShell: (workspaceId, folder) =>
				this.#ports.containers.containerShell(workspaceId, folder),
			watch: (workspaceId) => {
				const machine = workspaceOf(workspaceId).machine;
				this.#ports.services.terminals.machines
					.watch(machine)
					.catch(this.#ports.notices.sayFailure("ターミナルの状態の監視"));
			},
			ptys: async (workspaceId) => {
				return new TmuxPtyServer(
					await this.#ports.services.terminals.runtimes.for(
						workspaceOf(workspaceId).machine,
					),
				);
			},
		});
		const host: TreeLayoutHost = {
			started: () => childEnvironmentMade(),
			pages: (workspaceId) => this.#ports.model().pages(workspaceId),
			opened: (workspaceId) =>
				this.#ports.model().workspace(workspaceId)?.opened !== false,
			setPages: (workspaceId, pages, ended) => {
				const before = host.pages(workspaceId);
				const { layout } = pages;
				this.#ports.dispatchOwn({
					kind: "pages_set",
					workspaceId,
					pages,
					...(ended === undefined ? {} : { ended }),
				});
				this.#ports.endPageWaits(workspaceId, layout);
				this.#ports.questions.panesLeft(
					workspaceId,
					paneIds(before.layout),
					paneIds(layout),
				);
				if (holdsBrowser(before) && !holdsBrowser(pages))
					this.#ports.browsers().paneClosed(workspaceId);
			},
			faces: (workspaceId) => this.#ports.model().faces(workspaceId),
			setFaces: (workspaceId, faces) => {
				this.#ports.dispatchOwn({
					kind: "page_faces_set",
					workspaceId,
					faces,
				});
			},
			takenIn: (workspaceId, page) => {
				this.service().rights.markUsed(workspaceId, page.id);
			},
			notAnew: (failure) => {
				this.#ports.notices.sayFailure("ターミナルの開き直し")(failure);
			},
			tell: (message) => {
				this.#ports.notices.report({ summary: message, level: "info" });
			},
		};
		const agentsOf = agentPages({
			agent: (agentId) => this.#ports.model().agent(agentId),
			pages: host.pages,
			stop: (agentId) => {
				// Its row's close may be running: that ends this place too.
				if (isClosing(this.#ports.model().agent(agentId))) return;
				this.#ports.dispatchOwn({
					kind: "request_close_agent",
					agentId,
					force: true,
				});
			},
			askStop: (agentId) => {
				void this.#ports.closeQuestions.closeAgent(agentId);
			},
			profiles: (workspaceId) =>
				this.#ports.agentProfiles.offeredIn(
					this.#ports.model().workspace(workspaceId)?.location,
				),
			sessions: (workspaceId) => this.#ports.sessions(workspaceId),
			goTo: (sessionId) =>
				this.#ports.askedAgents().held(sessionId) !== undefined,
			start: (workspaceId, start, place) =>
				this.#ports.askedAgents().start(workspaceId, start, place),
		});
		const pages = extensionPages({
			pages: () => this.#ports.extensions.pages,
		});
		this.#treeLayout = new TreeLayout(host, [
			terminals,
			agentsOf,
			pages,
			groupPages(),
			editorPages({
				windows: (workspaceId) => this.#ports.editors().windows(workspaceId),
				open: (workspaceId, pageId, request) =>
					this.#ports.editors().openWindow(workspaceId, pageId, request),
				save: (workspaceId, windowIds) =>
					this.#ports.editors().saveWindows(workspaceId, windowIds),
				close: (workspaceId, windowIds, force) =>
					this.#ports.editors().closeWindows(workspaceId, windowIds, force),
			}),
			browserPages({
				tabPages: (workspaceId) => this.#ports.browsers().tabPages(workspaceId),
				newTab: (workspaceId, pageId, url) =>
					this.#ports.browsers().newTab(workspaceId, pageId, url),
				tabUrl: (workspaceId, tabId) =>
					this.#ports.browsers().tabUrl(workspaceId, tabId),
				closedPage: (workspaceId, tabId) =>
					this.#ports.browsers().closedPage(workspaceId, tabId),
			}),
		]);
		return this.#treeLayout;
	}

	service(): PaneService {
		if (this.#paneService !== undefined) return this.#paneService;
		const runtimeOf = async (workspaceId: WorkspaceId) => {
			const workspace = openWorkspace(this.#ports.model(), workspaceId);
			return this.#ports.services.terminals.runtimes.for(workspace.machine);
		};
		const file = paneOwnersFile(
			join(dirname(this.#ports.statePath), STATE_FILES.paneOwners),
		);
		this.#ports.notices.fileSaid(file.refused);
		const owners = new PaneOwners(file);
		if (file.refused !== undefined) {
			for (const { id } of this.#ports.model().workspaces)
				owners.unread(
					id,
					pagesOfKind(this.#ports.model().pages(id), "terminal").map(
						(page) => page.id,
					),
				);
		}
		const service = new PaneService({
			layout: this.layout(),
			ptys: async (workspaceId) =>
				new TmuxPtyServer(await runtimeOf(workspaceId)),
			owners,
			workspaces: () => this.#ports.workspaces(),
			canonicalPath: this.#ports.canonicalPath,
			viewedWorkspace: () => this.#ports.model().selectedWorkspaceId(),
			agentName: (agentId) => this.#ports.model().agent(agentId)?.name,
			agentIsOf: (agentId, caller) =>
				this.#ports.model().agentIsOf(agentId, caller),
			touched: (workspaceId, pane, agentId) => {
				this.#ports.dispatchOwn({
					kind: "page_touched",
					workspaceId,
					pageId: pane.page.id,
					agentId,
				});
			},
			terminalAccess: this.#ports.terminalAccess,
			anomaly: (message) => {
				console.log(`[devhub] ${message}`);
				this.#ports.notices.stands("pane-caller", message, {
					summary: "ペーンを操作したエージェントを特定できませんでした。",
				});
			},
			showPage: (workspaceId, page, focus) =>
				this.#ports.pagesShown.showWorkspacePage(workspaceId, page, {
					focus,
				}),
			free: this.free,
			closed: (workspaceId, pages) => {
				this.#ports.recentlyClosed.rememberPages(workspaceId, pages);
			},
			questions: this.#ports.questions,
		});
		this.#paneService = service;
		return service;
	}

	renameTab(): void {
		const act = this.#ports.questions.act();
		const workspaceId = this.#ports.model().selectedWorkspaceId();
		const layout =
			workspaceId === undefined
				? undefined
				: this.#ports.model().pages(workspaceId).layout;
		const tab = tabOnScreen(layout);
		if (tab === undefined) return;
		void this.#ports.questions
			.ask({
				act,
				title: "タブの名前",
				question: "タブ名を変更\n空にすると、ペーンの名前に戻ります。",
				rows: [],
				input: { default: tab.name ?? "" },
			})
			.then((answer) => {
				const name = typedAnswer(answer);
				if (name === undefined) return;
				this.run(
					this.service().runWords(
						"pane",
						["tab", "rename", "--", name.trim()],
						PERSON,
					),
				);
			});
	}

	/**
	 * `unspoken`: a key or a press asked, and the tab's lock mark answers it in
	 * place of words.
	 */
	async lockMarked(unspoken: boolean, answer: Promise<unknown>): Promise<void> {
		try {
			await answer;
		} catch (failure: unknown) {
			if (!unspoken || !(failure instanceof LockedRefusal)) throw failure;
			this.#keyRefused("lock");
		}
	}

	#moved(
		name: PaneCommandName,
		words: readonly string[],
		caller: PaneCaller,
	): Promise<PaneAnswer> {
		const ended = shellWindow().keyCommandBegan();
		const answer = this.service().runWords(name, words, caller);
		void answer.then(ended, ended);
		return answer;
	}

	async openAgain(
		workspaceId: WorkspaceId,
		page: ClosedPageRecord,
		tab: number | undefined,
	): Promise<void> {
		if (page.kind === "browser")
			return this.#ports.browsers().openLink(workspaceId, page.url, page.trail);
		if (page.kind === "extension")
			return this.#ports.pagesShown.pageInPane(
				workspaceId,
				onePage(this.#ports.model().pages(workspaceId), page),
				true,
			);
		await this.layout().newTab(workspaceId, {
			focus: true,
			...(tab === undefined ? {} : { at: tab }),
			what:
				page.kind === "terminal"
					? {
							kind: "new",
							start: { kind: "terminal", terminal: shellIn(page) },
						}
					: {
							kind: "new",
							start: {
								kind: "editor",
								editor:
									page.path === undefined
										? { on: { kind: "files" } }
										: { on: { kind: "file", path: page.path } },
							},
						},
		});
	}

	nothingToDo(): void {
		this.#keyRefused("pane");
	}

	#keyRefused(at: KeyRefusedAt): void {
		this.#ports.pushes.tell(PANE_CALLS.onKeyRefused, at);
	}

	readonly free: PaneServicePorts["free"] = (workspaceId, act, asker) =>
		new PanesWait(
			{
				model: this.#ports.model,
				layout: () => this.layout(),
				questions: this.#ports.questions,
				quit: quitSignal,
			},
			act,
			asker,
		).free(workspaceId);

	runFromKey(name: PaneCommandName, words: readonly string[]): void {
		this.run(this.#moved(name, words, PERSON_OWN), true);
	}

	/** A `pane` / `term` line the person ran from the `:` line, or (`byKey`) a key. */
	run(answer: Promise<PaneAnswer>, byKey = false): void {
		this.#inPanes(answer)
			.then(({ message, output }) => {
				if (output)
					this.#ports.notices.answer({ summary: message, level: "info" });
			})
			.catch((failure: unknown) => {
				const at =
					failure instanceof LockedRefusal
						? "lock"
						: failure instanceof NothingThereRefusal
							? "pane"
							: undefined;
				if (at !== undefined) {
					// Typed: the refusal's own sentence, which is no failure of the command
					// line's.
					if (byKey) this.#keyRefused(at);
					else
						this.#ports.notices.answer({
							summary: reasonOf(failure).shown,
							level: "info",
						});
					return;
				}
				this.#ports.notices.answerFailure(failure, COMMAND_RUN);
			});
	}

	/**
	 * A change is a move like every chord's that goes somewhere (`arrive`): the
	 * keyboard ends in the panes, also when the pane asked for had the tree's
	 * focus already.
	 */
	async #inPanes(answer: Promise<PaneAnswer>): Promise<PaneAnswer> {
		const answered = await answer;
		if (!answered.output && this.#ports.keyboard.inSidebar)
			this.#ports.keyboard.placeOnSurface();
		return answered;
	}

	async browserTabsChanged(workspaceId: WorkspaceId): Promise<void> {
		const layout = this.#treeLayout;
		if (layout === undefined || !holdsBrowser(layout.pages(workspaceId)))
			return;
		await layout
			.list(workspaceId)
			.then(
				() => undefined,
				this.#ports.notices.sayFailure("ブラウザのペーンの更新"),
			);
	}

	editorWindowsChanged(workspaceId: WorkspaceId): void {
		void this.layout()
			.list(workspaceId)
			.catch(this.#ports.notices.sayFailure("エディタのペーンの更新"));
	}

	answer(ipc: PageAnswers): void {
		answerCalls(ipc, PANE_CALLS, {
			paneShown: (workspaceId, area) => this.layout().shown(workspaceId, area),
			paneAct: async (workspaceId, words) => {
				const answer = this.#moved("pane", words, {
					...PERSON_OWN,
					workspaceId,
				});
				await this.lockMarked(true, this.#inPanes(answer));
			},
			paneDivide: (workspaceId, splitId, sizes) =>
				this.layout().divide(workspaceId, splitId, sizes),
		});
	}
}
