/**
 * A command resolved against the model: its id (`model/commands.ts`, the one
 * list of them) turned into the one thing it should do *now*, given what is
 * selected, or into nothing when there is nothing to act on.
 */

import { ringPlace } from "../../model/ringPlace.js";
import type { RepositoryOf, DirectOf } from "../../model/drawnOrder.js";
import type { PageKind } from "../../model/page.js";
import type { NavigationDirection } from "../../model/navigationHistory.js";
import type { AgentId, TaskId, WorkspaceId } from "../../model/ids.js";
import type { TaskNumber } from "../../model/orchestrationNumbers.js";
import {
	agentOffers,
	ordinaryWorkspace,
	workspaceOffers,
} from "../../model/rowOffers.js";
import type { OrchestratorMode } from "../../model/orchestratorModes.js";
import type { TogglePlace, NavigationReason } from "../../model/intents.js";
import type { PrivacyPane } from "../../model/privacyPanes.js";
import type { BrowserOpener } from "../../model/fileOpeners.js";
import {
	browserCommandAvailable,
	tabInFront,
	isBrowserCommand,
	type BrowserCommandId,
} from "../../model/browserCommands.js";
import {
	AGENT_GRANTS,
	grantCommand,
	type AgentGrant,
} from "../../model/grants.js";
import { moveAgent, moveWorkspace } from "../../model/workspaceOrder.js";
import { formatDevhubLink } from "../../model/devhubLink.js";
import {
	commandById,
	isSelectEntryCommand,
	type CommandId,
} from "../../model/commands.js";
import type { FindAct } from "../../ipc/window.js";
import type { ZoomStep } from "../../model/terminalZoom.js";
import type { PageIntent, ContextWire } from "../../ipc/appShell.js";
import type { BrowserChromeWire } from "../../ipc/pageHost.js";
import type { Agent } from "../../model/agent.js";
import type { AppModel } from "../../model/appModel.js";
import type { Workspace } from "../../model/workspace.js";
import {
	agentLane,
	listedAgents,
	sidebarOrder,
	type SidebarRow,
	type SidebarSections,
	tabOrder,
	tabPosition,
	unreadByPerson,
	isOrchestratorsTab,
} from "../../model/sidebarOrder.js";

/**
 * The commands with nothing to resolve but whether they can be done now: the
 * act is the command, and it goes by the command's name.
 */
export type PlainCommandId =
	| "focus_sidebar"
	| "add_workspace"
	| "open_tab_picker"
	| "open_issue_picker"
	| "dismiss_alert"
	| "open_notification_history"
	| "reopen_closed"
	| "open_recently_closed"
	| "refresh_repositories"
	| "show_chord_help"
	| "open_settings"
	| "open_log"
	| "preview_color_theme"
	/**
	 * The Task Manager's window, and the Token Manager's below: away with it
	 * when it is in front.
	 */
	| "open_task_manager"
	| "open_token_manager"
	| "install_cli"
	| "import_from_browser"
	| "register_secret"
	| "migrate_secrets"
	| "restart_terminals"
	| "open_developer_tools"
	| "open_help"
	| "quit"
	| "orchestrator_recheck"
	| "orchestrator_start"
	| "clear_notification_history"
	| "orchestrator_request"
	| "orchestrator_memory"
	| "focus_status_bar"
	| "resume_picker"
	| "orchestrator_mode"
	| "open_command_line";

