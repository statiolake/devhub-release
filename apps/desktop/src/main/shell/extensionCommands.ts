/**
 * A command that is an extension's, or the person's own
 * (`docs/extensions.md`), run from wherever it is named: a key, an
 * Editor, a task's entry, a file tree's. Each goes to the broker
 * (`ExtensionHosts.runCommand`) for one Workspace; what no enabled extension
 * has is refused here, never run.
 */

import { selectedWorkspace } from "../../model/sidebarOrder.js";
import type {
	FileTreeCommandContext,
	TaskCommandContext,
} from "../../../../../packages/extension-api/devhub.js";
import type { TaskId } from "../../model/orchestrationIds.js";
import type { Notices } from "./notices.js";
import { workspaceId as parseWorkspaceId } from "../../model/ids.js";
import {
	taskCommandContext,
	taskEntryHolds,
} from "../../model/taskCommands.js";
import { Refusal } from "../../model/refusal.js";
import { runCommand, type ChordHost } from "./keyboard.js";
import {
	extensionCommandOf,
	type ExtensionCommand,
} from "../../model/keybindings.js";
import {
	notACommand,
	isBoundCommandId,
	isPageCommandId,
	pageCommandRepository,
} from "../../model/commands.js";
import type { AppModel } from "../../model/appModel.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import type { ExtensionHosts } from "../extensionHosts/hosts.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import type { PagesShown } from "./pagesShown.js";
import type { PersonsAct } from "../questions/personsAct.js";
import type { BoardWire } from "../orchestrator/boardWire.js";
import type { TaskStore } from "../orchestrator/taskStore.js";

export interface ExtensionCommandsPorts {
	readonly extensions: Pick<EnabledExtensions, "enabled">;
	readonly hosts: () => Pick<ExtensionHosts, "runCommand">;
	readonly pagesShown: Pick<PagesShown, "pageShown">;
	readonly notices: Pick<Notices, "answerFailure">;
	/** The model as it is when asked. */
	readonly model: () => Pick<AppModel, "selectedWorkspaceId">;
	/** What the window is drawn from. */
	readonly snapshot: () => AppSnapshotWire;
	/** What DevHub's own commands act through, and what they are resolved against. */
	readonly keys: () => ChordHost;
	readonly tasks: () => Pick<TaskStore, "task">;
	readonly orchestrator: () => {
		readonly board: Pick<BoardWire, "taskWire">;
	};
	/** The person's act now (`Modals.act`). */
	readonly act: () => PersonsAct;
}

/** An extension's commands and the person's own, run for one Workspace. */
export class ExtensionCommands {
	readonly #ports: ExtensionCommandsPorts;
	/** The commands that run, by extension, each with the person's act it is of. */
	readonly #running = new Map<string, Set<PersonsAct>>();

	constructor(ports: ExtensionCommandsPorts) {
		this.#ports = ports;
	}

	/**
	 * The person's act that what `repository` asks now is of: a command they
	 * ran that still runs, with no key pressed since. What it asks at any
	 * other time comes up by itself.
	 */
	actOf(repository: string): PersonsAct {
		const running = () => [...(this.#running.get(repository) ?? [])];
		return {
			theirs: () => running().some((act) => act.theirs()),
			answered: () => {
				for (const act of running()) act.answered();
			},
		};
	}

	/** Every command is run here: each is the person's (a key, a row, a line). */
	async #run(
		...[workspace, repository, ...rest]: Parameters<
			ExtensionHosts["runCommand"]
		>
	): Promise<void> {
		const one = this.#ports.act();
		const running = this.#running.get(repository) ?? new Set();
		this.#running.set(repository, running.add(one));
		try {
			await this.#ports.hosts().runCommand(workspace, repository, ...rest);
		} finally {
			running.delete(one);
		}
	}

	/**
	 * A command a key bound in an Editor names that is not the Editor's own:
	 * an extension's or the person's through the broker for that Editor's
	 * Workspace, awaited (the Editor holds the keys typed meanwhile, as for
	 * any result it waits for), or DevHub's. A failure rejects, and the
	 * Editor says it. `workspaceId` is none for an engine of the document's
	 * own with no Workspace in view: an extension's command is refused then.
	 */
	async runCommandFromEditor(
		workspaceId: string | undefined,
		command: string,
		args: readonly string[],
	): Promise<void> {
		const extension = extensionCommandOf(command);
		if (extension !== undefined) {
			if (workspaceId === undefined)
				throw new Refusal(`${command}: 表示中のワークスペースがありません`);
			await this.#run(
				parseWorkspaceId(workspaceId),
				extension.repository,
				extension.id,
				undefined,
				args,
			);
			return;
		}
		if (!isBoundCommandId(command)) throw new Refusal(notACommand(command));
		if (args.length > 0) throw new Refusal(`${command} は引数を取りません`);
		// An extension's page (`:{Ex}` alone): in the Editor's own Workspace.
		if (isPageCommandId(command) && workspaceId !== undefined) {
			await this.#ports.pagesShown.pageShown(
				parseWorkspaceId(workspaceId),
				pageCommandRepository(command),
			);
			return;
		}
		runCommand(this.#ports.keys(), command);
	}

