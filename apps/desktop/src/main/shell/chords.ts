/**
 * A chord's second stroke, resolved against the model.
 *
 * **The table and the reasoning behind it are in `model/commands.ts`.** That is
 * the one source of truth: every command's id, its label, what it needs and the
 * keys DevHub ships it under. This file has no table of its own — it turns a
 * command id into the one thing that command should do *now*, given what is
 * selected, and answers "nothing" when there is nothing to act on.
 *
 * Keeping the two apart is what lets the configuration file, the Settings
 * window and the help overlay read the same list the dispatcher runs from. It
 * used to be one file with the keys and the behaviour inlined together, which
 * had exactly one reader and could not have had a second.
 *
 * # The three lists
 *
 * The sidebar is a tree, and three of these commands step through it at
 * different levels. All three orders are computed here, from one projection, so
 * `Cmd+Q 2` and two presses of `Cmd+Q Cmd+N` cannot disagree about what the
 * list is:
 *
 * The workspaces arrive already in the order the sidebar draws them — the
 * projection puts them in it (`model/workspaceOrder.ts`) — so none of the
 * three sorts anything. They used to walk the order folders happened to be
 * opened in while the sidebar drew worktrees grouped under their repository,
 * which made every one of these cycles jump around the list on screen.
 *
 * - `sidebarEntries` — Scratch, then the workspaces. What a digit names (0 is Scratch).
 * - `everyAgent` — every Agent there is, in sidebar order, across workspaces.
 *   `Cmd+Q ]` stops at each of them and `Cmd+Q }` at the unread ones, both
 *   walking the tree below from the selection's own row, so that an editor
 *   steps from where it is drawn, and so the filtered cycle cannot disagree
 *   with the whole one about the order.
 * - `everyTab` — every row of the tree in order, of both kinds.
 */

import type { TogglePlace } from "../../model/intents.js";
import type { PrivacyPane } from "../../model/macPrivacy.js";
import type { BrowserOpener } from "../../model/fileOpeners.js";
import {
	browserCommandAvailable,
	isBrowserCommand,
	type BrowserCommandId,
} from "../../model/browserCommands.js";
import { type TerminalAccess } from "../../model/terminalModes.js";
import { type AgentGrant } from "../../model/browserAccess.js";
import { moveAgent, moveWorkspace } from "../../model/workspaceOrder.js";
import { formatDevhubLink } from "../../model/devhubLink.js";
import { agentContinuation } from "../../model/domain.js";
import {
	commandById,
	isSelectEntryCommand,
	type CommandId,
} from "../../model/commands.js";
import type { TerminalZoomDirection } from "../../model/terminalZoom.js";
import type {
	AgentWire,
	AppSnapshotWire,
	NavigationContext,
	WorkspaceWire,
} from "../../ipc/appShell.js";
import {
	sidebarOrder,
	sidebarWorkspaces,
	type TabOf,
	tabOrder,
	tabPosition,
} from "../../ipc/appShell.js";

/**
 * One keystroke as the main process sees it.
 *
 * `key` is the character it produced, or the name of a key that produces none
 * — and nothing at all for a key that arrived with neither, which completes no
 * chord (see `strokeKey`). `shift` is the raw flag, still needed by the editing
 * keys and by a named key; `code` is here for the few questions only the
 * physical key answers — whether this was a bare modifier, and the zoom keys.
 */
export interface KeyStroke {
	readonly key: string | undefined;
	readonly code: string;
	readonly command: boolean;
	readonly control: boolean;
	readonly option: boolean;
	readonly shift: boolean;
	readonly isAutoRepeat: boolean;
}

/**
 * What running a chord comes to, once it has been resolved against the model.
 *
 * Every one of these is something DevHub can already be asked for by pointing
 * at it — a menu item, a sidebar button, a row's context menu — which is the
 * point: a chord is another way to raise a command DevHub has, never a second
 * implementation of one.
 */