export type ChordEffect =
	| { readonly kind: PlainCommandId }
	/**
	 * A change of the model's and nothing more: the intent a press in the
	 * window raises, so a command, a drag and a row's menu change it alike.
	 */
	| { readonly kind: "intent"; readonly intent: PageIntent }
	/** Go there, and take the keyboard along (`KeyboardPlace.arrive`). */
	| {
			readonly kind: "select-context";
			readonly context: ContextWire;
			/**
			 * `"explicit"`: a jump to a place named by the key
			 * (`select_entry_*`). Absent: a step (`next_tab`/`previous_tab`).
			 */
			readonly reason?: NavigationReason;
	  }
	/**
	 * `show_terminal`, `show_browser`, `show_editor`, `show_group`: the
	 * Workspace selected, its tree on screen, and the keys in it — at its
	 * browser's tab in front, its Editor or its group chat, at their panes
	 * (`PagesShown.showWorkspacePage`).
	 */
	| {
			readonly kind: "show-workspace-page";
			readonly workspaceId: WorkspaceId;
			readonly page: WorkspacePage;
	  }
	| { readonly kind: "group-agent"; readonly agentId: AgentId }
	| { readonly kind: "browser-take-over"; readonly workspaceId: WorkspaceId }
	/**
	 * The Workspace's Editor shown with the keys, and its Markdown preview
	 * opened beside the current window or closed.
	 */
	| {
			readonly kind: "toggle-markdown-preview";
			readonly workspaceId: WorkspaceId;
	  }
	| {
			readonly kind: "open-editor-file-in-browser";
			readonly workspaceId: WorkspaceId;
			readonly where: BrowserOpener;
	  }
	| {
			readonly kind: "toggle-agent-grant";
			readonly agentId: AgentId;
			readonly grant: AgentGrant;
	  }
	| { readonly kind: "reset-agent-grants"; readonly agentId: AgentId }
	/**
	 * A browser pane's act (`BrowserCommandId`) on the page in front of the
	 * Workspace's browser; its owner says whether it took the key (`Esc`
	 * with nothing under way is the page's own).
	 */
	| {
			readonly kind: "browser";
			readonly workspaceId: WorkspaceId;
			readonly command: BrowserCommandId;
	  }
	/**
	 * Out to Scratch or the Orchestrator, or back: which selection to come back to
	 * is the model's to remember.
	 */
	| { readonly kind: "toggle-place"; readonly place: TogglePlace }
	| { readonly kind: "open-agent-picker"; readonly workspaceId: WorkspaceId }
	| { readonly kind: "open-agent-actions"; readonly agentId: AgentId }
	| { readonly kind: "rename-agent"; readonly agentId: AgentId }
	| { readonly kind: "close-agent"; readonly agentId: AgentId }
	| { readonly kind: "restart-agent"; readonly agentId: AgentId }
	/** Close it, and delete the worktree if that is what it is. */
	| { readonly kind: "close-workspace"; readonly workspaceId: WorkspaceId }
	| { readonly kind: "attach-container"; readonly workspaceId: WorkspaceId }
	| { readonly kind: "reopen-in-container"; readonly workspaceId: WorkspaceId }
	| {
			readonly kind: "open-container-terminal";
			readonly workspaceId: WorkspaceId;
	  }
	| { readonly kind: "terminal-scroll-mode"; readonly workspaceId: WorkspaceId }
	| { readonly kind: "manage-agent"; readonly agentId: AgentId }
	| { readonly kind: "open-privacy-settings"; readonly pane: PrivacyPane }
	| { readonly kind: "open-cli-in-terminal"; readonly agentId: AgentId }
	| { readonly kind: "toggle-direct-talk"; readonly agentId: AgentId }
	| { readonly kind: "retry-workspace"; readonly workspaceId: WorkspaceId }
	| { readonly kind: "locate-workspace"; readonly workspaceId: WorkspaceId }
	/**
	 * The task open over the board deleted, asked first
	 * (`main/orchestrator/taskDeletion.ts`): with its worktrees, or only the task.
	 */
	| {
			readonly kind: "delete-task";
			readonly taskId: TaskId;
			readonly worktree: boolean;
	  }
	| {
			readonly kind: "orchestrator-mode";
			readonly mode: OrchestratorMode;
	  }
	| { readonly kind: "orchestrator-restart"; readonly clean: boolean }
	/**
	 * The keys are in a Workspace's panes: the act is a `pane` line there,
	 * the one the `:` line and `devhub --tell pane` run.
	 */
	| { readonly kind: "pane-words"; readonly words: readonly string[] }
	| { readonly kind: "rename-tab" }
	/** The keys on what waits for an answer in the pane they are in (`shell/window/questionHere.ts`). */
	| { readonly kind: "focus-question" }
	| { readonly kind: "find-in-page"; readonly act: FindAct }
	| {
			readonly kind: "terminal-zoom";
			readonly direction: ZoomStep;
	  }
	| {
			readonly kind: "navigate-history";
			readonly direction: NavigationDirection;
	  }
	/**
	 * A `devhub:` link to what is selected, on the clipboard: canonical, or
	 * as Markdown with the place's name (`model/devhubLink.ts`).
	 */
	| {
			readonly kind: "copy-link";
			readonly link: string;
			readonly markdown: boolean;
	  };

