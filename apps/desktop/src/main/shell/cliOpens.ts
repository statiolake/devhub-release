/**
 * What `devhub` opens: a folder, a file, an empty Editor, over the terminal it
 * was typed in or in the Workspace the rule names; the commands that wait for
 * what they opened to be closed; and the links of a terminal's output.
 *
 * Which Workspace a file lands in is `cli/route.ts`'s rule. `openRouted`
 * carries its answer out for whoever asked it, and `handToEditor` is the one
 * place a file is given to an Editor: a link of a conversation, one of a page
 * and an extension's `editor.open` end in them too.
 */

import { locationWords } from "../../model/amounts.js";
import type { SourceLocation } from "../../model/configError.js";
import type { FilePlace } from "../../model/editorFileAt.js";
import type { PaneOfWorkspace, PageId } from "../../model/pageId.js";
import {
	paneOfAgent,
	type PageEntry,
	type PaneProgram,
} from "../pane/ports.js";
import type { PagesShown } from "./pagesShown.js";
import {
	type WorkspaceRepositories,
	repositoryOf,
} from "../../model/workspaceRepository.js";
import type { NewEditorWindow, EditorOpenWire } from "../../ipc/editor.js";
import { type MachineId } from "../../model/machineId.js";
import { requestedOnMachine } from "../../model/location.js";
import { openWorkspaceAt } from "./openNamed.js";
import type { Notices } from "./notices.js";
import {
	TERMINAL_SURFACE_CALLS,
	type TerminalLinkWire,
} from "../../ipc/terminalSurface.js";
import type { LinkTarget } from "../../ipc/links.js";
import { canonicalise, type ResolvedPath } from "../cli/canonical.js";
import { resolvePathCandidates } from "../agent/conversation/pathLinks.js";
import { WaitSelectionReturns } from "../cli/waitReturn.js";
import { checkOrigin } from "../cli/originOnRoad.js";
import type {
	ControlActivateRequest,
	ControlOpenRequest,
	OpenAnswer,
} from "../cli/protocol.js";
import {
	askingAgent,
	routeOpen,
	type OpenDestination,
	type OpenReason,
} from "../cli/route.js";
import { type AgentId, type WorkspaceId } from "../../model/ids.js";
import type { Workspace } from "../../model/workspace.js";
import {
	requestedLocation,
	type RequestedWorkspaceLocation,
	type NavigationReason,
} from "../../model/intents.js";
import type { NavigationSelection } from "../../model/appModel.js";
import { fileNotFound } from "../../model/failure.js";
import { printedLink } from "../../model/outsideLinks.js";
import type { WorkspaceLayout } from "../../model/layoutShape.js";
import { linkTargetOfSurface, pageOfSurface } from "../../ipc/terminal.js";
import { endWait, type PaneWait, PaneWaits } from "../pane/paneWaits.js";
import { runtimeById } from "../runtime/registry.js";
import type { EditorHost } from "../editorHost/editorHost.js";
import type { TreeLayout } from "../pane/treeLayout.js";
import { knownRepositories } from "../../model/issueReferences.js";
import { Refusal } from "../../model/refusal.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import type { AskingCommand } from "../cli/controlServer.js";
import { PanesWait, type PanesWaitPorts } from "./panesWait.js";
import type { Operations } from "./operations.js";
import type { LinkedFiles } from "./linkedFiles.js";
import type { OrchestratorHome } from "./orchestratorHome.js";

const WAIT_OVER = "待ちが終わりました。";

const CLOSING_GOES_BACK =
	"をこのターミナルの上に開きました。閉じるとターミナルに戻ります。";