export type ChordEffect =
	| {
			readonly kind: "select-context";
			readonly context: NavigationContext;
			/**
			 * `"explicit"`: a jump to a place named by the key — `Cmd+Q 0`–`9` —
			 * which is a place in Back and Forward at once, as a link is.
			 * Absent is stepping (`Cmd+Q N`/`P`): passing over places.
			 */
			readonly reason?: "explicit";
	  }
	/**
	 * `show_terminal`, `show_browser`, `show_editor`: the Workspace selected,
	 * its tree on screen, and the keys in it — at its browser's tab in front
	 * or its Editor, at their panes (`AppController.showWorkspacePage`).
	 */
	| {
			readonly kind: "show-workspace-page";
			readonly workspaceId: string;
			readonly page: WorkspacePage;
	  }
	| { readonly kind: "browser-take-over"; readonly workspaceId: string }
	/**
	 * The Workspace's Editor shown with the keys, and its Markdown preview
	 * opened beside the current window or closed.
	 */
	| {
			readonly kind: "toggle-markdown-preview";
			readonly workspaceId: string;
	  }
	/**
	 * The Workspace's Editor's current file, an HTML one, opened in its
	 * built-in browser or the system browser (`model/fileOpeners.ts`).
	 */
	| {
			readonly kind: "open-editor-file-in-browser";
			readonly workspaceId: string;
			readonly where: BrowserOpener;
	  }
	/** One grant of an Agent's, checked or unchecked (`model/browserAccess.ts`). */
	| {
			readonly kind: "toggle-agent-grant";
			readonly agentId: string;
			readonly grant: AgentGrant;
	  }
	/**
	 * A browser pane's act (`BrowserCommandId`) on the page in front of the
	 * Workspace's browser; its owner says whether it took the key (`Esc`
	 * with nothing under way is the page's own).
	 */
	| {
			readonly kind: "browser";
			readonly workspaceId: string;
			readonly command: BrowserCommandId;
	  }
	| { readonly kind: "toggle-terminal-agents"; readonly workspaceId: string }
	| {
			readonly kind: "set-terminal-access";
			readonly workspaceId: string;
			readonly access: TerminalAccess;
	  }
	/** Close the terminal pane with the keyboard, and its session with it. */
	/**
	 * Put the keyboard on the Sidebar's selected row.
	 *
	 * The one effect that moves focus into DevHub's own chrome rather than
	 * acting on the model. Everything the Sidebar can do with a keyboard was
	 * already written and none of it could be reached; this is the door.
	 */
	| { readonly kind: "focus-sidebar" }
	/** The Sidebar as its icon rail, or back to its width. */
	| { readonly kind: "toggle-sidebar" }
	/**
	 * Out to Scratch or the Orchestrator, or back to wherever the jump out
	 * started.
	 *
	 * The one move that carries no target beyond the place: which selection
	 * to come back to is a thing only the model remembers, because it is
	 * written down by this command and by nothing else, and a snapshot of what
	 * is on screen cannot say where somebody was before it.
	 */
	| { readonly kind: "toggle-place"; readonly place: TogglePlace }
	| { readonly kind: "open-workspace-picker" }
	| { readonly kind: "open-tab-picker" }
	| { readonly kind: "open-agent-picker"; readonly workspaceId: string }
	| { readonly kind: "open-issue-picker" }
	| { readonly kind: "open-agent-actions"; readonly agentId: string }
	| { readonly kind: "rename-agent"; readonly agentId: string }
	| { readonly kind: "mark-agent-unread"; readonly agentId: string }
	/** Whichever failure is on screen in whichever window is in front. */
	| { readonly kind: "dismiss-alert" }
	/** The notification history: the toasts this run (`notificationHistory.ts`). */
	| { readonly kind: "open-notification-history" }
	| { readonly kind: "close-agent"; readonly agentId: string }
	| { readonly kind: "restart-agent"; readonly agentId: string }
	/** Close it, and delete the worktree if that is what it is. */
	| { readonly kind: "close-workspace"; readonly workspaceId: string }
	/** Put it under the orchestrator's management. */
	| { readonly kind: "manage-workspace"; readonly workspaceId: string }
	/** Choose a container on its machine to attach (`DevHub: Attach Container…`). */
	| { readonly kind: "attach-container"; readonly workspaceId: string }
	/** Its toolchain is the machine again (`DevHub: Detach Container`). */
	| { readonly kind: "detach-container"; readonly workspaceId: string }
	| { readonly kind: "reopen-in-container"; readonly workspaceId: string }
	/** A window of its terminal in the container (`DevHub: Open Container Terminal`). */
	| { readonly kind: "open-container-terminal"; readonly workspaceId: string }
	| { readonly kind: "terminal-scroll-mode"; readonly workspaceId: string }
	/** Hand the Agent to the orchestrator. */
	| { readonly kind: "manage-agent"; readonly agentId: string }
	/**
	 * Stop this Workspace's VS Code (`Cmd+Q Shift+E`): closed as a long frozen
	 * one is discarded, back to the placeholder Enter starts it from.
	 */
	/** The newest of what was closed, opened again (`model/recentlyClosed.ts`). */
	| { readonly kind: "reopen-closed" }
	/** What was closed lately, as a list to choose from. */
	| { readonly kind: "open-recently-closed" }
	/**
	 * The rows, in the order the person has just put them.
	 *
	 * The whole list and not "this one moved there", because that is what the
	 * intent carries and what the model stores — and because the rule that
	 * produced it (`model/workspaceOrder.ts`) has already been applied here,
	 * against the same projection the Sidebar drew. `workspaceId` says which
	 * list: absent for the top-level rows, present for that workspace's Agents.
	 */
	| {
			readonly kind: "reorder-entries";
			readonly workspaceId?: string;
			readonly order: readonly string[];
	  }
	| { readonly kind: "refresh-repositories" }
	| { readonly kind: "open-chord-help" }
	| { readonly kind: "open-settings" }
	/** Main's log file (`diagnostics/mainLog.ts`), in the Mac's viewer. */
	| { readonly kind: "open-log" }
	/** A pane of macOS's privacy settings (`model/macPrivacy.ts`). */
	| { readonly kind: "open-privacy-settings"; readonly pane: PrivacyPane }
	| { readonly kind: "preview-color-theme" }
	| { readonly kind: "open-task-manager" }
	| { readonly kind: "open-token-manager" }
	/** Put the `devhub` launcher on the PATH (`cli/install.ts`). */
	| { readonly kind: "install-cli" }
	| { readonly kind: "import-from-browser" }
	/** The clipboard into DevHub's store, at a reference asked for. */
	| { readonly kind: "save-clipboard-as-secret" }
	/** The old secrets moved to references (`secrets/migrate.ts`). */
	| { readonly kind: "migrate-secrets" }
	| { readonly kind: "restart-terminals" }
	| { readonly kind: "continue-agent"; readonly agentId: string }
	| { readonly kind: "toggle-direct-talk"; readonly agentId: string }
	| { readonly kind: "retry-workspace"; readonly workspaceId: string }
	| { readonly kind: "locate-workspace"; readonly workspaceId: string }
	| { readonly kind: "keep-awake"; readonly on: boolean }
	| { readonly kind: "open-developer-tools" }
	| { readonly kind: "open-help" }
	| { readonly kind: "quit" }
	| { readonly kind: "orchestrator-recheck" }
	| { readonly kind: "orchestrator-start" }
	| { readonly kind: "clear-notification-history" }
	/**
	 * The task open over the board deleted, asked first
	 * (`main/shell/taskDeletion.ts`): with its worktrees, or only the task.
	 */
	| {
			readonly kind: "delete-task";
			readonly taskId: number;
			readonly worktree: boolean;
	  }
	/** The Orchestrator screen, with its request composer open. */
	| { readonly kind: "orchestrator-request" }
	| { readonly kind: "orchestrator-memory" }
	/** The Orchestrator's mode, as the person chooses it. */
	| {
			readonly kind: "orchestrator-mode";
			readonly mode: "full" | "saving" | "off";
	  }
	/** The keys on the window's status bar. */
	| { readonly kind: "focus-status-bar" }
	/** The last picker closed, opened as it was. */
	| { readonly kind: "resume-picker" }
	/** The picker on the Orchestrator's modes (the status bar's mode item). */
	| { readonly kind: "orchestrator-mode-pick" }
	/** The Orchestrator row's 再起動 / クリーン再起動 (`orchestrator/restart.ts`). */
	| { readonly kind: "orchestrator-restart"; readonly clean: boolean }
	/** Every command, by name: the registry as a picker. */
	| { readonly kind: "open-command-line" }
	/**
	 * The keys are in a Workspace's panes: the act is a `pane` line there,
	 * the one the `:` line and `devhub --tell pane` run.
	 */
	| { readonly kind: "pane-words"; readonly words: readonly string[] }
	/** Name the tab on screen in the Workspace's panes: asked, then `pane tab rename`. */
	| { readonly kind: "rename-tab" }
	/** Back or Forward through the places the window has shown. */
	| {
			/** The Agent panes' zoom (`model/terminalZoom.ts`). */
			readonly kind: "terminal-zoom";
			readonly direction: TerminalZoomDirection;
	  }
	| {
			readonly kind: "navigate-history";
			readonly direction: "back" | "forward";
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
 * The Orchestrator row's Workspace, the Workspaces under it, Scratch, then
 * the workspaces in sidebar order. See `sidebarOrder`.
 */
function orderedWorkspaces(
	snapshot: AppSnapshotWire,
): readonly WorkspaceWire[] {
	return sidebarOrder(sidebarWorkspaces(snapshot));
}

function scratchContext(snapshot: AppSnapshotWire): NavigationContext {
	return { kind: "workspace", workspaceId: snapshot.scratchWorkspaceId };
}

/**
 * Scratch, then the workspaces in sidebar order. What a digit names (0 is
 * Scratch); the Orchestrator row has `Cmd+Q Shift+O` and no digit, and
 * neither have the Workspaces under it (`sidebarWorkspaces`' `managed`): the
 * digits are the person's own places, and the orchestrator's come and go.
 */
function sidebarEntries(
	snapshot: AppSnapshotWire,
): readonly TabOf<string, string>[] {
	const { scratch, rows } = sidebarWorkspaces(snapshot);
	return [scratch, ...rows].map(
		(workspace): TabOf<string, string> => ({
			kind: "workspace",
			workspaceId: workspace.id,
		}),
	);
}

/**
 * Every Agent there is, in sidebar order.
 *
 * Across workspaces, deliberately: an Agent is the unit of work, and which
 * folder it happens to be rooted in is not what somebody stepping through them
 * is choosing between. Confining the cycle to one workspace made `]` stop dead
 * at a boundary that means nothing to the person pressing it.
 */
function everyAgent(snapshot: AppSnapshotWire): readonly AgentWire[] {
	return orderedWorkspaces(snapshot).flatMap((workspace) => workspace.agents);
}

/**
 * Every row of the tree, of both kinds, in the order it is drawn. The
 * Orchestrator row is not one of them (it has `Cmd+Q Shift+O`); the agents
 * under it are.
 */
function everyTab(snapshot: AppSnapshotWire): readonly TabOf<string, string>[] {
	return tabOrder(orderedWorkspaces(snapshot)).filter((tab) =>
		tab.kind === "workspace"
			? tab.workspaceId !== snapshot.orchestratorWorkspaceId
			: tab.agentId !== snapshot.orchestratorAgentId,
	);
}

/**
 * The workspace the selection is in, whether a row or one of its agents. The
 * Orchestrator row is its Workspace's row (`orchestratorWorkspaceId`), as
 * Scratch's row is Scratch's: its board's Terminal and Editor tabs are that
 * Workspace's pages, so a command on the Workspace in view acts on it there
 * as from any Workspace's terminal or editor.
 */
export function selectedWorkspace(
	snapshot: AppSnapshotWire,
): WorkspaceWire | undefined {
	const context = snapshot.selection.context;
	return snapshot.workspaces.find((workspace) =>
		context.kind === "workspace"
			? workspace.id === context.workspaceId
			: context.kind === "agent"
				? workspace.agents.some((agent) => agent.id === context.agentId)
				: workspace.id === snapshot.orchestratorWorkspaceId,
	);
}

/**
 * The link `Cmd+Q Y` copies: the selected Agent, the selected Workspace, or
 * on the Orchestrator row the task open over its board, else the row. Not
 * Scratch: it is today's folder, and a link to it would name another one
 * tomorrow.
 */
export function copyLinkOf(snapshot: AppSnapshotWire): string | undefined {
	const context = snapshot.selection.context;
	switch (context.kind) {
		case "agent":
			return formatDevhubLink({ kind: "agent", agent: context.agentId });
		case "workspace":
			return context.workspaceId === snapshot.scratchWorkspaceId
				? undefined
				: formatDevhubLink({
						kind: "workspace",
						workspace: context.workspaceId,
					});
		case "orchestrator": {
			const view = snapshot.orchestratorView?.view;
			return formatDevhubLink(
				view?.kind === "task"
					? { kind: "task", id: view.id }
					: { kind: "orchestrator" },
			);
		}
	}
}

/**
 * The task open over the board while the Orchestrator row is selected: its
 * page, or its node's popover (`t12`). What `delete_task` acts on, as
 * `copyLinkOf` reads it.
 */
export function taskInView(snapshot: AppSnapshotWire): number | undefined {
	if (snapshot.selection.context.kind !== "orchestrator") return undefined;
	const view = snapshot.orchestratorView?.view;
	if (view?.kind === "task") return view.id;
	const ref = view?.kind === "graph" ? view.popover : undefined;
	const id = ref === undefined ? undefined : /^t([1-9]\d*)$/u.exec(ref)?.[1];
	return id === undefined ? undefined : Number(id);
}

/** The Agent the selection is on, or nothing when it is on a row. */
function selectedAgent(snapshot: AppSnapshotWire): AgentWire | undefined {
	const context = snapshot.selection.context;
	if (context.kind !== "agent") return undefined;
	return everyAgent(snapshot).find((agent) => agent.id === context.agentId);
}

/**
 * Close the workspace the selection is in — nothing, when that is Scratch,
 * which does not close (it stops being Scratch at midnight instead). The same
 * rule File ▸ Close Workspace reads in `menu.ts`.
 */
function closeWorkspace(
	snapshot: AppSnapshotWire,
	workspace: WorkspaceWire | undefined,
): ChordEffect | undefined {
	if (
		!workspace ||
		workspace.id === snapshot.scratchWorkspaceId ||
		workspace.id === snapshot.orchestratorWorkspaceId
	) {
		return undefined;
	}
	return { kind: "close-workspace", workspaceId: workspace.id };
}

function wrap(index: number, length: number): number {
	return ((index % length) + length) % length;
}

/**
 * Step through a ring, from wherever the selection is in it.
 *
 * One function for every cycle, because they differ only in what the ring holds
 * and which of its entries count. Every caller steps from somewhere that is in
 * its ring — the Agent cycle walks the whole tree, so that every tab, an
 * editor's row included, steps from its own place in it — so a starting point
 * the ring does not hold is a broken snapshot, not a case (`tabPosition`).
 *
 * `wanted` is what makes `}` a narrowing of `]` rather than a second cycle: the
 * same ring, from the same place, in the same direction, stopping at the first
 * entry that qualifies. Every entry is offered exactly once before it gives up,
 * so a ring with nothing wanted in it is a no-op rather than a loop.
 */
function step(
	ring: readonly TabOf<string, string>[],
	from: NavigationContext,
	direction: 1 | -1,
	wanted: (index: number) => boolean = () => true,
): ChordEffect | undefined {
	// From the Orchestrator row, which is in no ring: as if from just before
	// the first entry (forward) or just after the last (back).
	const current =
		from.kind === "orchestrator"
			? direction === 1
				? -1
				: ring.length
			: tabPosition(ring, from);
	for (let offset = 1; offset <= ring.length; offset += 1) {
		const index = wrap(current + direction * offset, ring.length);
		if (wanted(index)) {
			return { kind: "select-context", context: ring[index] };
		}
	}
	return undefined;
}

/**
 * Turn a command into the one thing it should do now, or nothing.
 *
 * Nothing is a real answer: `Cmd+Q }` with no Agents running, or `Cmd+Q 7` with
 * three workspaces open, is a no-op. Raising an error for it would put a red
 * sentence on screen for a keystroke that simply had nowhere to go.
 *
 * What a command needs is asked once, from the registry, before the switch — so
 * no case restates it and no command added later can forget to.
 */
/**
 * What `show_terminal`, `show_browser` and `show_editor` show of a
 * Workspace: its tree, its browser's tab in front, its Editor.
 */
export type WorkspacePage = "terminal" | "browser" | "editor";

export function resolveChord(
	commandId: CommandId,
	snapshot: AppSnapshotWire,
): ChordEffect | undefined {
	const definition = commandById(commandId);
	if (!definition) return undefined;

	const workspace = selectedWorkspace(snapshot);
	const agent = selectedAgent(snapshot);
	// Keys act on what has them: in a Workspace's tree, close, rename and
	// the next and previous are the pane's and the tab's.
	if (
		snapshot.keysInPanes === true &&
		snapshot.selection.context.kind !== "agent"
	) {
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
		const entries = sidebarEntries(snapshot);
		// `ordinal` is the digit as typed: 0 is Scratch, 1 the first workspace.
		const entry = entries[definition.ordinal ?? 0];
		return entry
			? { kind: "select-context", context: entry, reason: "explicit" }
			: undefined;
	}

	if (isBrowserCommand(commandId)) {
		// The page in front of the Workspace's browser, when its act would
		// do something there: the one predicate the toolbar's buttons read.
		if (!workspace || !browserCommandAvailable(commandId, snapshot.browserPage))
			return undefined;
		return { kind: "browser", workspaceId: workspace.id, command: commandId };
	}

	switch (commandId) {
		case "forward_prefix":
			// Handled by the router before anything is resolved.
			return undefined;

		case "add_workspace":
			return { kind: "open-workspace-picker" };

		case "open_tab_picker":
			return { kind: "open-tab-picker" };

		case "add_agent":
			// A workspace that says it cannot start an Agent — it is closing, or
			// unavailable — is not asked to. The chord is a no-op.
			return workspace?.canCreateAgent
				? { kind: "open-agent-picker", workspaceId: workspace.id }
				: undefined;

		case "open_issue_picker":
			return { kind: "open-issue-picker" };

		case "send_agent_action":
			return agent
				? { kind: "open-agent-actions", agentId: agent.id }
				: undefined;

		case "rename_selection":
			return agent ? { kind: "rename-agent", agentId: agent.id } : undefined;

		case "mark_agent_unread":
			// `needs: "agent"` has already answered "is there one".
			return agent
				? { kind: "mark-agent-unread", agentId: agent.id }
				: undefined;

		case "close_selection": {
			// The small thing if you are standing on one, the big thing if you are
			// not. `close_workspace` is the same second half, under its own key.
			// A pane of a Workspace's tree is closed above.
			return agent
				? { kind: "close-agent", agentId: agent.id }
				: closeWorkspace(snapshot, workspace);
		}

		case "restart_agent":
			return agent ? { kind: "restart-agent", agentId: agent.id } : undefined;

		case "continue_in_terminal":
		case "continue_in_gui":
			// The row menu's rule (`agentContinuation`): the other presentation
			// of a healthy Agent DevHub follows.
			return agent !== undefined &&
				agentContinuation(agent) ===
					(commandId === "continue_in_terminal" ? "terminal" : "gui")
				? { kind: "continue-agent", agentId: agent.id }
				: undefined;

		case "toggle_direct_talk":
			// The conversation's switch: on an Agent the Orchestrator answers
			// for, or one in direct talk now (main refuses, and says why, one
			// that is on no task).
			return agent !== undefined &&
				(agent.direct === true || agent.managed === true)
				? { kind: "toggle-direct-talk", agentId: agent.id }
				: undefined;

		case "close_workspace":
			return closeWorkspace(snapshot, workspace);

		case "retry_workspace":
		case "locate_workspace":
			// The answers of a Workspace that is not available, and only then.
			if (workspace?.state.kind !== "unavailable") return undefined;
			return {
				kind:
					commandId === "retry_workspace"
						? "retry-workspace"
						: "locate-workspace",
				workspaceId: workspace.id,
			};

		case "toggle_workspace_managed":
			// The small thing if you are standing on one, as Close is: the
			// selected Agent (`agentMenuItems`' rule: never the orchestrator),
			// else its Workspace. One managed already has nothing to do: the
			// person never takes one out.
			if (agent) {
				if (agent.id === snapshot.orchestratorAgentId || agent.managed === true)
					return undefined;
				return { kind: "manage-agent", agentId: agent.id };
			}
			// The rule the row menu reads (`workspaceMenuItems`): Scratch and
			// the Orchestrator row's own are rows of their own.
			if (
				!workspace ||
				workspace.id === snapshot.scratchWorkspaceId ||
				workspace.id === snapshot.orchestratorWorkspaceId ||
				workspace.managed === true
			)
				return undefined;
			return { kind: "manage-workspace", workspaceId: workspace.id };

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
			// The rule the row menu reads (`workspaceMenuItems`): Scratch and
			// the Orchestrator row's own have no toolchain of their own.
			if (
				!workspace ||
				workspace.id === snapshot.scratchWorkspaceId ||
				workspace.id === snapshot.orchestratorWorkspaceId
			)
				return undefined;
			if (commandId === "attach_container") {
				return { kind: "attach-container", workspaceId: workspace.id };
			}
			if (commandId === "reopen_in_container") {
				return { kind: "reopen-in-container", workspaceId: workspace.id };
			}
			if (workspace.container === undefined) return undefined;
			return commandId === "detach_container"
				? { kind: "detach-container", workspaceId: workspace.id }
				: { kind: "open-container-terminal", workspaceId: workspace.id };

		case "reopen_closed":
		case "open_recently_closed":
			// Main keeps the stack; a snapshot that does not say how long it is
			// offers the command and main decides, the way history does.
			if (snapshot.recentlyClosed === 0) return undefined;
			return commandId === "reopen_closed"
				? { kind: "reopen-closed" }
				: { kind: "open-recently-closed" };

		case "refresh_repositories":
			return { kind: "refresh-repositories" };

		case "focus_sidebar":
			return { kind: "focus-sidebar" };

		case "toggle_sidebar":
			return { kind: "toggle-sidebar" };

		case "dismiss_alert":
			// Whether anything is showing is a fact about a page, not about the
			// model, so it is not decidable here. The page answers with nothing
			// when it has nothing to put away.
			return { kind: "dismiss-alert" };

		case "clear_notification_history":
			return { kind: "clear-notification-history" };

		case "open_notification_history":
			return { kind: "open-notification-history" };

		case "open_settings":
			return { kind: "open-settings" };

		case "open_log":
			return { kind: "open-log" };

		case "open_files_privacy_settings":
			return { kind: "open-privacy-settings", pane: "files_and_folders" };

		case "open_full_disk_access_settings":
			return { kind: "open-privacy-settings", pane: "full_disk_access" };

		case "preview_color_theme":
			return { kind: "preview-color-theme" };

		case "open_task_manager":
			return { kind: "open-task-manager" };

		case "open_token_manager":
			return { kind: "open-token-manager" };

		case "install_cli":
			return { kind: "install-cli" };

		case "import_from_browser":
			return { kind: "import-from-browser" };

		case "save_clipboard_as_secret":
			return { kind: "save-clipboard-as-secret" };

		case "migrate_secrets":
			return { kind: "migrate-secrets" };

		case "restart_terminals":
			return { kind: "restart-terminals" };
		case "toggle_keep_awake":
			return { kind: "keep-awake", on: snapshot.keepAwake !== true };
		case "open_developer_tools":
			return { kind: "open-developer-tools" };
		case "open_help":
			return { kind: "open-help" };
		case "quit":
			return { kind: "quit" };
		case "orchestrator_start":
			// Before there is one: once it runs, restarting is its own command.
			return snapshot.orchestratorAgentId === undefined
				? { kind: "orchestrator-start" }
				: undefined;
		case "orchestrator_recheck":
			// The board's rule: only while an orchestrator runs.
			return snapshot.orchestratorAgentId === undefined
				? undefined
				: { kind: "orchestrator-recheck" };
		case "delete_task":
		case "delete_task_and_worktree": {
			const taskId = taskInView(snapshot);
			return taskId === undefined
				? undefined
				: {
						kind: "delete-task",
						taskId,
						worktree: commandId === "delete_task_and_worktree",
					};
		}
		case "orchestrator_request":
			return { kind: "orchestrator-request" };
		case "orchestrator_memory":
			return { kind: "orchestrator-memory" };
		case "orchestrator_full":
			return { kind: "orchestrator-mode", mode: "full" };
		case "orchestrator_saving":
			return { kind: "orchestrator-mode", mode: "saving" };
		case "orchestrator_off":
			return { kind: "orchestrator-mode", mode: "off" };
		case "focus_status_bar":
			return { kind: "focus-status-bar" };
		case "resume_picker":
			return { kind: "resume-picker" };
		case "orchestrator_mode":
			return { kind: "orchestrator-mode-pick" };
		case "orchestrator_restart":
		case "orchestrator_clean_restart":
			// The row menu's rule: only while an orchestrator runs.
			if (snapshot.orchestratorAgentId === undefined) return undefined;
			return {
				kind: "orchestrator-restart",
				clean: commandId === "orchestrator_clean_restart",
			};

		case "show_chord_help":
			return { kind: "open-chord-help" };

		case "open_command_line":
			return { kind: "open-command-line" };

		case "copy_link":
		case "copy_markdown_link": {
			const link = copyLinkOf(snapshot);
			return link === undefined
				? undefined
				: {
						kind: "copy-link",
						link,
						markdown: commandId === "copy_markdown_link",
					};
		}

		case "terminal_zoom_in":
			return { kind: "terminal-zoom", direction: "in" };
		case "terminal_zoom_out":
			return { kind: "terminal-zoom", direction: "out" };
		case "terminal_zoom_reset":
			return { kind: "terminal-zoom", direction: "reset" };

		case "navigate_back":
		case "navigate_forward": {
			// A snapshot from before history existed says nothing, and then
			// the move is offered and the model decides.
			const forwards = commandId === "navigate_forward";
			const history = snapshot.history;
			if (history && !(forwards ? history.canGoForward : history.canGoBack))
				return undefined;
			return {
				kind: "navigate-history",
				direction: forwards ? "forward" : "back",
			};
		}

		case "focus_editor":
			// The Workspace's Editor, with the keys in it — the same as
			// `show_editor`. With no Workspace selected it is Scratch's.
			return {
				kind: "show-workspace-page",
				workspaceId: workspace?.id ?? snapshot.scratchWorkspaceId,
				page: "editor",
			};

		case "browser_take_over":
			if (!workspace) return undefined;
			return { kind: "browser-take-over", workspaceId: workspace.id };

		case "toggle_terminal_agents":
			// The current Workspace's switch: each Workspace has its own.
			if (!workspace) return undefined;
			return { kind: "toggle-terminal-agents", workspaceId: workspace.id };

		case "browser_access_full_session":
		case "browser_access_private":
		case "browser_access_send_files":
		case "browser_access_receive_files":
		case "browser_access_fill_logins":
		case "agent_access_secrets_for_programs":
			// The selected Agent's own grant: each Agent has its own.
			// `needs: "agent"` has already answered "is there one".
			return agent
				? {
						kind: "toggle-agent-grant",
						agentId: agent.id,
						grant: commandId.slice(
							commandId.indexOf("_access_") + "_access_".length,
						) as AgentGrant,
					}
				: undefined;

		case "terminal_access_off":
		case "terminal_access_text":
		case "terminal_access_full":
			if (!workspace) return undefined;
			return {
				kind: "set-terminal-access",
				workspaceId: workspace.id,
				access: commandId.slice("terminal_access_".length) as TerminalAccess,
			};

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
			if (!workspace) return undefined;
			return {
				kind: "show-workspace-page",
				workspaceId: workspace.id,
				page: commandId.slice("show_".length) as WorkspacePage,
			};

		case "toggle_scratch":
			// Both directions, unconditionally: the model holds the memory this
			// turns on, so there is nothing here to decide and nothing to gate
			// on. On Scratch with nothing remembered it is a no-op there.
			return { kind: "toggle-place", place: "scratch" };

		case "toggle_orchestrator":
			// The same toggle to the Orchestrator screen, which is there with or
			// without an orchestrator assigned (without one it offers Start).
			return { kind: "toggle-place", place: "orchestrator" };

		case "toggle_workspace_agent": {
			if (!workspace) return undefined;
			// An Agent: its Workspace's tree, where its place is.
			if (agent)
				return {
					kind: "select-context",
					context: { kind: "workspace", workspaceId: workspace.id },
				};
			// Back to the Agent you were last in, or the first one if you have
			// not been in any: its place in the Workspace's tree. Only a
			// Workspace with no Agents has nowhere to go.
			const last = workspace.lastAgentId ?? workspace.agents[0]?.id;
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
			const entries = sidebarEntries(snapshot);
			if (entries.length < 2) return undefined;
			// From wherever the selection is, the workspace it belongs to — an
			// Agent is somewhere in this ring even though it is not a row of it.
			// The Orchestrator row's Workspace (its helpers' too) is in no ring:
			// from there it steps as from the row.
			return step(
				entries,
				workspace === undefined
					? scratchContext(snapshot)
					: workspace.id === snapshot.orchestratorWorkspaceId
						? { kind: "orchestrator" }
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
			// The tree rather than the Agents alone, so that every tab steps from
			// its own row — an editor from its Workspace's, not from the Agent
			// `Cmd+Q Cmd+J` would toggle to; only the Agents are stops, and in
			// the same order `everyAgent` has them.
			const tabs = everyTab(snapshot);
			const unread = new Set(
				everyAgent(snapshot)
					.filter((one) => one.unread !== undefined)
					.map((one) => one.id),
			);
			return step(
				tabs,
				snapshot.selection.context,
				forwards ? 1 : -1,
				(index) => {
					const entry = tabs[index];
					return (
						entry.kind === "agent" && (!onlyUnread || unread.has(entry.agentId))
					);
				},
			);
		}

		case "move_entry_up":
		case "move_entry_down": {
			// The one command that changes where the rows *are* rather than which
			// of them is selected, and it acts on whatever is selected — which is
			// why it needs nothing: Scratch is not a row that moves (it is entry
			// 1, always), and a chord with nothing to act on is a no-op like
			// every other. Its Agents move like any Workspace's.
			const direction = commandId === "move_entry_up" ? -1 : 1;
			const context = snapshot.selection.context;
			if (
				context.kind === "orchestrator" ||
				(context.kind === "workspace" &&
					(context.workspaceId === snapshot.scratchWorkspaceId ||
						context.workspaceId === snapshot.orchestratorWorkspaceId))
			) {
				return undefined;
			}
			if (context.kind === "agent") {
				if (!workspace) return undefined;
				const order = moveAgent(
					workspace.agents.map((one) => one.id),
					context.agentId,
					direction,
				);
				return order === undefined
					? undefined
					: { kind: "reorder-entries", workspaceId: workspace.id, order };
			}
			const order = moveWorkspace(
				sidebarWorkspaces(snapshot).rows,
				(one) => one.groupKey,
				context.workspaceId,
				direction,
			);
			return order === undefined
				? undefined
				: { kind: "reorder-entries", order };
		}

		case "next_tab":
		case "previous_tab": {
			const direction = commandId === "next_tab" ? 1 : -1;
			const tabs = everyTab(snapshot);
			if (tabs.length < 2) return undefined;
			return step(tabs, snapshot.selection.context, direction);
		}
	}
}