/**
 * What a command is resolved on: the model, and what main's other parts know
 * beside it, each its owner's answer now.
 */
export interface CommandGround {
	readonly model: AppModel;
	readonly sidebar: SidebarSections<WorkspaceId>;
	readonly repositoryOf: RepositoryOf;
	readonly directOf: DirectOf;
	readonly orchestrated: (agentId: AgentId) => boolean;
	readonly silent: (workspaceId: WorkspaceId) => boolean;
	readonly recentlyClosed: number;
	/** Undefined: it is not on the board. */
	readonly taskNumber: (id: TaskId) => TaskNumber | undefined;
	readonly browser: BrowserChromeWire | undefined;
	/**
	 * The keys are in the selected Workspace's tree, not the Sidebar: there
	 * close, rename and the next and previous are the pane's and the tab's.
	 */
	readonly keysInPanes: boolean;
}

/**
 * Scratch, then the workspaces in sidebar order: neither the Orchestrator row
 * nor the Workspaces under it (`docs/orchestrator.md`, "The orchestrator's work
 * in the Sidebar").
 */
function sidebarEntries({ sidebar }: CommandGround): readonly SidebarRow[] {
	return [sidebar.scratch, ...sidebar.rows].map(
		(workspaceId): SidebarRow => ({ kind: "workspace", workspaceId }),
	);
}

/**
 * Every row of the tree, of both kinds, in the order it is drawn. The
 * Orchestrator row is not one of them (it has `toggle_orchestrator`); the
 * agents under it are. The Agent cycles stop at the Agents of it.
 */
function everyTab({ model, sidebar }: CommandGround): readonly SidebarRow[] {
	return tabOrder(sidebarOrder(sidebar).map((id) => model.rowsOf(id))).filter(
		(tab) => !isOrchestratorsTab(tab, model),
	);
}

function agentsOf(model: AppModel, id: WorkspaceId): readonly AgentId[] {
	return listedAgents(model.rowsOf(id).agents).map((agent) => agent.id);
}

export function copyLinkOf({
	model,
	taskNumber,
}: Pick<CommandGround, "model" | "taskNumber">): string | undefined {
	const context = model.selection.context;
	switch (context.kind) {
		case "agent":
			return formatDevhubLink({ kind: "agent", agent: context.agentId });
		case "workspace":
			return context.workspaceId === model.scratchWorkspaceId
				? undefined
				: formatDevhubLink({
						kind: "workspace",
						workspace: context.workspaceId,
					});
		case "orchestrator": {
			const view = model.orchestratorView;
			const number = view.kind === "task" ? taskNumber(view.id) : undefined;
			return formatDevhubLink(
				number === undefined
					? { kind: "orchestrator" }
					: { kind: "task", number },
			);
		}
	}
}

export function selectedAgent(model: AppModel): Agent | undefined {
	const context = model.selection.context;
	return context.kind === "agent" ? model.agent(context.agentId) : undefined;
}

/**
 * Nothing when that is Scratch, which does not close (it stops being Scratch at
 * midnight instead). File ▸ Close Workspace is enabled by it (`menu.ts`).
 */