export interface CliOpensPorts extends Omit<PanesWaitPorts, "layout"> {
	readonly notices: Notices;
	/** Every Workspace's tree of panes. */
	readonly layout: () => Pick<
		TreeLayout,
		"busy" | "has" | "holder" | "push" | "settled"
	>;
	/** Whether the person trusts the Workspace's folder. */
	readonly trusted: (workspace: Workspace) => Promise<boolean>;
	/** The Editors; undefined before they run. */
	readonly editors: () => Pick<EditorHost, "open">;
	/** An intent, answered once everything it started has ended. */
	readonly dispatch: Operations["dispatch"];
	/** Put DevHub in front of whatever the person was looking at. */
	readonly bringToFront: () => void;
	/** A folder opened as the person's, and selected. */
	readonly openFolder: (
		location: RequestedWorkspaceLocation,
	) => Promise<unknown>;
	/** A web page or another scheme's link, opened as one clicked in `target`. */
	readonly openLink: (
		url: string,
		target: LinkTarget | undefined,
	) => Promise<void>;
	/** A file link of an Agent's, opened as one of its conversation. */
	readonly openFromConversation: LinkedFiles["openFromConversation"];
	/** A linked file looked at on its machine: there or not. */
	readonly checkLinked: LinkedFiles["checkLinked"];
	/** Where a relative path of an Agent's words is looked for, in order. */
	readonly conversationFolders: LinkedFiles["conversationFolders"];
	readonly agentMachine: LinkedFiles["agentMachine"];
	readonly isOrchestratorAgent: OrchestratorHome["isOrchestratorAgent"];
	/** Show a Workspace's Editor, at its pane, for the person. */
	readonly showWorkspacePage: PagesShown["showWorkspacePage"];
}

/** Whose surface a terminal's key names (`CliOpens.terminalSurface`). */
interface TerminalSurface {
	readonly workspace: Workspace;
	readonly machine: MachineId;
	readonly pane: PageId | undefined;
	readonly cwd: string | undefined;
	readonly agentId?: AgentId;
}

/** What `devhub` opens, and the one way a file is put in an Editor. */
export class CliOpens {
	readonly #ports: CliOpensPorts;

	constructor(ports: CliOpensPorts) {
		this.#ports = ports;
	}

	/**
	 * Where each `--wait` open came from, so closing it can go back there.
	 * Empty except while a `devhub --wait` is in flight; see `waitReturn.ts`.
	 */
	readonly #waitReturns = new WaitSelectionReturns();

	/** The `devhub <file>` commands waiting on a window opened over their terminal. */
	readonly #paneWaits = new PaneWaits();

	/**
	 * `devhub`, with nothing after it.
	 *
	 * Typed in one of DevHub's terminals, an empty Editor over it — what
	 * `devhub <file>` does with a file there (`overTerminal`), as an editor
	 * run with no file opens an empty buffer.
	 *
	 * Anywhere else there is nothing to open and nothing to choose, so nothing
	 * is chosen: the context the person left is the context they come back
	 * to. Every other command on this socket finishes by bringing DevHub
	 * forward, because a command that acts somewhere you cannot see has not
	 * acted; this one is that finish with nothing in front of it.
	 */
	async activate(
		request: ControlActivateRequest,
		/** The machine that asks, whose terminal it names. */
		machine: MachineId,
		asker?: AskingCommand,
	): Promise<OpenAnswer> {
		const over = await this.#overTerminal(
			new PanesWait(this.#ports, "空のエディタを開く", asker),
			machine,
			request.tty,
			{ buffer: "new" },
			request.terminalMarkerPath,
		);
		if (over !== undefined)
			return {
				message: `空のエディタ${CLOSING_GOES_BACK}`,
				...over,
			};
		this.#ports.bringToFront();
		return { message: "DevHub を前面に出しました。" };
	}

