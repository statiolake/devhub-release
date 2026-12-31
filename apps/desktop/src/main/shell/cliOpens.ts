/**
 * What `devhub` opens: a folder, a file, an empty Editor, over the terminal it
 * was typed in or in the Workspace the rule names (`cli/route.ts`); the
 * commands that wait for what they opened to be closed; and the links of a
 * terminal's output.
 *
 * `handToEditor` is the one place a file is given to an Editor: a link of a
 * conversation, one of a page and an extension's `editor.open` end in it too.
 */

import { locationWords, type SourceLocation } from "../../model/amounts.js";
import type { FilePlace } from "../../model/editorFileAt.js";
import {
	type AgentId,
	type PaneId,
	type WorkspaceId,
} from "../../model/ids.js";
import {
	type PaneOfWorkspace,
	paneShown,
	type WorkspaceLayout,
} from "../../model/layoutShape.js";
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
import type { Workspace } from "../../model/workspace.js";
import {
	requestedLocation,
	type RequestedWorkspaceLocation,
	type NavigationReason,
} from "../../model/intents.js";
import type { NavigationSelection } from "../../model/appModel.js";
import { fileNotFound } from "../../model/failure.js";
import { printedLink } from "../../model/outsideLinks.js";
import { agentOfSurface, pageOfSurface } from "../../ipc/terminal.js";
import { endWait, type PageWait, PageWaits } from "../pane/pageWaits.js";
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
import { contextOf } from "../pane/terminalPages.js";

const WAIT_OVER = "待ちが終わりました。";

const CLOSING_GOES_BACK =
	"をこのターミナルの上に開きました。閉じるとターミナルに戻ります。";

export interface CliOpensPorts extends Omit<PanesWaitPorts, "layout"> {
	readonly notices: Notices;
	readonly layout: () => Pick<
		TreeLayout,
		"busy" | "has" | "holder" | "pages" | "push" | "settled"
	>;
	readonly trusted: (workspace: Workspace) => Promise<boolean>;
	readonly editors: () => Pick<EditorHost, "open">;
	readonly dispatch: Operations["dispatch"];
	readonly bringToFront: () => void;
	/** A folder opened as the person's, and selected. */
	readonly openFolder: (
		location: RequestedWorkspaceLocation,
	) => Promise<unknown>;
	readonly openLink: (
		url: string,
		target: LinkTarget | undefined,
	) => Promise<void>;
	readonly openFromConversation: LinkedFiles["openFromConversation"];
	readonly checkLinked: LinkedFiles["checkLinked"];
	readonly conversationFolders: LinkedFiles["conversationFolders"];
	readonly agentMachine: LinkedFiles["agentMachine"];
	readonly isOrchestratorAgent: OrchestratorHome["isOrchestratorAgent"];
	readonly showWorkspacePage: PagesShown["showWorkspacePage"];
}

interface TerminalSurface {
	readonly workspace: Workspace;
	readonly machine: MachineId;
	readonly paneId: PaneId | undefined;
	readonly cwd: string | undefined;
	readonly agentId?: AgentId;
}

export class CliOpens {
	readonly #ports: CliOpensPorts;

	constructor(ports: CliOpensPorts) {
		this.#ports = ports;
	}

	readonly #waitReturns = new WaitSelectionReturns();

	readonly #pageWaits = new PageWaits();

	/**
	 * `devhub`, with nothing after it.
	 *
	 * Typed in one of DevHub's terminals, an empty Editor over it. Anywhere else
	 * there is nothing to open: DevHub comes to the front, with the context the
	 * person left.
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
			{ on: { kind: "new" } },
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
	 * An Editor window over the DevHub terminal `tty` is, on `machine`: what
	 * `devhub` asked for from there (`docs/panes.md`, "A stack: a page over a
	 * pane's"). Undefined: `tty` is no terminal of DevHub's.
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
		const layout = this.#ports.layout();
		const paneId = await layout.push(terminal.workspaceId, terminal.paneId, {
			kind: "new",
			start: { kind: "editor", editor },
		});
		if (marker === undefined) return {};
		const windowId = paneShown(
			layout.pages(terminal.workspaceId).layout,
			paneId,
		)?.pageId;
		if (windowId !== undefined)
			this.#pageWaits.wait(terminal.workspaceId, windowId, { marker, machine });
		return { waiting: true };
	}

	/**
	 * `devhub <path>`. What was opened is then selected, shown and in front
	 * (unless an Agent asked), because a command that opens something you cannot
	 * see has not opened it.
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
		// symlinks are.
		const target = await canonicalise(runtimeById(machine), path);
		if (target.kind === "directory") {
			if (position) {
				throw new Refusal(
					`${target.path} はフォルダです。行と列はファイルに付けてください。`,
				);
			}
			// Saying so beats waiting forever on a tab that will never exist.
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

		const wait = new PanesWait(this.#ports, `${target.path} を開く`, asker);
		const over = await this.#overTerminal(
			wait,
			machine,
			request.tty,
			{
				on: { kind: "file", path: target.path, ...position },
			},
			waitMarkerPath ?? request.terminalMarkerPath,
		);
		if (over !== undefined)
			return {
				message: `${target.path}${at(position)} ${CLOSING_GOES_BACK}`,
				...over,
			};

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
	 * Whose surface a terminal's key names: the Workspace and machine it is on,
	 * the pane showing it (or over it), and the directory a relative path of its
	 * output is relative to. An Agent's terminal: the Agent's folder. A shell in a
	 * container names none (`contextOf`).
	 */
	async terminalSurface(
		surfaceKey: string,
	): Promise<TerminalSurface | undefined> {
		const model = this.#ports.model();
		const agentId = agentOfSurface(surfaceKey);
		if (agentId !== undefined) {
			const workspace = model.workspaceForAgent(agentId);
			if (workspace === undefined) return undefined;
			return {
				workspace,
				machine: this.#ports.agentMachine(agentId),
				paneId: await paneOfAgent(this.#ports.layout(), workspace.id, agentId),
				cwd: this.#ports.conversationFolders(agentId)[0],
				agentId,
			};
		}
		const pageId = pageOfSurface(surfaceKey);
		const workspace = pageId && model.workspaceWithPage(pageId);
		if (workspace === undefined) return undefined;
		let program: PaneProgram | undefined;
		const paneId = await this.#ports
			.layout()
			.holder(workspace.id, "terminal", (shown) => {
				if (shown.page.id !== pageId) return false;
				program = shown.program;
				return true;
			});
		const at = contextOf({ program });
		if (at.container === true) return undefined;
		return {
			workspace,
			machine: workspace.machine,
			paneId,
			cwd: at.cwd ?? workspace.root,
		};
	}

	#linkTarget(surfaceKey: string): LinkTarget | undefined {
		const agentId = agentOfSurface(surfaceKey);
		if (agentId !== undefined) return { agentId };
		const pageId = pageOfSurface(surfaceKey);
		const workspace = pageId && this.#ports.model().workspaceWithPage(pageId);
		return workspace && { workspaceId: workspace.id };
	}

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