function closeWorkspace(
	model: AppModel,
	workspace: Workspace | undefined,
): ChordEffect | undefined {
	return workspace && workspaceOffers("close_workspace", workspace, model)
		? { kind: "close-workspace", workspaceId: workspace.id }
		: undefined;
}

/**
 * To the first entry that is `wanted`, from wherever the selection is, a place
 * that is no entry of the ring included (`docs/window-and-pages.md`,
 * "The keyboard").
 *
 * Every entry is offered exactly once before it gives up, so a ring with
 * nothing wanted in it is a no-op rather than a loop.
 */
function step(
	ring: readonly SidebarRow[],
	from: ContextWire,
	direction: 1 | -1,
	wanted: (index: number) => boolean = () => true,
): ChordEffect | undefined {
	const current =
		(from.kind === "orchestrator" ? undefined : tabPosition(ring, from)) ??
		(direction === 1 ? -1 : ring.length);
	for (let offset = 1; offset <= ring.length; offset += 1) {
		const index = ringPlace(current + direction * offset, ring.length);
		if (wanted(index)) {
			return { kind: "select-context", context: ring[index] };
		}
	}
	return undefined;
}

export type WorkspacePage = Extract<
	PageKind,
	"terminal" | "browser" | "editor" | "group"
>;

const SHOWS = {
	show_terminal: "terminal",
	show_browser: "browser",
	show_editor: "editor",
	show_group: "group",
} as const satisfies Partial<Record<CommandId, WorkspacePage>>;

/** Whether a command has something to act on now: what a menu's row and a command's line are offered by. */
export function actsNow(commandId: CommandId, ground: CommandGround): boolean {
	return resolveChord(commandId, ground) !== undefined;
}

/**
 * Turn a command into the one thing it should do now, or nothing: no error, for
 * a red sentence would answer a keystroke that simply had nowhere to go.
 *
 * What a command needs is asked once, from the registry, before the switch, so
 * no case restates it.
 */