	/**
	 * An Editor window over the DevHub terminal `tty` is, on `machine`, as an
	 * editor run in a terminal takes its screen: what `devhub` asked for from
	 * there. The command waits on `marker` until the window is closed
	 * (`PaneWaits`); the terminal comes back then. Undefined: `tty` is no
	 * terminal of DevHub's.
	 */
	async #overTerminal(
		wait: PanesWait,
		machine: MachineId,
		tty: string | undefined,
		editor: NewEditorWindow,
		marker: string | undefined,
	): Promise<{ readonly waiting?: true } | undefined> {
		const terminal = await this.#terminalPaneOf(wait, machine, tty);
		if (terminal === undefined) return undefined;
		const window = await this.#ports
			.layout()
			.push(terminal.workspaceId, terminal.pane, {
				kind: "new",
				of: "editor",
				editor,
			});
		if (marker === undefined) return {};
		this.#paneWaits.wait(terminal.workspaceId, window, { marker, machine });
		return { waiting: true };
	}

	/**
	 * `devhub <path>`.
	 *
	 * A folder is a Workspace: opening one that DevHub already knows selects
	 * the entry it has rather than making a second, because `open_folder` keys
	 * on the canonical root and that is the one rule for it.
	 *
	 * A file belongs to the open Workspace whose root is its nearest ancestor,
	 * and to Scratch — today's daily folder — when no open Workspace contains
	 * it. It is
	 * deliberately never "the window you last looked at": the same command has
	 * to mean the same thing from the same directory, whatever has the focus.
	 *
	 * Either way the thing that was opened is then *activated* — selected in
	 * the sidebar, with the Editor activity showing and the window in front —
	 * because a command that opens something you cannot see has not opened it.
	 */
	async open(
		request: ControlOpenRequest,
		/** The machine that asks, whose disk the path is on. */
		machine: MachineId,
		asker?: AskingCommand,
	): Promise<OpenAnswer> {
		const { path, position, waitMarkerPath } = request;
		checkOrigin({ origin: request.origin, machine }, this.#ports.model());
		// Taken before anything is selected: this is the "before" a `--wait`
		// goes back to when its editor is closed.
		const before = this.#ports.model().selection;
		// Resolved on the machine that owns the path, because that is where its
		// symlinks are. Doing it here would answer about this disk — a refusal
		// about a path that is fine over there, or a different folder that
		// happens to exist here under the same name.
		const target = await canonicalise(runtimeById(machine), path);
		if (target.kind === "directory") {
			if (position) {
				throw new Refusal(
					`${target.path} はフォルダです。行と列はファイルに付けてください。`,
				);
			}
			// A folder has no editor to close, and DevHub has one window rather
			// than one per folder, so there is nothing here that `--wait` could
			// wait for. Saying so beats waiting forever on a tab that will
			// never exist.
			if (waitMarkerPath) {
				throw new Refusal(
					`${target.path} はフォルダです。--wait はエディタが閉じるのを待つので、ファイルを渡してください。`,
				);
			}
			await this.#ports.openFolder(
				requestedLocation(requestedOnMachine(machine, target.path)),
			);
			this.#ports.bringToFront();
			return { message: `${target.path} を DevHub で開きました。` };
		}

		// Typed in one of DevHub's terminals: an Editor window over that
		// terminal (`overTerminal`), with or without `--wait`.
		const wait = new PanesWait(this.#ports, `${target.path} を開く`, asker);
		const over = await this.#overTerminal(
			wait,
			machine,
			request.tty,
			{
				file: {
					path: target.path,
					...position,
				},
			},
			waitMarkerPath ?? request.terminalMarkerPath,
		);
		if (over !== undefined)
			return {
				message: `${target.path}${at(position)} ${CLOSING_GOES_BACK}`,
				...over,
			};

		// The rule itself is `routeOpen`, and it is the only thing that decides
		// this. `openRouted` is the carrying out of its answer.
		const destination = routeOpen(
			target.path,
			machine,
			this.#ports.model().workspaces,
			request.origin,
			this.#ports.model().selectedWorkspaceId(),
		);
		const into =
			destination.kind === "scratch"
				? this.#scratchWorkspace()
				: openWorkspaceAt(this.#ports.model(), destination.workspace);
		await wait.free(into.id);
		const opened = await this.openRouted(
			destination,
			target,
			position,
			waitMarkerPath === undefined
				? undefined
				: { marker: waitMarkerPath, machine },
			before,
			undefined,
			// Run by an Agent in its pane: its act, which never takes the
			// person's keyboard or brings the window forward. A
			// `--wait` is someone waiting on the person's edit (a commit
			// message): it is shown as ever.
			waitMarkerPath === undefined && askingAgent(request.origin) !== undefined,
		);
		// The answer it waited for may have been no: what that means for the file.
		return {
			message:
				wait.waitedFor(into.id) && !(await this.#ports.trusted(into))
					? `${opened}\n${into.root} は信頼されていないので、そこにある設定は読まず、そこのプログラムを動かす言語サーバーや拡張機能は起動しません。`
					: opened,
		};
	}

	/**
	 * Whose surface a terminal's key names: the Workspace and machine it is
	 * on, the pane showing it (or over it), and the directory a relative
	 * path of its output is relative to. An Agent's terminal: the Agent's
	 * folder. A shell in a container has no folder the machine can read, and
	 * names none.
	 */
	async terminalSurface(
		surfaceKey: string,
	): Promise<TerminalSurface | undefined> {
		const model = this.#ports.model();
		const target = linkTargetOfSurface(surfaceKey);
		if (target === undefined) return undefined;
		if ("agentId" in target) {
			const agentId = target.agentId;
			const workspace = model.workspaceForAgent(agentId);
			if (workspace === undefined) return undefined;
			return {
				workspace,
				machine: this.#ports.agentMachine(agentId),
				pane: await paneOfAgent(this.#ports.layout(), workspace.id, agentId),
				cwd: this.#ports.conversationFolders(agentId)[0],
				agentId,
			};
		}
		const page = pageOfSurface(surfaceKey);
		const workspace =
			page === undefined ? undefined : model.workspace(page.workspaceId);
		if (page === undefined || workspace === undefined) return undefined;
		let program: PaneProgram | undefined;
		const pane = await this.#ports
			.layout()
			.holder(workspace.id, "terminal", (shown) => {
				if (shown.id !== page.pane) return false;
				program = shown.program;
				return true;
			});
		if (program?.container === true) return undefined;
		return {
			workspace,
			machine: workspace.machine,
			pane,
			cwd:
				program?.cwd === undefined || program.cwd === ""
					? workspace.root
					: program.cwd,
		};
	}

	/** The file `path` of a terminal's output names, if it names one. */
	async terminalFile(
		surfaceKey: string,
		path: string,
	): Promise<
		| {
				readonly surface: TerminalSurface;
				readonly file: string;
		  }
		| undefined
	> {
		const surface = await this.terminalSurface(surfaceKey);
		if (surface === undefined) return undefined;
		const [file] = await resolvePathCandidates(
			runtimeById(surface.machine),
			surface.cwd,
			[path],
		);
		return file === null || file === undefined ? undefined : { surface, file };
	}

	/**
	 * A link of a terminal's output followed (`TerminalSurfaceBridge`): a
	 * file by the ordinary opens rule, or, `over`, as a glance over the
	 * terminal's own pane: an Editor window for a file, a browser view for
	 * a web page. A URL is what `printedLink` lets a terminal's be.
	 */
	async openTerminalLink(
		surfaceKey: string,
		link: TerminalLinkWire,
		over: boolean,
	): Promise<void> {
		if (link.kind === "url") {
			// Text a program printed starts no other app, whatever the page asked.
			const page = printedLink(link.url);
			if (page.kind === "refused") throw new Refusal(page.reason);
			const surface =
				over && page.kind === "web"
					? await this.terminalSurface(surfaceKey)
					: undefined;
			if (surface?.pane === undefined) {
				await this.#ports.openLink(link.url, linkTargetOfSurface(surfaceKey));
				return;
			}
			await this.#ports.layout().push(surface.workspace.id, surface.pane, {
				kind: "new",
				of: "browser",
				browser: { url: link.url },
			});
			return;
		}
		const found = await this.terminalFile(surfaceKey, link.path);
		if (found === undefined)
			throw fileNotFound(
				link.path,
				`${link.path} は、このターミナルのフォルダから見てファイルではありません。`,
			);
		const { surface, file } = found;
		const selection = link.range;
		if (surface.agentId !== undefined) {
			await this.#ports.openFromConversation(
				surface.agentId,
				file,
				selection,
				over,
			);
			return;
		}
		if (over && surface.pane !== undefined) {
			await this.#ports.layout().push(surface.workspace.id, surface.pane, {
				kind: "new",
				of: "editor",
				editor: {
					file: {
						path: file,
						...selection,
					},
				},
			});
			return;
		}
		const target = await this.#ports.checkLinked(surface.machine, file);
		await this.openRouted(
			routeOpen(
				target.path,
				surface.machine,
				this.#ports.model().workspaces,
				undefined,
				surface.workspace.id,
			),
			target,
			selection,
			undefined,
			this.#ports.model().selection,
		);
	}

	/**
	 * The pane of the terminal `tty` is, on `machine`: the one showing it,
	 * or the one it is under. The rule `pane … self` reads a caller by. Whose
	 * it is is read first, so that only its own Workspace is waited for.
	 */
	async #terminalPaneOf(
		wait: PanesWait,
		machine: MachineId,
		tty: string | undefined,
	): Promise<PaneOfWorkspace | undefined> {
		if (tty === undefined || tty === "") return undefined;
		for (const workspace of this.#ports.model().workspaces) {
			if (workspace.machine !== machine) continue;
			const typedIn = (page: PageEntry) => page.program?.tty === tty;
			const layout = this.#ports.layout();
			if (!(await layout.has(workspace.id, "terminal", typedIn))) continue;
			await wait.free(workspace.id);
			const pane = await layout.holder(workspace.id, "terminal", typedIn);
			if (pane !== undefined) return { workspaceId: workspace.id, pane };
		}
		return undefined;
	}

	/** The commands whose pane is gone wait no longer: their markers are removed. */
	endPaneWaits(
		workspaceId: WorkspaceId,
		layout: WorkspaceLayout | undefined,
	): void {
		for (const wait of this.#paneWaits.changed(workspaceId, layout))
			endWait(wait).catch(
				this.#ports.notices.sayFailure("エディタを待つコマンドの終了"),
			);
	}

	/**
	 * Carry out where an open was routed: select what it lands in — beside
	 * the Agent that asked, when it was one — and hand the file to that
	 * Workspace's Editor. The sentence it answers with says where, and
	 * why.
	 */
	async openRouted(
		destination: OpenDestination,
		target: ResolvedPath,
		position: FilePlace | undefined,
		wait: PaneWait | undefined,
		before: NavigationSelection,
		reason?: NavigationReason,
		byAgent = false,
	): Promise<string> {
		const focus = !byAgent;
		if (destination.kind === "scratch") {
			const scratch = this.#scratchWorkspace();
			await this.showInEditor(
				scratch,
				target,
				position,
				{ focus, ...(reason === undefined ? {} : { reason }) },
				wait,
			);
			this.#rememberWaitReturn(wait, before);
			return `${target.path}${at(position)} を Scratch (${scratch.root}) のエディタで開きました: ${because(destination.reason)}`;
		}

		const root = destination.workspace.root;
		// The Workspace's own machine, not the request's. They are the same for
		// the containing rule and can differ for the origin one — a pane on a
		// host naming its window is the case — and the window addressed has to
		// be the one the rule actually chose.
		const workspace = openWorkspaceAt(
			this.#ports.model(),
			destination.workspace,
		);
		// It lands in the Workspace's Editor, at its pane, with the keys in it
		// (`showWorkspacePage`); an Agent of the Orchestrator row's Workspace
		// asking has it there rather than on the board's Editor tab — not the
		// orchestrator agent, nor one shown in its conversation.
		const besideAgent =
			destination.reason === "origin-agent" &&
			!this.#ports.isOrchestratorAgent(destination.agentId) &&
			this.#ports.model().parentOf(destination.agentId) === undefined
				? this.#runningAgent(destination.agentId)
				: undefined;
		await this.showInEditor(
			workspace,
			target,
			position,
			{
				focus,
				...(besideAgent === undefined ? {} : { asker: besideAgent.id }),
				...(reason === undefined ? {} : { reason }),
			},
			wait,
		);
		this.#rememberWaitReturn(wait, before);
		// The Orchestrator row's Workspace shows its Editor in the board's
		// Editor tab (`showWorkspacePage`), which is where `devhub <file>` in
		// its folder — from the Terminal tab's shell, the orchestrator, a link
		// on the board — lands: the screen stays the Orchestrator's. A
		// helper's pane asking still gets the エディタ tab beside it.
		if (
			besideAgent === undefined &&
			workspace.id === this.#ports.model().orchestratorWorkspaceId
		)
			return `${target.path}${at(position)} を Orchestrator のエディタのタブ (${root}) で開きました: ${because(destination.reason)}`;
		// Named rather than left implicit: the page shown for it is a change
		// to the person's window, and the terminal that caused it is the one
		// place they will see why it happened.
		return `${target.path}${at(position)} を ${root} のワークスペースのエディタで開きました: ${because(destination.reason)}`;
	}

	/**
	 * A file opened for whoever is at it: the Workspace's Editor shown, the
	 * file handed to it, and DevHub brought forward where the keys go there.
	 */
	async showInEditor(
		workspace: Workspace,
		target: ResolvedPath,
		position: FilePlace | undefined,
		how: Parameters<CliOpensPorts["showWorkspacePage"]>[2],
		wait?: PaneWait,
	): Promise<void> {
		await this.#ports.showWorkspacePage(workspace.id, "editor", how);
		this.handToEditor(workspace, target, position, wait, {
			focus: how.focus,
		});
		if (how.focus) this.#ports.bringToFront();
	}

	/**
	 * Hand a file to the Workspace's Editor (`editorHost/opens.ts`), at
	 * `position`: its page opens it, now or once it is ready.
	 * Whoever asks puts the Editor on screen (`showWorkspacePage`).
	 */
	handToEditor(
		workspace: Workspace,
		target: ResolvedPath,
		position: FilePlace | undefined,
		wait: PaneWait | undefined,
		how: Pick<EditorOpenWire, "split"> & {
			/** False: an Agent's open, which leaves the person's keys where they are. */
			readonly focus?: boolean;
		} = {},
	): void {
		const { split } = how;
		this.#ports.editors().open(
			workspace.id,
			{
				path: target.path,
				...(split === undefined ? {} : { split }),
				...position,
				wait: wait !== undefined,
				...(how.focus === false ? { focus: false as const } : {}),
			},
			wait,
		);
	}

	/**
	 * Record where a `--wait` open came from, and where it landed.
	 *
	 * Only for `--wait`: an open without one is not a modal session, and a
	 * person who ran plain `devhub <file>` asked to be where the file is and to
	 * stay there. The landing selection is read here, after the open, because
	 * it is what the pop is checked against — see `waitReturn.ts`.
	 */
	#rememberWaitReturn(
		wait: PaneWait | undefined,
		before: NavigationSelection,
	): void {
		if (wait === undefined) return;
		this.#waitReturns.push(wait, before, this.#ports.model().selection);
	}

	/**
	 * The CLI says a `--wait` is over: go back to where its open came from.
	 *
	 * The rules are in `waitReturn.ts`; what is left here is the one thing the
	 * model has to answer — whether the workspace or Agent being returned to
	 * still exists. When it does not, nothing is restored, because the model
	 * already moved the selection by its own rule when the thing went away.
	 *
	 * Restoring is the same select-and-reveal an open does, so the keyboard
	 * lands where it lands for every other selection change (`reveal` ->
	 * `focusSurface`). DevHub is deliberately *not* brought to the front: the
	 * editor was closed by somebody already looking at it.
	 */
	async waitEnded(wait: PaneWait): Promise<string> {
		const back = this.#waitReturns.take(wait, this.#ports.model().selection);
		if (back === undefined) {
			return `${WAIT_OVER}DevHub はそのままです。`;
		}
		if (!this.#ports.model().contextExists(back.context)) {
			return `${WAIT_OVER}前に選んでいたものはもうありません。`;
		}
		await this.#ports.dispatch({
			type: "select_context",
			context: back.context,
		});
		return `${WAIT_OVER}DevHub は元の場所に戻りました。`;
	}

	/** Scratch: today's daily-folder Workspace. See `AppModel.scratchWorkspaceId`. */
	#scratchWorkspace(): Workspace {
		const model = this.#ports.model();
		const scratch = model.workspace(model.scratchWorkspaceId);
		if (!scratch)
			throw new Error("Scratch is not one of the model's workspaces");
		return scratch;
	}

	/**
	 * The Agent `routeOpen` answered with, as the model holds it.
	 *
	 * It cannot miss: the rule answers with an id out of the very list this
	 * class handed it a moment ago, and nothing runs in between. If it ever did
	 * miss, the list asked and the list answered from would have to be two
	 * lists — and going on from there would be splitting somebody's window for
	 * an Agent that is not there.
	 */
	#runningAgent(id: AgentId) {
		const agent = this.#ports.model().agent(id);
		if (!agent) {
			throw new Error(`no Agent ${id} is running`);
		}
		return agent;
	}
}

