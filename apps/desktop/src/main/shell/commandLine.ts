/**
 * The command line, main's half (`docs/keybindings.md` "The command line"):
 * opened by its key, given what it names now, and a line of it read and run,
 * from whichever page it was typed on.
 */

import type { AgentId, TaskId, WorkspaceId } from "../../model/ids.js";
import {
	COMMAND_LINE_CALLS,
	COMMAND_RUN_CALLS,
	type CommandLineNowWire,
} from "../../ipc/commandLine.js";
import { type Notices, COMMAND_RUN } from "./notices.js";
import { PERSON_OWN, type Panes } from "./panes.js";
import { shellWindow, shellDocument } from "./shellWindow.js";
import { taskCommandOffers } from "../../model/taskCommands.js";
import { isPaneCommandName } from "../../model/paneCommands.js";
import { runNamedCommand, type ChordHost } from "./keyboard.js";
import {
	USER_COMMANDS_REPOSITORY,
	type Binding,
} from "../../model/keybindings.js";
import { resolveChord, actsNow } from "./chords.js";
import {
	commandLineEntries,
	commandLineTable,
} from "../../model/commandLineEntries.js";
import {
	helpText,
	readLine,
	type CommandDeclaration,
	type LineAnswer,
	lineWords,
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
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import { changed } from "../pageStates.js";

export interface CommandLineNow {
	readonly entries: readonly CommandDeclaration[];
	readonly workspaceId: WorkspaceId | undefined;
	readonly taskId: TaskId | undefined;
	/** The selected Agent, whose profile an `agent_profile:` entry switches. */
	readonly agentId: AgentId | undefined;
}

export interface CommandLinePorts {
	readonly model: () => Pick<AppModel, "agentInView" | "selectedWorkspaceId">;
	readonly notices: Pick<Notices, "answer" | "answerFailure" | "sayFailure">;
	readonly history: Pick<CommandLineHistory, "lines" | "push">;
	/** The keys in effect, those to press where the person is first (`KeyboardPlace.readOut`). */
	readonly bindings: () => readonly Binding[];
	readonly keys: () => ChordHost;
	readonly extensions: Pick<
		EnabledExtensions,
		| "editorCommands"
		| "enabled"
		| "forget"
		| "notRunning"
		| "pointToSettings"
		| "taskCommands"
		| "pages"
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

export class CommandLine {
	readonly #ports: CommandLinePorts;

	constructor(ports: CommandLinePorts) {
		this.#ports = ports;
	}

	#fail = (failure: unknown): void => {
		this.#ports.notices.answerFailure(failure, COMMAND_RUN);
	};

	/**
	 * `open_command_line`. The document draws the line, not `Modals`, so the
	 * window is told here to come forward for a key pressed in another of DevHub's
	 * (Settings): what is typed next would go on to that window.
	 */
	open(): void {
		shellWindow().comeForward();
		shellWindow().documentToTakeKeys();
		this.#ports.pushes.tell(COMMAND_LINE_CALLS.onOpenCommandLine, undefined);
	}

	async #commandLineWire(): Promise<CommandLineNowWire> {
		const now = await this.#commandLineNow();
		return {
			entries: now.entries,
			extensionEditorCommands: this.#ports.extensions.editorCommands(),
		};
	}

	#commandLineTyped(line: string): void {
		this.#ports.history.push(line);
		changed(COMMAND_LINE_CALLS.onCommandLineHistory);
	}

	async #commandLineNow(): Promise<CommandLineNow> {
		const ground = this.#ports.keys().ground();
		const workspaceId = this.#ports.model().selectedWorkspaceId();
		const agentInView =
			workspaceId === undefined
				? undefined
				: this.#ports.model().agentInView(workspaceId);
		const task =
			agentInView === undefined
				? undefined
				: this.#ports.members().taskOf(agentInView);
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
				this.#ports.notices.sayFailure("自分のコマンドの読み込み")(failure);
			}
		}
		// The Agent Restart Session would act on, and the profiles it can be switched
		// to (read from the settings, nothing asked).
		const restart = resolveChord("restart_agent", ground);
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
			available: (id) => actsNow(id, ground),
			profiles,
			pages: this.#ports.extensions.pages,
			notRunning: this.#ports.extensions.notRunning(),
			...(task === undefined
				? {}
				: {
						task: {
							number: task.number,
							offers: taskCommandOffers(
								this.#ports.extensions.taskCommands(),
								this.#ports.extensionCommands.taskContext(task.id),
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
		return { entries, workspaceId, taskId: task?.id, agentId };
	}

	/** Through the path its key takes. A failure while it runs is said as a notice. */
	async run(
		now: CommandLineNow,
		line: string,
	): Promise<LineAnswer | undefined> {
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
		const profileId = agentProfileOf(name);
		if (profileId !== undefined) {
			if (now.agentId !== undefined)
				this.#ports.closeQuestions
					.switchProfile(now.agentId, profileId)
					.catch(this.#fail);
			return undefined;
		}
		if (isExtensionRowId(name)) {
			const extensionRow = parseExtensionRowId(name);
			if (
				extensionRow.action.kind === "info" &&
				this.#ports.extensions.pointToSettings(extensionRow.repository)
			)
				return undefined;
			if (extensionRow.action.kind === "forget") {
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
						.catch(this.#fail);
				return undefined;
			}
			if (now.workspaceId !== undefined)
				this.#runExtensionRow(now.workspaceId, extensionRow);
			return undefined;
		}
		return await runNamedCommand(
			this.#ports.keys(),
			name,
			lineWords(read.invocation.text),
		);
	}

	async #runCommandLineFrom(line: string): Promise<LineAnswer | null> {
		return (await this.run(await this.#commandLineNow(), line)) ?? null;
	}

	#runExtensionRow(
		workspaceId: WorkspaceId,
		row: ReturnType<typeof parseExtensionRowId>,
	): void {
		if (row.action.kind === "task" || row.action.kind === "forget") {
			this.#fail(new Error(`${row.action.kind} is not a Workspace's row`));
			return;
		}
		const kind = row.action.kind;
		// The keys stay where they were (`docs/editor.md` "Command output").
		this.#ports.pagesShown
			.showWorkspacePage(workspaceId, "editor", { focus: false })
			.then(() => {
				this.#ports.editors().showExtension(workspaceId, row.repository, kind);
			})
			.catch(this.#fail);
	}

	answer(ipc: PageAnswers): void {
		answerCalls(ipc, COMMAND_RUN_CALLS, {
			runCommandLine: async (line, said) => {
				const answer = await this.#runCommandLineFrom(line);
				// Typed where output has no place: the answer asked for is a notice.
				if (said !== true || answer?.kind !== "help") return answer;
				// An info with a detail is the full notice with the info mark.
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
						this.#ports.model().selectedWorkspaceId(),
						command,
						args,
					);
				},
			},
			shellDocument,
		);
	}
}