export function resolveChord(
	commandId: CommandId,
	ground: CommandGround,
): ChordEffect | undefined {
	const definition = commandById(commandId);
	if (!definition) return undefined;

	const { model } = ground;
	const workspace = model.selectedWorkspace();
	const agent = selectedAgent(model);
	if (ground.keysInPanes) {
		switch (commandId) {
			case "close_selection":
				// What the pane shows; the pane goes with the last thing it holds.
				return { kind: "pane-words", words: ["close", "focused", "--top"] };
			case "rename_selection":
				return { kind: "rename-tab" };
			case "next_tab":
				return { kind: "pane-words", words: ["tab", "next"] };
			case "previous_tab":
				return { kind: "pane-words", words: ["tab", "prev"] };
		}
	}
	if (definition.needs === "workspace" && !workspace) return undefined;
	if (definition.needs === "agent" && !agent) return undefined;

	if (isSelectEntryCommand(commandId)) {
		const entries = sidebarEntries(ground);
		// `ordinal` is the digit as typed: 0 is Scratch, 1 the first workspace.
		const entry = entries[definition.ordinal ?? 0];
		return entry
			? { kind: "select-context", context: entry, reason: "explicit" }
			: undefined;
	}

	if (isBrowserCommand(commandId)) {
		// The tab in front of the Workspace's browser, when its act would
		// do something there: the one predicate the toolbar's buttons read.
		const { browser } = ground;
		if (
			!workspace ||
			!browserCommandAvailable(
				commandId,
				browser,
				browser && tabInFront(browser),
			)
		)
			return undefined;
		return { kind: "browser", workspaceId: workspace.id, command: commandId };
	}

	switch (commandId) {
		case "forward_prefix":
			// Handled by the router before anything is resolved.
			return undefined;

		case "add_agent":
			return workspace?.canCreateAgent
				? { kind: "open-agent-picker", workspaceId: workspace.id }
				: undefined;

		case "send_agent_action":
			return agent
				? { kind: "open-agent-actions", agentId: agent.id }
				: undefined;

		case "rename_selection":
			return agent ? { kind: "rename-agent", agentId: agent.id } : undefined;

		case "mark_agent_unread":
			// `needs: "agent"` has already answered "is there one".
			return agent
				? { kind: "intent", intent: { kind: commandId, agentId: agent.id } }
				: undefined;

		case "close_selection": {
			// What a pane of a Workspace's tree shows is closed above.
			return agent
				? { kind: "close-agent", agentId: agent.id }
				: closeWorkspace(model, workspace);
		}

		case "restart_agent":
			return agent ? { kind: "restart-agent", agentId: agent.id } : undefined;

		case "open_cli_in_terminal":
			return agent !== undefined &&
				agentOffers(commandId, agent, model.orchestratorAgentId)
				? { kind: "open-cli-in-terminal", agentId: agent.id }
				: undefined;

		case "toggle_direct_talk":
			// The conversation's switch: on an Agent the Orchestrator answers
			// for (main refuses, and says why, one that is on no task).
			return agent !== undefined && ground.orchestrated(agent.id)
				? { kind: "toggle-direct-talk", agentId: agent.id }
				: undefined;

		case "close_workspace":
			return closeWorkspace(model, workspace);

		case "retry_workspace":
		case "locate_workspace":
			// The answers of a Workspace that is not available, and only then;
			// and the first, of one that could not be opened, or whose machine
			// does not answer.
			if (
				workspace?.state.kind !== "unavailable" &&
				!(
					commandId === "retry_workspace" &&
					(workspace?.state.kind === "failed" ||
						(workspace !== undefined && ground.silent(workspace.id)))
				)
			)
				return undefined;
			return {
				kind:
					commandId === "retry_workspace"
						? "retry-workspace"
						: "locate-workspace",
				workspaceId: workspace.id,
			};

		case "toggle_workspace_managed":
			// The small thing if you are standing on one, as Close is: the
			// selected Agent, else its Workspace, where its row's menu offers it.
			if (agent)
				return agentOffers(commandId, agent, model.orchestratorAgentId)
					? { kind: "manage-agent", agentId: agent.id }
					: undefined;
			if (!workspace || !workspaceOffers(commandId, workspace, model))
				return undefined;
			return {
				kind: "intent",
				intent: {
					kind: "set_workspace_managed",
					workspaceId: workspace.id,
					managed: true,
				},
			};

		case "detach_page":
			return workspace
				? { kind: "pane-words", words: ["detach", "focused"] }
				: undefined;

		case "toggle_broadcast":
			return workspace
				? { kind: "pane-words", words: ["broadcast", "toggle"] }
				: undefined;

		case "terminal_scroll_mode":
			return workspace
				? { kind: "terminal-scroll-mode", workspaceId: workspace.id }
				: undefined;

		case "attach_container":
		case "detach_container":
		case "reopen_in_container":
		case "open_container_terminal":
			if (!workspace || !workspaceOffers(commandId, workspace, model))
				return undefined;
			if (commandId === "attach_container") {
				return { kind: "attach-container", workspaceId: workspace.id };
			}
			if (commandId === "reopen_in_container") {
				return { kind: "reopen-in-container", workspaceId: workspace.id };
			}
			return commandId === "detach_container"
				? {
						kind: "intent",
						intent: {
							kind: "set_workspace_container",
							workspaceId: workspace.id,
						},
					}
				: { kind: "open-container-terminal", workspaceId: workspace.id };

		case "reopen_closed":
		case "open_recently_closed":
			if (ground.recentlyClosed === 0) return undefined;
			return { kind: commandId };

		case "toggle_sidebar":
			return { kind: "intent", intent: { kind: commandId } };

		case "open_files_privacy_settings":
			return { kind: "open-privacy-settings", pane: "files_and_folders" };

		case "open_full_disk_access_settings":
			return { kind: "open-privacy-settings", pane: "full_disk_access" };

		case "toggle_keep_awake":
			return {
				kind: "intent",
				intent: { kind: "keep_awake", on: !model.keepAwake },
			};
		case "orchestrator_start":
			// Before there is one: once it runs, restarting is its own command.
			return model.orchestratorAgentId === undefined
				? { kind: commandId }
				: undefined;
		case "orchestrator_recheck":
			// The board's rule: only while an orchestrator runs.
			return model.orchestratorAgentId === undefined
				? undefined
				: { kind: commandId };
		case "delete_task":
		case "delete_task_and_worktree": {
			const taskId = model.taskInView();
			return taskId === undefined
				? undefined
				: {
						kind: "delete-task",
						taskId,
						worktree: commandId === "delete_task_and_worktree",
					};
		}
		case "orchestrator_full":
			return { kind: "orchestrator-mode", mode: "full" };
		case "orchestrator_saving":
			return { kind: "orchestrator-mode", mode: "saving" };
		case "orchestrator_off":
			return { kind: "orchestrator-mode", mode: "off" };
		case "orchestrator_restart":
		case "orchestrator_clean_restart":
			if (model.orchestratorAgentId === undefined) return undefined;
			return {
				kind: "orchestrator-restart",
				clean: commandId === "orchestrator_clean_restart",
			};

		case "copy_link":
		case "copy_markdown_link": {
			const link = copyLinkOf(ground);
			return link === undefined
				? undefined
				: {
						kind: "copy-link",
						link,
						markdown: commandId === "copy_markdown_link",
					};
		}

		case "focus_question":
			return { kind: "focus-question" };
		case "find_in_page":
			return { kind: "find-in-page", act: "open" };
		case "find_in_page_next":
			return { kind: "find-in-page", act: "next" };
		case "find_in_page_previous":
			return { kind: "find-in-page", act: "previous" };

		case "terminal_zoom_in":
			return { kind: "terminal-zoom", direction: "in" };
		case "terminal_zoom_out":
			return { kind: "terminal-zoom", direction: "out" };
		case "terminal_zoom_reset":
			return { kind: "terminal-zoom", direction: "reset" };

		case "navigate_back":
		case "navigate_forward": {
			const direction = commandId === "navigate_forward" ? "forward" : "back";
			return model.canNavigate(direction)
				? { kind: "navigate-history", direction }
				: undefined;
		}

		case "focus_editor":
			return {
				kind: "show-workspace-page",
				workspaceId: workspace?.id ?? model.scratchWorkspaceId,
				page: "editor",
			};

		case "browser_take_over":
			if (!workspace) return undefined;
			return { kind: "browser-take-over", workspaceId: workspace.id };

		case "browser_access_full_session":
		case "browser_access_private":
		case "browser_access_send_files":
		case "browser_access_receive_files":
		case "browser_access_fill_logins":
		case "agent_access_secrets_for_programs":
		case "agent_access_ssh":
		case "agent_access_ask_agents":
			// The selected Agent's own grant: each Agent has its own.
			return agent
				? {
						kind: "toggle-agent-grant",
						agentId: agent.id,
						grant: AGENT_GRANTS.find((one) => grantCommand(one) === commandId)!,
					}
				: undefined;

		case "agent_access_reset":
			return agent
				? { kind: "reset-agent-grants", agentId: agent.id }
				: undefined;

		case "toggle_markdown_preview":
			if (!workspace) return undefined;
			return { kind: "toggle-markdown-preview", workspaceId: workspace.id };

		case "open_in_builtin_browser":
		case "open_in_system_browser":
			if (!workspace) return undefined;
			return {
				kind: "open-editor-file-in-browser",
				workspaceId: workspace.id,
				where: commandId === "open_in_builtin_browser" ? "builtin" : "system",
			};

		case "show_terminal":
		case "show_browser":
		case "show_editor":
		case "show_group":
			if (!workspace) return undefined;
			return {
				kind: "show-workspace-page",
				workspaceId: workspace.id,
				page: SHOWS[commandId],
			};

		case "group_agent":
			return agent ? { kind: "group-agent", agentId: agent.id } : undefined;

		case "toggle_scratch":
			// Ungated: the model holds the memory this turns on, and on Scratch with
			// nothing remembered it is a no-op there.
			return { kind: "toggle-place", place: "scratch" };

		case "toggle_orchestrator":
			// The screen is there with or without an orchestrator assigned (without one
			// it offers Start).
			return { kind: "toggle-place", place: "orchestrator" };

		case "toggle_workspace_agent": {
			if (!workspace) return undefined;
			if (agent)
				return {
					kind: "select-context",
					context: { kind: "workspace", workspaceId: workspace.id },
				};
			const last =
				model.lastAgentIn(workspace.id) ?? agentsOf(model, workspace.id)[0];
			return last === undefined
				? undefined
				: {
						kind: "select-context",
						context: { kind: "agent", agentId: last },
					};
		}

		case "next_workspace":
		case "previous_workspace": {
			const direction = commandId === "next_workspace" ? 1 : -1;
			const entries = sidebarEntries(ground);
			if (entries.length < 2) return undefined;
			// From wherever the selection is, the workspace it belongs to — an
			// Agent is somewhere in this ring even though it is not a row of it.
			return step(
				entries,
				workspace === undefined
					? model.selection.context
					: { kind: "workspace", workspaceId: workspace.id },
				direction,
			);
		}

		case "next_agent":
		case "previous_agent":
		case "next_unread_agent":
		case "previous_unread_agent": {
			const forwards =
				commandId === "next_agent" || commandId === "next_unread_agent";
			const onlyUnread =
				commandId === "next_unread_agent" ||
				commandId === "previous_unread_agent";
			// The tree rather than the Agents alone, so that an editor steps from its
			// own row, not from the Agent `toggle_workspace_agent` would toggle to; only
			// the Agents are stops.
			const tabs = everyTab(ground);
			const owedLook = (id: AgentId): boolean => {
				const one = model.agent(id);
				return (
					one !== undefined &&
					unreadByPerson(one, ground.directOf(id)) !== undefined
				);
			};
			return step(tabs, model.selection.context, forwards ? 1 : -1, (index) => {
				const entry = tabs[index];
				return (
					entry.kind === "agent" && (!onlyUnread || owedLook(entry.agentId))
				);
			});
		}

		case "move_entry_up":
		case "move_entry_down": {
			// What is selected may be nothing that moves: Scratch is always first.
			const direction = commandId === "move_entry_up" ? -1 : 1;
			const context = model.selection.context;
			if (
				context.kind === "orchestrator" ||
				(context.kind === "workspace" &&
					!ordinaryWorkspace(context.workspaceId, model))
			) {
				return undefined;
			}
			if (context.kind === "agent") {
				if (!workspace) return undefined;
				const order = moveAgent(
					agentsOf(model, workspace.id),
					agentLane(
						{
							id: workspace.id,
							agents: model.rowsOf(workspace.id).agents.map((agent) => ({
								id: agent.id,
								parentId: agent.parentId,
								managed: model.agent(agent.id)?.managed,
								direct: ground.directOf(agent.id),
							})),
						},
						context.agentId,
						model,
					),
					context.agentId,
					direction,
				);
				return order === undefined
					? undefined
					: {
							kind: "intent",
							intent: {
								kind: "reorder_agents",
								workspaceId: workspace.id,
								order,
							},
						};
			}
			const order = moveWorkspace(
				ground.sidebar.rows.flatMap((id) => model.workspace(id) ?? []),
				(one) => ground.repositoryOf(one.id),
				context.workspaceId,
				direction,
			);
			return order === undefined
				? undefined
				: { kind: "intent", intent: { kind: "reorder_workspaces", order } };
		}

		case "next_tab":
		case "previous_tab": {
			const direction = commandId === "next_tab" ? 1 : -1;
			const tabs = everyTab(ground);
			if (tabs.length < 2) return undefined;
			return step(tabs, model.selection.context, direction);
		}

		default:
			return { kind: commandId };
	}
}
