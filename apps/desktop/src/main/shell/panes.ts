/**
 * The Workspaces' panes: every Workspace's tree (`pane/treeLayout.ts`), made
 * of the kinds of page there are, and the one service that acts on it
 * (`pane/paneService.ts`) for the `:` line, the key bindings, the tree's own
 * UI and `devhub --tell`. What the person's own line, key or press ends in is
 * here too: what is shown, what a lock refuses, where the keyboard goes.
 */

import { type MachineId } from "../../model/machineId.js";
import { reasonOf } from "../../model/failure.js";
import type { ClosedPageRecord } from "../../model/recentlyClosed.js";
import type { RecentlyClosed } from "./recentlyClosed.js";
import { dirname, join } from "node:path";
import { type Notices } from "./notices.js";
import {
	type WorkspaceId,
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
} from "../../model/ids.js";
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
import {
	held,
	allPanes,
	type WorkspaceLayout,
} from "../../model/layoutShape.js";
import { LockedRefusal, NothingThereRefusal } from "../../model/layoutTree.js";
import { shellIn, terminalPages } from "../pane/terminalPages.js";
import { TmuxPtyServer } from "../pty/tmux/tmuxPtyServer.js";
import { runtimeById } from "../runtime/registry.js";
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
import type { UserIntent } from "../../model/intents.js";
import { childEnvironmentMade } from "./loginEnvironment.js";
import type { Pushes } from "./pushes.js";
import { type PageIpc, answerCalls } from "../pageIpc.js";
import { PANE_CALLS } from "../../ipc/panes.js";
import type { ChordEffects } from "./keyboard.js";
import type { PaneCommandName } from "../../model/paneCommands.js";
import { WorkspaceNotOpen } from "../../model/notOpen.js";
import { STATE_FILES } from "../storage/recordFiles.js";

/** The person, at their own keyboard: the `:` line and their key bindings. */
export const PERSON: PaneCaller = { actor: { kind: "person" } };
/**
 * The person's own hand in the window: a key, a `:` line, a press on the
 * tree's UI. A close that would lose something asks them.
 */
export const PERSON_OWN: PaneCaller = { actor: { kind: "person" }, own: true };

export interface PanesPorts {
	/** The model as it is when asked. */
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
	readonly extensions: Pick<EnabledExtensions, "withPage">;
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
	/** What the person closed, for the way back (`recentlyClosed.ts`). */
	readonly recentlyClosed: Pick<RecentlyClosed, "rememberPages">;
	readonly terminalAccess: GrantStore<TerminalGrant>;
	/** The shell a terminal of the machine starts, by its path; undefined: only the machine knows. */
	readonly shellOf: (machine: MachineId) => string | undefined;
	/** `state.json`'s path: who opened which pane is kept beside it. */
	readonly statePath: string;
	/** The Workspaces an Agent can name. */
	readonly workspaces: PaneServicePorts["workspaces"];
	/** A folder an Agent names, as its machine's own. */
	readonly canonicalPath: PaneServicePorts["canonicalPath"];
	/** A Workspace's earlier sessions that can be gone on with (`agentPages.ts`). */
	readonly sessions: AgentPagesHost["sessions"];
	readonly dispatchOwn: (intent: UserIntent) => void;
	/** What waits for a pane of the Workspace hears the tree as it is now. */
	readonly endPaneWaits: (
		workspaceId: string,
		layout: WorkspaceLayout | undefined,
	) => void;
	readonly pushes: Pick<Pushes, "tell">;
}

/** Every Workspace's panes, and what acts on them. */
/** Every pane of the tree, those under another page too. */
function paneIds(layout: WorkspaceLayout | undefined): readonly string[] {
	return layout === undefined ? [] : held(layout).map((one) => one.id);
}

/** Whether a pane of the tree holds its Workspace's browser, on screen or under another page. */
function holdsBrowser(layout: WorkspaceLayout | undefined): boolean {
	return (
		layout !== undefined && held(layout).some((one) => one.of === "browser")
	);
}

export class Panes {
	readonly #ports: PanesPorts;
	#treeLayout: TreeLayout | undefined;
	#places: TerminalPlaces | undefined;
	#paneService: PaneService | undefined;

	constructor(ports: PanesPorts) {
		this.#ports = ports;
	}

	/** The commands carried out here (`chords.ts`): rows of the keys' table. */
	readonly commandActs = {
		"pane-words": ({ words }) => {
			this.runFromKey("pane", words);
		},
		"rename-tab": () => {
			this.renameTab();
		},
	} satisfies Partial<ChordEffects>;