	/**
	 * An extension's command, or the person's own (`ext:o/r:id`,
	 * `user:id`), from a key or the Editor: for the Workspace in view, through
	 * the broker, as the command line runs it. Every failure is said.
	 */
	runBoundExtensionCommand(
		command: ExtensionCommand,
		args: readonly string[],
	): void {
		const fail = (failure: unknown): void => {
			this.#ports.notices.answerFailure(failure, "キー操作");
		};
		const inView = selectedWorkspace(this.#ports.keys().snapshot());
		if (inView === undefined) {
			fail(
				new Refusal(
					`${command.repository} ${command.id}: 表示中のワークスペースがありません`,
				),
			);
			return;
		}
		this.#run(
			parseWorkspaceId(inView.id),
			command.repository,
			command.id,
			undefined,
			args,
		).catch(fail);
	}

	/** The context a task entry runs with on `taskId` (`taskCommandContext`). */
	taskContext(taskId: TaskId): TaskCommandContext {
		const orchestrator = this.#ports.orchestrator();
		const task = this.#ports.tasks().task(taskId);
		if (task === undefined)
			throw new Refusal(
				`タスク #${String(taskId)} はありません`,
				"このタスクはもうありません。",
			);
		const { workspaces } = this.#ports.snapshot();
		return taskCommandContext(orchestrator.board.taskWire(task), workspaces);
	}

	/**
	 * A task entry (`command.task`) of `repository` on the task: its
	 * subcommand through the broker with the task's context, in the task's
	 * Workspace (else the one in view). An entry not offered on the task (its
	 * `when` does not hold, or none such) is refused, never run.
	 */
	async runTaskCommand(
		taskId: TaskId,
		repository: string,
		id: string,
	): Promise<void> {
		const context = this.taskContext(taskId);
		const entry = this.#ports.extensions.enabled
			.find((one) => one.repository === repository)
			?.manifest.command?.task.find((one) => one.id === id);
		if (entry === undefined)
			throw new Refusal(
				`${repository} にタスクの項目 ${id} はありません (入っていないか、オフか、そういう項目がありません)`,
				`${repository} にこのタスクの項目はありません。拡張機能が入っていてオンになっているか確かめてください。`,
			);
		if (!taskEntryHolds(entry, context))
			throw new Refusal(
				`${entry.title} はタスク #${String(taskId)} では使えません: ${entry.when?.taskHas === "pr" ? "pull request" : "開いているワークスペース"}がありません`,
				`${entry.title} はこのタスクでは使えません: ${entry.when?.taskHas === "pr" ? "pull request" : "開いているワークスペース"}がありません。`,
			);
		const workspace =
			context.task.workspace ?? this.#ports.model().selectedWorkspaceId();
		if (workspace === undefined)
			throw new Refusal(
				`${entry.title} には動かすワークスペースが要りますが、タスク #${String(taskId)} には開いているものがありません`,
				`${entry.title} には動かすワークスペースが要りますが、このタスクには開いているものがありません。`,
			);
		await this.#run(workspace, repository, id, context);
	}

	/**
	 * A file tree entry (`command.fileTree`) of `repository`, chosen in
	 * `workspaceId`'s tree: its subcommand through the broker with the
	 * paths. An entry no enabled extension has is refused, never run.
	 */
	async runFileTreeCommand(
		workspaceId: string,
		repository: string,
		id: string,
		context: FileTreeCommandContext,
	): Promise<void> {
		const entry = this.#ports.extensions.enabled
			.find((one) => one.repository === repository)
			?.manifest.command?.fileTree.find((one) => one.id === id);
		if (entry === undefined)
			throw new Refusal(
				`${repository} にファイルツリーの項目 ${id} はありません (入っていないか、オフか、そういう項目がありません)`,
				`${repository} にこのファイルツリーの項目はありません。拡張機能が入っていてオンになっているか確かめてください。`,
			);
		await this.#run(workspaceId, repository, id, context);
	}
}
