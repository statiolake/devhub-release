/**
 * A command that is an extension's, or the person's own
 * (`docs/extensions.md`), run from wherever it is named: a key, an
 * Editor, a task's entry, a file tree's. Each goes to the broker
 * (`ExtensionHosts.runCommand`) for one Workspace; what no enabled extension
 * has is refused here, never run.
 */

import type {
	FileTreeCommandContext,
	TaskCommandContext,
} from "../../../../../packages/extension-api/devhub.js";
import { taskMark, type TaskId } from "../../model/orchestrationIds.js";
import type { Notices } from "./notices.js";
import { type WorkspaceId, workspaceIdWritten } from "../../model/ids.js";
import {
	taskCommandContext,
	taskEntryLacks,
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
import type { ExtensionHosts } from "../extensionHosts/hosts.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import type { PagesShown } from "./pagesShown.js";
import type { PersonsAct } from "../questions/personsAct.js";
import type { Members } from "../orchestrator/members.js";
import { parseGitHubItemUrl } from "../../model/github.js";
import type { TaskStore } from "../orchestrator/taskStore.js";
import { FILES_NAME } from "../../model/editorSession.js";

export interface ExtensionCommandsPorts {
	readonly extensions: Pick<EnabledExtensions, "enabled">;
	readonly hosts: () => Pick<ExtensionHosts, "runCommand">;
	readonly pagesShown: Pick<PagesShown, "pageShown">;
	readonly notices: Pick<Notices, "answerFailure">;
	/** The model as it is when asked. */
	readonly model: () => Pick<AppModel, "selectedWorkspaceId">;
	/** What DevHub's own commands act through, and what they are resolved on. */
	readonly keys: () => ChordHost;
	readonly tasks: () => Pick<TaskStore, "requireTask">;
	readonly orchestrator: () => {
		readonly members: Pick<Members, "agentsOf">;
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
		workspaceId: WorkspaceId | undefined,
		command: string,
		args: readonly string[],
	): Promise<void> {
		const extension = extensionCommandOf(command);
		if (extension !== undefined) {
			if (workspaceId === undefined)
				throw new Refusal(`${command}: 表示中のワークスペースがありません`);
			await this.#run(
				workspaceId,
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
				workspaceId,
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
		const inView = this.#ports.model().selectedWorkspaceId();
		if (inView === undefined) {
			fail(
				new Refusal(
					`${command.repository} ${command.id}: 表示中のワークスペースがありません`,
				),
			);
			return;
		}
		this.#run(inView, command.repository, command.id, undefined, args).catch(
			fail,
		);
	}

	/** The context a task entry runs with on `taskId` (`taskCommandContext`). */
	taskContext(taskId: TaskId): TaskCommandContext {
		const task = this.#ports.tasks().requireTask(taskId);
		return taskCommandContext(
			{
				id: task.id,
				issue:
					task.issue === undefined ? undefined : parseGitHubItemUrl(task.issue),
				pulls: task.pulls.flatMap((url) => parseGitHubItemUrl(url) ?? []),
			},
			this.#ports
				.orchestrator()
				.members.agentsOf(task)
				.find((one) => one.workspaceId !== undefined)?.workspaceId,
		);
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
		const entry = this.#commandOf(repository)?.task.find(
			(one) => one.id === id,
		);
		if (entry === undefined) throw noSuchEntry(repository, "タスク", id);
		const lacks = taskEntryLacks(entry, context);
		if (lacks !== undefined)
			throw new Refusal(
				`${entry.title} はタスク ${taskMark(taskId)} では使えません: ${lacks}がありません`,
				`${entry.title} はこのタスクでは使えません: ${lacks}がありません。`,
			);
		const workspace =
			workspaceIdWritten(context.task.workspace) ??
			this.#ports.model().selectedWorkspaceId();
		if (workspace === undefined)
			throw new Refusal(
				`${entry.title} には動かすワークスペースが要りますが、タスク ${taskMark(taskId)} には開いているものがありません`,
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
		workspaceId: WorkspaceId,
		repository: string,
		id: string,
		context: FileTreeCommandContext,
	): Promise<void> {
		const entry = this.#commandOf(repository)?.fileTree.find(
			(one) => one.id === id,
		);
		if (entry === undefined) throw noSuchEntry(repository, FILES_NAME, id);
		await this.#run(workspaceId, repository, id, context);
	}

	/** What an enabled extension adds to the menus. */
	#commandOf(repository: string) {
		return this.#ports.extensions.enabled.find(
			(one) => one.repository === repository,
		)?.manifest.command;
	}
}

/** An entry of `of`'s menu that no enabled extension has. */
function noSuchEntry(repository: string, of: string, id: string): Refusal {
	return new Refusal(
		`${repository} に${of}の項目 ${id} はありません (入っていないか、オフか、そういう項目がありません)`,
		`${repository} にこの${of}の項目はありません。拡張機能が入っていてオンになっているか確かめてください。`,
	);
}