	/** What each terminal is called (`pane/terminalNames.ts`). */
	readonly names = new TerminalNames((machine) => this.#ports.shellOf(machine));

	/** Where each terminal is, kept beside the state (`pane/terminalPlaces.ts`). */
	places(): TerminalPlaces {
		if (this.#places === undefined) {
			this.#places = new TerminalPlaces(
				join(dirname(this.#ports.statePath), STATE_FILES.terminalPlaces),
			);
			this.#ports.notices.fileSaid(this.#places.refused);
		}
		return this.#places;
	}

	/**
	 * Every Workspace's terminal layout (`pane/treeLayout.ts`): the tree in
	 * the app model, its panes the PTYs of the Workspace's machine.
	 */
	layout(): TreeLayout {
		if (this.#treeLayout !== undefined) return this.#treeLayout;
		const workspaceOf = (workspaceId: string) => {
			const workspace = this.#ports
				.model()
				.workspace(parseWorkspaceId(workspaceId));
			if (!workspace) throw new WorkspaceNotOpen(workspaceId);
			return workspace;
		};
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
						runtimeById(workspaceOf(workspaceId).machine),
					),
				);
			},
		});
		const host: TreeLayoutHost = {
			started: () => childEnvironmentMade(),
			layout: (workspaceId) =>
				this.#ports.model().terminalLayout(parseWorkspaceId(workspaceId)),
			opened: (workspaceId) =>
				this.#ports.model().workspace(parseWorkspaceId(workspaceId))?.opened !==
				false,
			setLayout: (workspaceId, layout, ended) => {
				const before = host.layout(workspaceId);
				this.#ports.dispatchOwn({
					type: "terminal_layout_set",
					workspaceId: parseWorkspaceId(workspaceId),
					layout,
					...(ended === undefined ? {} : { ended }),
				});
				this.#ports.endPaneWaits(workspaceId, layout);
				this.#ports.questions.panesLeft(
					workspaceId,
					paneIds(before),
					paneIds(layout),
				);
				if (holdsBrowser(before) && !holdsBrowser(layout))
					this.#ports.browsers().paneClosed(workspaceId);
			},
			ended: (workspaceId) =>
				this.#ports.model().terminalEnded(parseWorkspaceId(workspaceId)),
			setLabels: (workspaceId, labels, looks) => {
				this.#ports.dispatchOwn({
					type: "terminal_labels_set",
					workspaceId: parseWorkspaceId(workspaceId),
					labels,
					looks,
				});
			},
			notAnew: (failure) => {
				this.#ports.notices.sayFailure("ターミナルの開き直し")(failure);
			},
			// A result of what DevHub did to the panes, not a failure.
			tell: (message) => {
				this.#ports.notices.report({ summary: message, level: "info" });
			},
		};
		const agentsOf = agentPages({
			agents: (workspaceId) => {
				const model = this.#ports.model();
				const workspace = model.workspace(parseWorkspaceId(workspaceId));
				return (workspace?.agents ?? []).filter(
					(agent) =>
						agent.id !== model.orchestratorAgentId &&
						model.parentOf(agent.id) === undefined,
				);
			},
			stop: (page) => {
				const agentId = parseAgentId(page);
				// Its row's close may be running: that ends this place too.
				if (isClosing(this.#ports.model().agent(agentId))) return;
				this.#ports.dispatchOwn({
					type: "request_close_agent",
					agentId,
					force: true,
				});
			},
			askStop: (agentId) => {
				void this.#ports.closeQuestions.closeAgent(agentId);
			},
			profiles: (workspaceId) =>
				this.#ports.agentProfiles.offeredIn(
					this.#ports.model().workspace(parseWorkspaceId(workspaceId))
						?.location,
				),
			sessions: (workspaceId) => this.#ports.sessions(workspaceId),
			goTo: (session) => this.#ports.askedAgents().held(session) !== undefined,
			start: (workspaceId, start, place) =>
				this.#ports.askedAgents().start(workspaceId, start, place),
		});
		const pages = extensionPages({
			pages: () =>
				this.#ports.extensions.withPage.flatMap((extension) =>
					extension.manifest.page === undefined
						? []
						: [
								{
									id: extension.repository,
									label: extension.manifest.page.title,
								},
							],
				),
		});
		this.#treeLayout = new TreeLayout(host, [
			terminals,
			agentsOf,
			pages,
			groupPages(),
			editorPages({
				windows: (workspaceId) => this.#ports.editors().windows(workspaceId),
				open: (workspaceId, request) =>
					this.#ports.editors().openWindow(workspaceId, request),
				save: (workspaceId, windows) =>
					this.#ports.editors().saveWindows(workspaceId, windows),
				close: (workspaceId, windows, force) =>
					this.#ports.editors().closeWindows(workspaceId, windows, force),
			}),
			browserPages({
				tabPages: (workspaceId) => this.#ports.browsers().tabPages(workspaceId),
				newTab: (workspaceId, url) =>
					this.#ports.browsers().newTab(workspaceId, url),
				tabUrl: (workspaceId, tab) =>
					this.#ports.browsers().tabUrl(workspaceId, Number(tab)),
				closedPage: (workspaceId, tab) =>
					this.#ports.browsers().closedPage(workspaceId, Number(tab)),
			}),
		]);
		return this.#treeLayout;
	}

	/**
	 * `pane` and `term` (`main/pane/paneService.ts`): one service for the
	 * `:` line, key bindings and `devhub --tell`: the layout DevHub's tree
	 * (`pane/treeLayout.ts`), the programs through the machine's PTY server;
	 * who opened which pane kept beside the state.
	 */
	service(): PaneService {
		if (this.#paneService !== undefined) return this.#paneService;
		const runtimeOf = async (workspaceId: string) => {
			const workspace = this.#ports
				.model()
				.workspace(parseWorkspaceId(workspaceId));
			if (!workspace) throw new WorkspaceNotOpen(workspaceId);
			return this.#ports.services.terminals.runtimes.for(
				runtimeById(workspace.machine),
			);
		};
		const owners = paneOwnersFile(
			join(dirname(this.#ports.statePath), STATE_FILES.paneOwners),
		);
		this.#ports.notices.fileSaid(owners.refused);
		const service = new PaneService({
			layout: this.layout(),
			ptys: async (workspaceId) =>
				new TmuxPtyServer(await runtimeOf(workspaceId)),
			owners: new PaneOwners(owners),
			workspaces: () => this.#ports.workspaces(),
			canonicalPath: this.#ports.canonicalPath,
			viewedWorkspace: () => this.#ports.model().selectedWorkspaceId(),
			agentName: (agentId) => {
				return this.#ports.model().agents.find((one) => one.id === agentId)
					?.name;
			},
			agentIsOf: (agentId, caller) =>
				this.#ports
					.model()
					.agentIsOf(parseAgentId(agentId), parseAgentId(caller)),
			touched: (workspaceId, pane, agentId) => {
				this.#ports.dispatchOwn({
					type: "page_touched",
					workspaceId: parseWorkspaceId(workspaceId),
					of: pane.of,
					page: pane.page,
					agentId: parseAgentId(agentId),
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
				this.#ports.pagesShown.showWorkspacePage(
					parseWorkspaceId(workspaceId),
					page,
					{
						focus,
					},
				),
			closed: (workspaceId, pages) => {
				this.#ports.recentlyClosed.rememberPages(
					parseWorkspaceId(workspaceId),
					pages,
				);
			},
			questions: this.#ports.questions,
		});
		this.#paneService = service;
		return service;
	}

	/**
	 * Name the tab on screen in the viewed Workspace's panes (`rename_selection`
	 * there): the name asked, then the one `pane tab rename` line, which is
	 * also how it is said without a question.
	 */
	renameTab(): void {
		const act = this.#ports.questions.act();
		const workspaceId = this.#ports.model().selectedWorkspaceId();
		const layout =
			workspaceId === undefined
				? undefined
				: this.#ports.model().terminalLayout(workspaceId);
		const tab = layout?.tabs[layout.active];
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
	 * What a locked tab refuses a key or a press: no sentence, its lock
	 * mark in the strip is emphasised for a moment. Typed (`unspoken`
	 * false: a `:` line, an Ex command) the refusal stays the words, where
	 * they were typed.
	 */
	async lockMarked(unspoken: boolean, answer: Promise<unknown>): Promise<void> {
		try {
			await answer;
		} catch (failure: unknown) {
			if (!unspoken || !(failure instanceof LockedRefusal)) throw failure;
			this.#keyRefused("lock");
		}
	}

	/**
	 * A move by the person's own hand, a key's or the pointer's: the keys
	 * typed after it are for where it puts the keyboard, so they wait for
	 * that, or for its end (`heldKeys.ts`).
	 */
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

	/**
	 * A page the person closed, opened again with the keys (`RecentlyClosed`):
	 * a file, the file tree or a new shell in a tab of its own at `tab`; a web
	 * page as a link to it is (the tab that shows it, else a new one with the
	 * Back and Forward it had); an
	 * extension's page as its command shows it.
	 */
	async openAgain(
		workspaceId: WorkspaceId,
		page: ClosedPageRecord,
		tab: number | undefined,
	): Promise<void> {
		if (page.of === "browser")
			return this.#ports.browsers().openLink(workspaceId, page.url, page.trail);
		if (page.of === "page")
			return this.#ports.pagesShown.pageInPane(
				workspaceId,
				"page",
				page.page,
				true,
			);
		await this.layout().newTab(workspaceId, {
			focus: true,
			...(tab === undefined ? {} : { at: tab }),
			what:
				page.of === "terminal"
					? { kind: "new", of: "terminal", terminal: shellIn(page) }
					: {
							kind: "new",
							of: "editor",
							editor:
								page.path === undefined
									? { buffer: "files" }
									: { file: { path: page.path } },
						},
		});
	}

	/**
	 * A key found nothing to do: no notice, the edge of the pane with the
	 * keys is lit for a moment (docs/design-language.md, "A locked tab").
	 */
	nothingToDo(): void {
		this.#keyRefused("pane");
	}

	#keyRefused(at: "lock" | "pane"): void {
		this.#ports.pushes.tell(PANE_CALLS.onKeyRefused, at);
	}

	/** `pane …` or `term …` from a key, its words after the name. */
	runFromKey(name: PaneCommandName, words: readonly string[]): void {
		this.run(this.#moved(name, words, PERSON_OWN), true);
	}

	/**
	 * A `pane` / `term` line the person ran from the `:` line or a key:
	 * what was asked for is shown (`pane list`, `term capture`), a failure
	 * said, as any of DevHub's commands' are. That a change was made is
	 * not said: the person sees it on screen (`PaneAnswer.output`).
	 * `byKey`: a key asked, so a locked tab's refusal is its mark's
	 * (`lockMarked`), and that there is nothing for it the pane's edge's.
	 */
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
					// A key: the mark. Typed: the refusal's own sentence, which is no
					// failure of the command line's.
					if (byKey) this.#keyRefused(at);
					else
						this.#ports.notices.answer({
							summary: reasonOf(failure).shown,
							level: "info",
						});
					return;
				}
				this.#ports.notices.answerFailure(failure, "コマンドの実行");
			});
	}

	/**
	 * A change the person made to the panes (a key, a `:` line, a press on
	 * the tree's own UI) is a move like every chord that goes somewhere
	 * (`arrive`): the keyboard ends in the panes, out of the Sidebar too,
	 * also when the pane asked for had the tree's focus already. A line
	 * that only reads (`pane list`) moves nothing.
	 */
	async #inPanes(answer: Promise<PaneAnswer>): Promise<PaneAnswer> {
		const answered = await answer;
		if (!answered.output && this.#ports.keyboard.inSidebar)
			this.#ports.keyboard.placeOnSurface();
		return answered;
	}

	/** The browser's tabs changed: the panes that show them follow. */
	async browserTabsChanged(workspaceId: string): Promise<void> {
		const layout = this.#treeLayout;
		if (
			layout === undefined ||
			!allPanes(layout.current(workspaceId) ?? { tabs: [], active: 0 }).some(
				(one) => one.of === "browser",
			)
		)
			return;
		await layout
			.list(workspaceId)
			.then(
				() => undefined,
				this.#ports.notices.sayFailure("ブラウザのペーンの更新"),
			);
	}

	/** The Editor's windows changed: their panes follow. */
	editorWindowsChanged(workspaceId: string): void {
		void this.layout()
			.list(workspaceId)
			.catch(this.#ports.notices.sayFailure("エディタのペーンの更新"));
	}

	/**
	 * Answers `PANE_CALLS`: the terminal page (`shell/pane/PaneApp.tsx`), on
	 * screen at its area, and the person's pointer on its tabs, panes and
	 * borders.
	 */
	answer(ipc: Pick<PageIpc, "handle" | "on">): void {
		answerCalls(ipc, PANE_CALLS, {
			paneShown: (workspaceId, area) =>
				this.layout().shown(parseWorkspaceId(workspaceId), area),
			paneAct: async (workspaceId, words) => {
				const answer = this.#moved("pane", words, {
					...PERSON_OWN,
					workspaceId: parseWorkspaceId(workspaceId),
				});
				await this.lockMarked(true, this.#inPanes(answer));
			},
			paneDivide: (workspaceId, tab, path, sizes) =>
				this.layout().divide(parseWorkspaceId(workspaceId), tab, path, sizes),
		});
	}
}