	async openTerminalLink(
		surfaceKey: string,
		link: TerminalLinkWire,
		over: boolean,
	): Promise<void> {
		if (link.kind === "url") {
			const page = printedLink(link.url);
			if (page.kind === "refused") throw new Refusal(page.reason);
			const surface =
				over && page.kind === "web"
					? await this.terminalSurface(surfaceKey)
					: undefined;
			if (surface?.paneId === undefined) {
				await this.#ports.openLink(link.url, this.#linkTarget(surfaceKey));
				return;
			}
			await this.#ports.layout().push(surface.workspace.id, surface.paneId, {
				kind: "new",
				start: { kind: "browser", url: link.url },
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
		if (over && surface.paneId !== undefined) {
			await this.#ports.layout().push(surface.workspace.id, surface.paneId, {
				kind: "new",
				start: {
					kind: "editor",
					editor: { on: { kind: "file", path: file, ...selection } },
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
	 * The pane of the terminal `tty` is, on `machine`: the one showing it, or the
	 * one it is under. Whose it is is read first, so that only its own Workspace
	 * is waited for.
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
			const paneId = await layout.holder(workspace.id, "terminal", typedIn);
			if (paneId !== undefined) return { workspaceId: workspace.id, paneId };
		}
		return undefined;
	}

	/** The commands whose window is gone wait no longer: their markers are removed. */
	endPageWaits(
		workspaceId: WorkspaceId,
		layout: WorkspaceLayout | undefined,
	): void {
		for (const wait of this.#pageWaits.changed(workspaceId, layout))
			endWait(wait).catch(
				this.#ports.notices.sayFailure("エディタを待つコマンドの終了"),
			);
	}

	async openRouted(
		destination: OpenDestination,
		target: ResolvedPath,
		position: FilePlace | undefined,
		wait: PageWait | undefined,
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
		// An Agent's asking is the person's own where the Agent has no pane:
		// the orchestrator, and one shown in another's conversation.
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
		wait?: PageWait,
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
		wait: PageWait | undefined,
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
	 * Only for `--wait`: a person who ran plain `devhub <file>` asked to be where
	 * the file is and to stay there. The landing selection is read here, after the
	 * open, because it is what the going back is checked against
	 * (`waitReturn.ts`).
	 */
	#rememberWaitReturn(
		wait: PageWait | undefined,
		before: NavigationSelection,
	): void {
		if (wait === undefined) return;
		this.#waitReturns.push(wait, before, this.#ports.model().selection);
	}

	/**
	 * DevHub is deliberately *not* brought to the front: the editor was closed
	 * by somebody already looking at it.
	 */
	async waitEnded(wait: PageWait): Promise<string> {
		const back = this.#waitReturns.take(wait, this.#ports.model().selection);
		if (back === undefined) {
			return `${WAIT_OVER}DevHub はそのままです。`;
		}
		if (!this.#ports.model().contextExists(back.context)) {
			return `${WAIT_OVER}前に選んでいたものはもうありません。`;
		}
		await this.#ports.dispatch({
			kind: "select_context",
			context: back.context,
		});
		return `${WAIT_OVER}DevHub は元の場所に戻りました。`;
	}

	#scratchWorkspace(): Workspace {
		const model = this.#ports.model();
		const scratch = model.workspace(model.scratchWorkspaceId);
		if (!scratch)
			throw new Error("Scratch is not one of the model's workspaces");
		return scratch;
	}

	/**
	 * The Agent `routeOpen` answered with. It cannot miss: the id is out of the
	 * very list the rule was handed a moment ago, and nothing runs in between.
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
 * What an Issue reference in it is resolved against, as the repository status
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
			const workspaceId = (await opens.terminalSurface(surfaceKey))?.workspace
				.id;
			return {
				current: repositoryOf({ workspaces }, workspaceId)?.issueRepository,
				known: knownRepositories(workspaces),
			};
		},
		openTerminalLink: (surfaceKey, link, over) =>
			opens.openTerminalLink(surfaceKey, link, over),
	});
}

/**
 * Why an open landed where it did, as the end of the sentence the CLI prints
 * (`OpenReason`).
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

function at(position: SourceLocation | undefined): string {
	return position === undefined ? "" : ` (${locationWords(position)})`;
}