/**
 * Answers `TERMINAL_SURFACE_CALLS`: the links of a terminal's output, and
 * what an Issue reference in it is resolved against, as the repository status
 * last read it.
 */
export function answerTerminalLinks(
	ipc: PageAnswers,
	opens: Pick<
		CliOpens,
		"openTerminalLink" | "terminalFile" | "terminalSurface"
	>,
	repositories: () => Pick<WorkspaceRepositories, "workspaces">,
): void {
	answerCalls(ipc, TERMINAL_SURFACE_CALLS, {
		terminalFileThere: async (surfaceKey, path) =>
			(await opens.terminalFile(surfaceKey, path)) !== undefined,
		terminalIssueContext: async (surfaceKey) => {
			const { workspaces } = repositories();
			const workspace = (await opens.terminalSurface(surfaceKey))?.workspace.id;
			return {
				current: repositoryOf({ workspaces }, workspace)?.issueRepository,
				known: knownRepositories(workspaces),
			};
		},
		openTerminalLink: (surfaceKey, link, over) =>
			opens.openTerminalLink(surfaceKey, link, over),
	});
}

/**
 * Why an open landed where it did, as the end of the sentence the CLI prints.
 *
 * A misrouted open is only visible if the answer says which of the three
 * clauses answered — in the terminal that asked, where somebody is actually
 * looking. Written here, once, so that the same reason cannot come out in two
 * wordings depending on which branch produced it.
 */
function because(reason: OpenReason): string {
	switch (reason) {
		case "origin":
			return "このターミナルのワークスペースです。";
		case "origin-agent":
			return "このターミナルのエージェントです。";
		case "active":
			return "画面に出ているワークスペースです。";
		case "containing":
			return "それを含む開いたワークスペースです。";
		case "no-containing-workspace":
			return "それを含む開いたワークスペースはありません。";
	}
}

/** How a `--goto` position reads back in the sentence the command prints. */
function at(position: SourceLocation | undefined): string {
	return position === undefined ? "" : ` (${locationWords(position)})`;
}
