/**
 * The command line, main's half (`docs/keybindings.md` "The command line"):
 * opened by its key, given what it names now, and a line of it read and run
 * through the path its key takes, from whichever page it was typed on.
 */

import { selectedWorkspace } from "../../model/sidebarOrder.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import {
	COMMAND_LINE_CALLS,
	COMMAND_RUN_CALLS,
	type CommandLineNowWire,
} from "../../ipc/commandLine.js";
import { type Notices } from "./notices.js";
import {
	workspaceId as parseWorkspaceId,
	type WorkspaceId,
} from "../../model/ids.js";
import { PERSON_OWN, type Panes } from "./panes.js";
import { shellWindow, shellDocument } from "./shellWindow.js";
import { taskCommandOffers } from "../../model/taskCommands.js";
import { isPaneCommandName } from "../../model/paneCommands.js";
import { runNamedCommand, type ChordHost } from "./keyboard.js";
import {
	USER_COMMANDS_REPOSITORY,
	type Binding,
} from "../../model/keybindings.js";
import { resolveChord } from "./chords.js";
import {
	commandLineEntries,
	commandLineTable,
	lineWords,
} from "../../model/commandLineEntries.js";
import {
	helpText,
	readLine,
	type CommandDeclaration,
	type LineAnswer,
} from "../../model/commandLine.js";
import {
	agentProfileOf,
	isExtensionRowId,
	parseExtensionRowId,
} from "../../model/commands.js";
import type { AppModel } from "../../model/appModel.js";
import type { AgentProfiles } from "./agentProfiles.js";
import type { CloseQuestions } from "./closeQuestions.js";
import type { CommandLineHistory } from "./commandLineHistoryFile.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import type { ExtensionCommands } from "./extensionCommands.js";
import type { ExtensionHosts } from "../extensionHosts/hosts.js";
import type { EditorHost } from "../editorHost/editorHost.js";
import type { Members } from "../orchestrator/members.js";
import type { PagesShown } from "./pagesShown.js";
import type { Pushes } from "./pushes.js";
import { type PageIpc, answerCalls } from "../pageIpc.js";
import { changed } from "../pageStates.js";

/** What the command line names now, and what its lines act on (`commandLineNow`). */
export interface CommandLineNow {
	readonly entries: readonly CommandDeclaration[];
	readonly workspaceId: WorkspaceId | undefined;
	readonly taskId: TaskId | undefined;
	/** The selected Agent, whose profile an `agent_profile:` entry switches. */
	readonly agentId: string | undefined;
}

export interface CommandLinePorts {
	/** The model as it is when asked. */
	readonly model: () => Pick<AppModel, "agentInView">;
	readonly notices: Pick<Notices, "answer" | "answerFailure" | "sayFailure">;
	/** The lines run, kept in their file. */
	readonly history: Pick<CommandLineHistory, "lines" | "push">;
	/** The keys in effect, those to press where the person is first (`KeyboardPlace.readOut`). */
	readonly bindings: () => readonly Binding[];
	/** What DevHub's own commands act through, and what they are resolved against. */
	readonly keys: () => ChordHost;
	readonly extensions: Pick<
		EnabledExtensions,
		| "editorCommands"
		| "enabled"
		| "forget"
		| "notRunning"
		| "pointToSettings"
		| "taskCommands"
		| "withPage"
	>;
	readonly extensionHosts: () => Pick<ExtensionHosts, "listCommands">;
	readonly extensionCommands: Pick<
		ExtensionCommands,
		"runCommandFromEditor" | "runTaskCommand" | "taskContext"
	>;
	readonly agentProfiles: Pick<AgentProfiles, "choicesFor">;
	readonly closeQuestions: Pick<CloseQuestions, "switchProfile">;
	readonly members: () => Pick<Members, "taskOf">;
	readonly panes: Pick<Panes, "run" | "service">;
	readonly pagesShown: Pick<PagesShown, "showWorkspacePage">;
	readonly editors: () => Pick<EditorHost, "showExtension">;
	readonly pushes: Pick<Pushes, "tell">;
}

/** The command line: what it names, and what a line of it runs. */
export class CommandLine {
	readonly #ports: CommandLinePorts;

	constructor(ports: CommandLinePorts) {
		this.#ports = ports;
	}

	/**
	 * `Cmd+Q :` — the command line (`docs/keybindings.md` "The command
	 * line"), opened by the document in what has the keys: in an Editor as
	 * its `:` opens it, anywhere else with no Editor (`editor/page/lineLayer.ts`).
	 * The document draws it, not `Modals`, so the window is told here to come
	 * forward for a key pressed in another of DevHub's (Settings): what is
	 * typed next would go on to that window.
	 */
	open(): void {
		shellWindow().comeForward();
		// Opened from a page or a frame that has the keys: the line is the
		// document's, which takes them as it opens; what is typed meanwhile
		// waits.
		shellWindow().documentToTakeKeys();
		this.#ports.pushes.tell(COMMAND_LINE_CALLS.onOpenCommandLine, undefined);
	}

	/** What the command line names now, for any line of the document (`commandLineNow`). */
	async #commandLineWire(): Promise<CommandLineNowWire> {
		const now = await this.#commandLineNow();
		return {
			entries: now.entries,
			extensionEditorCommands: this.#ports.extensions.editorCommands(),
		};
	}

	/** A `:` line typed, wherever it ran: last in the history, and every line opened after reads it. */
	#commandLineTyped(line: string): void {
		this.#ports.history.push(line);
		changed(COMMAND_LINE_CALLS.onCommandLineHistory);
	}

	/**
	 * What the command line names now: every command, by the name a key
	 * binds it with — the registry (those that would do nothing now
	 * disabled), the extensions' and the person's commands, the keys in
	 * effect — and the Workspace and task its lines act on. Availability is the chord
	 * resolver itself, asked about the snapshot the line opens on.
	 */
	async #commandLineNow(): Promise<CommandLineNow> {
		const snapshot = this.#ports.keys().snapshot();
		// The extensions' commands run for the Workspace in view, with or
		// without an Agent.
		const inView = selectedWorkspace(snapshot);
		const workspaceId =
			inView === undefined ? undefined : parseWorkspaceId(inView.id);
		// The task entries run on the task of the Agent in view.
		const agentInView =
			workspaceId === undefined
				? undefined
				: this.#ports.model().agentInView(workspaceId);
		const taskId =
			agentInView === undefined
				? undefined
				: this.#ports.members().taskOf(agentInView)?.id;
		let user: NonNullable<Parameters<typeof commandLineEntries>[0]["user"]> =
			[];
		// The person's commands are asked of their commands.ts only when it
		// runs: with none there is nothing to ask, and one that cannot run is
		// said once by the running extensions, not on every line.
		const userRuns = this.#ports.extensions.enabled.some(
			(extension) => extension.repository === USER_COMMANDS_REPOSITORY,
		);
		if (userRuns && workspaceId !== undefined) {
			try {
				user = await this.#ports
					.extensionHosts()
					.listCommands(workspaceId, USER_COMMANDS_REPOSITORY);
			} catch (failure: unknown) {
				// The line opens without them; why is said.
				this.#ports.notices.sayFailure("自分のコマンドの読み込み")(failure);
			}
		}
		// The selected Agent, as Restart Session finds it: the profiles of its
		// CLI it can be switched to (read from the settings, nothing asked).
		const restart = resolveChord("restart_agent", snapshot);
		const agentId =
			restart?.kind === "restart-agent" ? restart.agentId : undefined;
		const profiles =
			agentId === undefined
				? []
				: this.#ports.agentProfiles
						.choicesFor(agentId)
						.filter((one) => !one.current);
		const entries = commandLineEntries({
			bindings: this.#ports.bindings(),
			available: (id) => resolveChord(id, snapshot) !== undefined,
			profiles,
			pages: this.#ports.extensions.withPage.flatMap((extension) =>
				extension.manifest.page === undefined
					? []
					: [
							{
								repository: extension.repository,
								title: extension.manifest.page.title,
							},
						],
			),
			notRunning: this.#ports.extensions.notRunning(),
			...(taskId === undefined
				? {}
				: {
						task: {
							id: taskId,
							offers: taskCommandOffers(
								this.#ports.extensions.taskCommands(),
								this.#ports.extensionCommands.taskContext(taskId),
							),
						},
					}),
			extensions:
				workspaceId === undefined
					? []
					: this.#ports.extensions.enabled.map((extension) => ({
							repository: extension.repository,
							title: extension.manifest.title,
							palette: extension.manifest.command?.palette ?? [],
						})),
			user,
		});
		return { entries, workspaceId, taskId, agentId };
	}

	/**
	 * A command line naming DevHub's command, read by the interpreter
	 * (`readLine`) and run through the path its key takes, from any line:
	 * what it says back (`LineAnswer`: refused and
	 * why, or the command's `--help`), or nothing when it ran. A failure while it runs is said as a notice.
	 */
	async run(
		now: CommandLineNow,
		line: string,
	): Promise<LineAnswer | undefined> {
		const fail = (failure: unknown): void => {
			this.#ports.notices.answerFailure(failure, "コマンドの実行");
		};
		const read = readLine(commandLineTable(now.entries), line);
		if (read.kind === "refused")
			return { kind: "refused", reason: read.message };
		if (read.kind === "help")
			return {
				kind: "help",
				command: `:${read.command.name} --help`,
				text: helpText(read.command),
			};
		const name = read.invocation.command.name;
		if (isPaneCommandName(name)) {
			// As typed: the line's own quoting is kept (a binding's args and
			// `devhub --tell` give the same command its words).
			this.#ports.panes.run(
				this.#ports.panes.service().run(read.invocation, PERSON_OWN),
			);
			return undefined;
		}
		const profile = agentProfileOf(name);
		if (profile !== undefined) {
			if (now.agentId !== undefined)
				this.#ports.closeQuestions
					.switchProfile(now.agentId, profile)
					.catch(fail);
			return undefined;
		}
		if (isExtensionRowId(name)) {
			const extensionRow = parseExtensionRowId(name);
			// One that does not run: why, and the way to Settings ▸ Extensions.
			if (
				extensionRow.action.kind === "info" &&
				this.#ports.extensions.pointToSettings(extensionRow.repository)
			)
				return undefined;
			if (extensionRow.action.kind === "forget") {
				// `devhub --tell extensions forget`'s act, the person's.
				return this.#ports.extensions.forget(extensionRow.repository)
					? undefined
					: {
							kind: "refused",
							reason: `${extensionRow.repository} の承認は記録されていません`,
						};
			}
			if (extensionRow.action.kind === "task") {
				if (now.taskId !== undefined)
					this.#ports.extensionCommands
						.runTaskCommand(
							now.taskId,
							extensionRow.repository,
							extensionRow.action.id,
						)
						.catch(fail);
				return undefined;
			}
			if (now.workspaceId !== undefined)
				this.#runExtensionRow(now.workspaceId, extensionRow);
			return undefined;
		}
		// What settles later (the Orchestrator's start) is waited for: its
		// failure is the line's, said where it was run.
		return await runNamedCommand(
			this.#ports.keys(),
			name,
			lineWords(read.invocation.text),
		);
	}

	/** A line naming DevHub's command (`COMMAND_RUN_CALLS`), in an Editor or not. */
	async #runCommandLineFrom(line: string): Promise<LineAnswer | null> {
		return (await this.run(await this.#commandLineNow(), line)) ?? null;
	}

	/**
	 * An extension's info or log, on the command line, for the Workspace in
	 * view: in the Editor. A failure is said, never swallowed.
	 */
	#runExtensionRow(
		workspaceId: WorkspaceId,
		row: ReturnType<typeof parseExtensionRowId>,
	): void {
		const fail = (failure: unknown): void => {
			this.#ports.notices.answerFailure(failure, "コマンドの実行");
		};
		if (row.action.kind === "task" || row.action.kind === "forget") {
			fail(new Error(`${row.action.kind} is not a Workspace's row`));
			return;
		}
		const kind = row.action.kind;
		// A command's output: the Editor is shown with it below its current
		// window, the keys staying where they were (`docs/editor.md`
		// "Command output").
		this.#ports.pagesShown
			.showWorkspacePage(workspaceId, "editor", { focus: false })
			.then(() => {
				this.#ports.editors().showExtension(workspaceId, row.repository, kind);
			})
			.catch(fail);
	}

	/**
	 * Answers the command line's calls: one set of ports for every line of
	 * the document, and a line run by whichever page (`COMMAND_RUN_CALLS`).
	 */
	answer(ipc: Pick<PageIpc, "handle" | "on">): void {
		answerCalls(ipc, COMMAND_RUN_CALLS, {
			runCommandLine: async (line, said) => {
				const answer = await this.#runCommandLineFrom(line);
				// Typed where output has no place: the answer asked for is a notice.
				if (said !== true || answer?.kind !== "help") return answer;
				// The command, and under it what it does and takes: an info with
				// a detail is the full notice with the info mark.
				this.#ports.notices.answer({
					summary: answer.command,
					detail: answer.text,
					level: "info",
				});
				return null;
			},
		});
		answerCalls(
			ipc,
			COMMAND_LINE_CALLS,
			{
				commandLineNow: () => this.#commandLineWire(),
				onCommandLineHistory: () => this.#ports.history.lines,
				commandLineTyped: (line) => {
					this.#commandLineTyped(line);
				},
				runBoundCommand: async (command, args) => {
					await this.#ports.extensionCommands.runCommandFromEditor(
						selectedWorkspace(this.#ports.keys().snapshot())?.id,
						command,
						args,
					);
				},
			},
			shellDocument,
		);
	}
}
