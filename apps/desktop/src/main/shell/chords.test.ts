import { describe, expect, it } from "vitest";
import type { CommandId } from "../../model/commands.js";
import { MainKeymap } from "../../model/keybindings.js";
import { readKey } from "../../model/vimKeys.js";
import { resolveChord, type KeyStroke } from "./chords.js";
import { scratchModel } from "../../model/testWorkspaces.js";
import {
	AgentProfile,
	agentId,
	agentProfileId,
	displayPath,
	Workspace,
	workspaceId,
	workspaceLocation,
} from "../../model/domain.js";
import { snapshotWire } from "../../model/wire.js";
import type {
	AgentWire,
	AppSnapshotWire,
	NavigationContext,
	WorkspaceWire,
} from "../../ipc/appShell.js";
import { sidebarWorkspaces } from "../../ipc/appShell.js";

function agent(
	id: string,
	workspaceId: string,
	ordinal: number,
	extra: Partial<AgentWire> = {},
): AgentWire {
	return {
		activity: undefined,
		injection: {
			queued: 0,
			waitingFor: "nothing_queued",
			lastResult: undefined,
		},
		automaticActions: [],
		controlState: { kind: "running" },
		displayName: id,
		id,
		ordinal,
		profileId: "profile",
		profileKind: "claude",
		presentation: "tui",
		runtimeHealth: "healthy",
		status: "idle",
		unread: undefined,
		workspaceId,
		...extra,
	};
}

/**
 * `"a1"` for an Agent that has been read, `"a1!"` for one that is unread.
 *
 * The mark is in the name so that a test's expectation reads as the ring it is
 * walking — `["a1!", "b1", "b2!"]` is the whole fixture — rather than as a
 * second list of ids somewhere else that has to be kept in step with it.
 */
function workspace(
	id: string,
	agentIds: readonly string[],
	extra: Partial<WorkspaceWire> = {},
): WorkspaceWire {
	return {
		agents: agentIds.map((written, index) =>
			written.endsWith("!")
				? agent(written.slice(0, -1), id, index, { unread: "idle" })
				: agent(written, id, index),
		),
		canCreateAgent: true,
		id,
		label: id,
		location: { kind: "local" },
		root: `/workspaces/${id}`,
		displayRoot: `/workspaces/${id}`,
		key: `/workspaces/${id}`,
		groupKey: `/workspaces/${id}`,
		selectedPath: `/workspaces/${id}`,
		state: { kind: "available" },
		pinned: true,
		close: { kind: "idle" },
		...extra,
	};
}

/** Scratch: today's daily-folder Workspace, entry 0 of every sidebar. */
const SCRATCH_ID = "scratch";
const SCRATCH: NavigationContext = {
	kind: "workspace",
	workspaceId: SCRATCH_ID,
};

/**
 * A snapshot with Scratch in it, first, as the model always has it — with no
 * Agents unless `scratch` is given.
 */
function snapshotOf({
	workspaces = [],
	scratch = workspace(SCRATCH_ID, [], { label: "Scratch" }),
	context = SCRATCH,
}: {
	workspaces?: readonly WorkspaceWire[];
	scratch?: WorkspaceWire;
	context?: NavigationContext;
} = {}): AppSnapshotWire {
	return {
		editorHost: { status: "ready" },
		layout: {
			kind: "editor",
			editorKey: `workspace-editor:${SCRATCH_ID}`,
		},
		readiness: "ready",
		revision: 1,
		schemaVersion: 1,
		selection: { context },
		scratchWorkspaceId: scratch.id,
		sidebar: { width: 248, collapsed: false },
		smartButtons: {},
		workspaces: [scratch, ...workspaces],
	};
}

const one = workspace("one", ["a1"]);
const two = workspace("two", ["b1", "b2"]);
const empty = workspace("empty", []);

function scratchOf(snapshot: AppSnapshotWire): NavigationContext {
	return { kind: "workspace", workspaceId: snapshot.scratchWorkspaceId };
}

function run(commandId: CommandId, snapshot: AppSnapshotWire) {
	return resolveChord(commandId, snapshot);
}

function selects(context: NavigationContext) {
	return { kind: "select-context", context };
}

/** `Cmd+Q 0`–`9`: a jump to the place the digit names, a place in history. */
function jumps(context: NavigationContext) {
	return { kind: "select-context", context, reason: "explicit" };
}

/** `Cmd+Q N/P`: a selection like any other — it wakes nothing. */
function passes(context: NavigationContext) {
	return selects(context);
}

describe("the workspace cycle", () => {
	const snapshot = snapshotOf({ workspaces: [one, two] });

	it("counts Scratch as entry 0 and the workspaces from 1", () => {
		expect(run("select_entry_0", snapshot)).toEqual(jumps(SCRATCH));
		expect(run("select_entry_2", snapshot)).toEqual(
			jumps({ kind: "workspace", workspaceId: "two" }),
		);
	});

	it("does nothing for a digit past the end of the list", () => {
		expect(run("select_entry_3", snapshot)).toBeUndefined();
	});

	it("steps through Scratch and the workspaces, wrapping at both ends", () => {
		expect(run("next_workspace", snapshot)).toEqual(
			selects({ kind: "workspace", workspaceId: "one" }),
		);
		expect(run("previous_workspace", snapshot)).toEqual(
			selects({ kind: "workspace", workspaceId: "two" }),
		);
		expect(
			run(
				"next_workspace",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "workspace", workspaceId: "two" },
				}),
			),
		).toEqual(selects(SCRATCH));
	});

	it("moves out of an Agent by the workspace that Agent is in", () => {
		expect(
			run(
				"previous_workspace",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "agent", agentId: "b2" },
				}),
			),
		).toEqual(selects({ kind: "workspace", workspaceId: "one" }));
	});

	it("does nothing when Scratch is the only entry", () => {
		expect(run("next_workspace", snapshotOf())).toBeUndefined();
	});
});

describe("the Agent cycle", () => {
	const snapshot = snapshotOf({ workspaces: [one, two] });

	it("crosses workspaces, because an Agent is the unit of work", () => {
		// The bug this replaces: `}` stopped dead at a workspace boundary that
		// means nothing to the person pressing it.
		expect(
			run(
				"next_agent",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "agent", agentId: "a1" },
				}),
			),
		).toEqual(selects({ kind: "agent", agentId: "b1" }));
	});

	it("wraps around the whole list, not around one workspace", () => {
		expect(
			run(
				"next_agent",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "agent", agentId: "b2" },
				}),
			),
		).toEqual(selects({ kind: "agent", agentId: "a1" }));
		expect(
			run(
				"previous_agent",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "agent", agentId: "a1" },
				}),
			),
		).toEqual(selects({ kind: "agent", agentId: "b2" }));
	});

	it("starts at the first or the last from a row that is not an Agent", () => {
		expect(run("next_agent", snapshot)).toEqual(
			selects({ kind: "agent", agentId: "a1" }),
		);
		expect(run("previous_agent", snapshot)).toEqual(
			selects({ kind: "agent", agentId: "b2" }),
		);
	});

	it("is a no-op, not an error, with no Agents anywhere", () => {
		expect(
			run("next_agent", snapshotOf({ workspaces: [empty] })),
		).toBeUndefined();
	});

	/**
	 * An editor steps from its own row, as every tab does.
	 *
	 * The row is where the editor is in the one tab order `N`/`P` walk and a
	 * close lands by, so `]` from it is the Workspace's first Agent and `[` is
	 * the last Agent above it. It used to step from its `Cmd+Q Cmd+J` partner
	 * — the Agent last selected there — which made `]` from alpha's editor skip
	 * alpha's own first Agent when the partner was further down.
	 */
	it("steps from an editor's own row, not from the Agent it toggles with", () => {
		const ring = {
			scratch: workspace(SCRATCH_ID, ["s1"], { label: "Scratch" }),
			workspaces: [one, workspace("two", ["b1", "b2"], { lastAgentId: "b2" })],
			context: { kind: "workspace", workspaceId: "two" } as NavigationContext,
		};
		expect(run("next_agent", snapshotOf(ring))).toEqual(
			selects({ kind: "agent", agentId: "b1" }),
		);
		expect(run("previous_agent", snapshotOf(ring))).toEqual(
			selects({ kind: "agent", agentId: "a1" }),
		);
	});

	it("steps from a workspace with no Agents from where its row is", () => {
		const ring = {
			scratch: workspace(SCRATCH_ID, ["s1"], { label: "Scratch" }),
			workspaces: [one, empty, two],
			context: { kind: "workspace", workspaceId: "empty" } as NavigationContext,
		};
		expect(run("next_agent", snapshotOf(ring))).toEqual(
			selects({ kind: "agent", agentId: "b1" }),
		);
		expect(run("previous_agent", snapshotOf(ring))).toEqual(
			selects({ kind: "agent", agentId: "a1" }),
		);
	});
});

/**
 * `}` is `]` with the list narrowed, and that is the whole of it.
 *
 * The same ring in the same order from the same place — so these expectations
 * are written against the ring the all-Agents cycle walks, and only the stops
 * differ.
 */
describe("the unread Agent cycle", () => {
	// The ring, in order: a1, a2 (unread), b1 (unread), b2.
	const mixedOne = workspace("one", ["a1", "a2!"]);
	const mixedTwo = workspace("two", ["b1!", "b2"]);
	const mixed = [mixedOne, mixedTwo];

	function from(agentId: string, commandId: CommandId) {
		return run(
			commandId,
			snapshotOf({ workspaces: mixed, context: { kind: "agent", agentId } }),
		);
	}

	it("skips the Agents that have been read, in sidebar order", () => {
		expect(from("a1", "next_unread_agent")).toEqual(
			selects({ kind: "agent", agentId: "a2" }),
		);
		expect(from("a2", "next_unread_agent")).toEqual(
			selects({ kind: "agent", agentId: "b1" }),
		);
		expect(from("b2", "previous_unread_agent")).toEqual(
			selects({ kind: "agent", agentId: "b1" }),
		);
	});

	it("wraps around the whole ring, crossing workspaces", () => {
		expect(from("b1", "next_unread_agent")).toEqual(
			selects({ kind: "agent", agentId: "a2" }),
		);
		expect(from("a1", "previous_unread_agent")).toEqual(
			selects({ kind: "agent", agentId: "b1" }),
		);
	});

	it("starts at the top from a row that is not an Agent", () => {
		const snapshot = snapshotOf({ workspaces: mixed });
		expect(run("next_unread_agent", snapshot)).toEqual(
			selects({ kind: "agent", agentId: "a2" }),
		);
		expect(run("previous_unread_agent", snapshot)).toEqual(
			selects({ kind: "agent", agentId: "b1" }),
		);
		// An editor steps from its own row: the first unread Agent under
		// two's row is two's own b1.
		expect(
			run(
				"next_unread_agent",
				snapshotOf({
					workspaces: mixed,
					context: { kind: "workspace", workspaceId: "two" },
				}),
			),
		).toEqual(selects({ kind: "agent", agentId: "b1" }));
	});

	it("is a no-op with nothing unread, and with no Agents at all", () => {
		const read = snapshotOf({
			workspaces: [one, two],
			context: { kind: "agent", agentId: "a1" },
		});
		expect(run("next_unread_agent", read)).toBeUndefined();
		expect(run("previous_unread_agent", read)).toBeUndefined();
		expect(
			run("next_unread_agent", snapshotOf({ workspaces: [empty] })),
		).toBeUndefined();
	});

	it("leaves the unnarrowed cycle alone", () => {
		expect(from("a1", "next_agent")).toEqual(
			selects({ kind: "agent", agentId: "a2" }),
		);
		expect(from("a2", "next_agent")).toEqual(
			selects({ kind: "agent", agentId: "b1" }),
		);
		expect(from("b1", "previous_agent")).toEqual(
			selects({ kind: "agent", agentId: "a2" }),
		);
	});
});

describe("the tab cycle", () => {
	const snapshot = snapshotOf({ workspaces: [one, two] });

	it("walks every row in order without minding which kind it is", () => {
		// global, one, a1, two, b1, b2.
		expect(run("next_tab", snapshot)).toEqual(
			passes({ kind: "workspace", workspaceId: "one" }),
		);
		expect(
			run(
				"next_tab",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "workspace", workspaceId: "one" },
				}),
			),
		).toEqual(passes({ kind: "agent", agentId: "a1" }));
		expect(
			run(
				"next_tab",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "agent", agentId: "a1" },
				}),
			),
		).toEqual(passes({ kind: "workspace", workspaceId: "two" }));
	});

	it("wraps from the last row back to Scratch", () => {
		expect(
			run(
				"next_tab",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "agent", agentId: "b2" },
				}),
			),
		).toEqual(passes(SCRATCH));
		expect(run("previous_tab", snapshot)).toEqual(
			passes({ kind: "agent", agentId: "b2" }),
		);
	});

	it("does nothing when Scratch is the only row", () => {
		expect(run("next_tab", snapshotOf())).toBeUndefined();
	});
});

describe("the two halves of a workspace", () => {
	it("goes from a full Agent to its Workspace's tree, where its place is", () => {
		expect(
			run(
				"toggle_workspace_agent",
				snapshotOf({
					workspaces: [two],
					context: { kind: "agent", agentId: "b2" },
				}),
			),
		).toEqual({
			kind: "select-context",
			context: { kind: "workspace", workspaceId: "two" },
		});
	});

	it("goes from the workspace back to the Agent it was last in", () => {
		expect(
			run(
				"toggle_workspace_agent",
				snapshotOf({
					workspaces: [workspace("two", ["b1", "b2"], { lastAgentId: "b2" })],
					context: { kind: "workspace", workspaceId: "two" },
				}),
			),
		).toEqual({
			kind: "select-context",
			context: { kind: "agent", agentId: "b2" },
		});
	});

	it("goes to the first Agent from a workspace that has never had one open", () => {
		expect(
			run(
				"toggle_workspace_agent",
				snapshotOf({
					workspaces: [two],
					context: { kind: "workspace", workspaceId: "two" },
				}),
			),
		).toEqual({
			kind: "select-context",
			context: { kind: "agent", agentId: "b1" },
		});
	});

	it("does nothing from a workspace with no Agents at all", () => {
		expect(
			run(
				"toggle_workspace_agent",
				snapshotOf({
					workspaces: [workspace("empty", [])],
					context: { kind: "workspace", workspaceId: "empty" },
				}),
			),
		).toBeUndefined();
	});

	it("does nothing at all on Scratch", () => {
		expect(run("toggle_workspace_agent", snapshotOf())).toBeUndefined();
	});
});

describe("the layout toggles", () => {
	it("asks the model for the jump to Scratch, from either end of it", () => {
		// The chord layer has no memory and needs none: which selection to come
		// back to is the model's, so both directions are the same one effect.
		expect(
			run(
				"toggle_scratch",
				snapshotOf({
					workspaces: [two],
					context: { kind: "agent", agentId: "b1" },
				}),
			),
		).toEqual({ kind: "toggle-place", place: "scratch" });
		expect(run("toggle_scratch", snapshotOf())).toEqual({
			kind: "toggle-place",
			place: "scratch",
		});
	});

	it("asks the model for the jump to the Orchestrator, from either end of it", () => {
		// Ungated, like the jump to Scratch: the screen is there with or
		// without an orchestrator assigned, and the way back is the model's.
		const expected = {
			kind: "toggle-place",
			place: "orchestrator",
		};
		expect(
			run(
				"toggle_orchestrator",
				snapshotOf({
					workspaces: [two],
					context: { kind: "agent", agentId: "b1" },
				}),
			),
		).toEqual(expected);
		expect(run("toggle_orchestrator", snapshotOf())).toEqual(expected);
		expect(
			run(
				"toggle_orchestrator",
				snapshotOf({ context: { kind: "orchestrator" } }),
			),
		).toEqual(expected);
	});

	it("shows the Editor tab in front, where the Workspace's pages go, from an Agent, its Workspace or Scratch", () => {
		// The Workspace's Editor at its pane, from wherever the keys are.
		const editorOf = (workspaceId: string) => ({
			kind: "show-workspace-page",
			workspaceId,
			page: "editor",
		});
		expect(
			run(
				"focus_editor",
				snapshotOf({
					workspaces: [two],
					context: { kind: "agent", agentId: "b1" },
				}),
			),
		).toEqual(editorOf("two"));
		expect(
			run(
				"focus_editor",
				snapshotOf({
					workspaces: [two],
					context: { kind: "workspace", workspaceId: "two" },
				}),
			),
		).toEqual(editorOf("two"));
		expect(run("focus_editor", snapshotOf())).toEqual(editorOf(SCRATCH_ID));
	});

	it("has no answer of its own on the Orchestrator row for the Workspace-and-Agent switch or the Editor: with no Workspace there, nothing and Scratch's", () => {
		expect(
			run(
				"toggle_workspace_agent",
				snapshotOf({ context: { kind: "orchestrator" } }),
			),
		).toBeUndefined();
		expect(
			run("focus_editor", snapshotOf({ context: { kind: "orchestrator" } })),
		).toEqual({
			kind: "show-workspace-page",
			workspaceId: SCRATCH_ID,
			page: "editor",
		});
	});
});

describe("the commands that act on what is selected", () => {
	const inTwo = snapshotOf({
		workspaces: [one, two],
		context: { kind: "workspace", workspaceId: "two" },
	});
	const onAgent = snapshotOf({
		workspaces: [one, two],
		context: { kind: "agent", agentId: "b2" },
	});

	it("adds an Agent to the selected workspace, from a row or its Agent", () => {
		expect(run("add_agent", inTwo)).toEqual({
			kind: "open-agent-picker",
			workspaceId: "two",
		});
		expect(run("add_agent", onAgent)).toEqual({
			kind: "open-agent-picker",
			workspaceId: "two",
		});
	});

	it("adds an Agent on Scratch like anywhere, but not where one cannot start", () => {
		// Scratch is a Workspace — today's daily folder — so it takes Agents.
		expect(run("add_agent", snapshotOf())).toEqual({
			kind: "open-agent-picker",
			workspaceId: SCRATCH_ID,
		});
		expect(
			run(
				"add_agent",
				snapshotOf({
					workspaces: [workspace("shut", [], { canCreateAgent: false })],
					context: { kind: "workspace", workspaceId: "shut" },
				}),
			),
		).toBeUndefined();
	});

	it("renames the selected Agent, and nothing on a row", () => {
		expect(run("rename_selection", onAgent)).toEqual({
			kind: "rename-agent",
			agentId: "b2",
		});
		expect(run("rename_selection", inTwo)).toBeUndefined();
	});

	it("marks the selected Agent unread, and nothing on a row", () => {
		// The row menu's own item, under a key. It is the same intent, so a
		// workspace row — which has no Agent to owe a look to — is a no-op like
		// every other chord with nothing to act on.
		expect(run("mark_agent_unread", onAgent)).toEqual({
			kind: "mark-agent-unread",
			agentId: "b2",
		});
		expect(run("mark_agent_unread", inTwo)).toBeUndefined();
	});

	it("sends an action to the selected Agent, and nothing on a row", () => {
		expect(run("send_agent_action", onAgent)).toEqual({
			kind: "open-agent-actions",
			agentId: "b2",
		});
		expect(run("send_agent_action", inTwo)).toBeUndefined();
	});

	it("closes the small thing when standing on one, the big thing when not", () => {
		expect(run("close_selection", onAgent)).toEqual({
			kind: "close-agent",
			agentId: "b2",
		});
		expect(run("close_selection", inTwo)).toEqual({
			kind: "close-workspace",
			workspaceId: "two",
		});
		// Today's Scratch does not close (it stops being Scratch at midnight
		// instead), so standing on it there is nothing to close. Its Agents
		// close like anybody's.
		expect(run("close_selection", snapshotOf())).toBeUndefined();
		expect(
			run(
				"close_selection",
				snapshotOf({
					scratch: workspace(SCRATCH_ID, ["s1"], { label: "Scratch" }),
					context: { kind: "agent", agentId: "s1" },
				}),
			),
		).toEqual({ kind: "close-agent", agentId: "s1" });
	});

	it("closes the workspace from either row, and nothing on Scratch", () => {
		expect(run("close_workspace", inTwo)).toEqual({
			kind: "close-workspace",
			workspaceId: "two",
		});
		expect(run("close_workspace", onAgent)).toEqual({
			kind: "close-workspace",
			workspaceId: "two",
		});
		expect(run("close_workspace", snapshotOf())).toBeUndefined();
	});
});

describe("Attach Container and Detach Container, from the command line", () => {
	const onTwo = snapshotOf({
		workspaces: [one, two],
		context: { kind: "workspace", workspaceId: "two" },
	});

	it("attaches on any Workspace but Scratch and the Orchestrator's own", () => {
		expect(run("attach_container", onTwo)).toEqual({
			kind: "attach-container",
			workspaceId: "two",
		});
		expect(run("attach_container", snapshotOf())).toBeUndefined();
		expect(
			run("attach_container", { ...onTwo, orchestratorWorkspaceId: "two" }),
		).toBeUndefined();
	});

	it("detaches only a Workspace that has a container", () => {
		expect(run("detach_container", onTwo)).toBeUndefined();
		const attached = snapshotOf({
			workspaces: [
				one,
				{
					...two,
					container: { ref: { by: "name", name: "app" } },
				},
			],
			context: { kind: "workspace", workspaceId: "two" },
		});
		expect(run("detach_container", attached)).toEqual({
			kind: "detach-container",
			workspaceId: "two",
		});
	});

	it("reopens in the dev container on any Workspace but Scratch and the Orchestrator's own", () => {
		expect(run("reopen_in_container", onTwo)).toEqual({
			kind: "reopen-in-container",
			workspaceId: "two",
		});
		expect(run("reopen_in_container", snapshotOf())).toBeUndefined();
		expect(
			run("reopen_in_container", { ...onTwo, orchestratorWorkspaceId: "two" }),
		).toBeUndefined();
	});

	it("puts the focused terminal of the Workspace on screen in its scrollback mode, on <D-q>[", () => {
		expect(run("terminal_scroll_mode", onTwo)).toEqual({
			kind: "terminal-scroll-mode",
			workspaceId: "two",
		});
	});

	it("opens the container's terminal only on a Workspace that has a container", () => {
		expect(run("open_container_terminal", onTwo)).toBeUndefined();
		const attached = snapshotOf({
			workspaces: [
				one,
				{
					...two,
					container: { ref: { by: "name", name: "app" } },
				},
			],
			context: { kind: "workspace", workspaceId: "two" },
		});
		expect(run("open_container_terminal", attached)).toEqual({
			kind: "open-container-terminal",
			workspaceId: "two",
		});
	});
});

describe("Manage with Orchestrator, by the keyboard and the command line", () => {
	it("hands the selected Agent to the Orchestrator, does nothing on a managed one, and never the Orchestrator itself", () => {
		const onB1 = snapshotOf({
			workspaces: [one, two],
			context: { kind: "agent", agentId: "b1" },
		});
		expect(run("toggle_workspace_managed", onB1)).toEqual({
			kind: "manage-agent",
			agentId: "b1",
		});
		const managed = snapshotOf({
			workspaces: [
				one,
				{
					...two,
					managed: true,
					agents: two.agents.map((agent) =>
						agent.id === "b1" ? { ...agent, managed: true as const } : agent,
					),
				},
			],
			context: { kind: "agent", agentId: "b1" },
		});
		// The person never takes one back.
		expect(run("toggle_workspace_managed", managed)).toBeUndefined();
		expect(
			run("toggle_workspace_managed", {
				...onB1,
				orchestratorAgentId: "b1",
			}),
		).toBeUndefined();
	});

	it("sets the managed flag on the selected workspace, and does nothing on a managed one, on Scratch or on the Orchestrator's own", () => {
		const onTwo = snapshotOf({
			workspaces: [one, two],
			context: { kind: "workspace", workspaceId: "two" },
		});
		expect(run("toggle_workspace_managed", onTwo)).toEqual({
			kind: "manage-workspace",
			workspaceId: "two",
		});
		const managed = snapshotOf({
			workspaces: [one, { ...two, managed: true }],
			context: { kind: "workspace", workspaceId: "two" },
		});
		expect(run("toggle_workspace_managed", managed)).toBeUndefined();
		expect(run("toggle_workspace_managed", snapshotOf())).toBeUndefined();
		expect(
			run("toggle_workspace_managed", {
				...snapshotOf({
					workspaces: [one],
					context: { kind: "workspace", workspaceId: "one" },
				}),
				orchestratorWorkspaceId: "one",
			}),
		).toBeUndefined();
	});
});

describe("the commands that need nothing at all", () => {
	it("opens the pickers, the settings and the help", () => {
		const nothing = snapshotOf();
		expect(run("add_workspace", nothing)).toEqual({
			kind: "open-workspace-picker",
		});
		expect(run("open_tab_picker", nothing)).toEqual({
			kind: "open-tab-picker",
		});
		expect(run("open_issue_picker", nothing)).toEqual({
			kind: "open-issue-picker",
		});
		expect(run("refresh_repositories", nothing)).toEqual({
			kind: "refresh-repositories",
		});
		expect(run("open_settings", nothing)).toEqual({ kind: "open-settings" });
		expect(run("open_log", nothing)).toEqual({ kind: "open-log" });
		expect(run("open_files_privacy_settings", nothing)).toEqual({
			kind: "open-privacy-settings",
			pane: "files_and_folders",
		});
		expect(run("open_full_disk_access_settings", nothing)).toEqual({
			kind: "open-privacy-settings",
			pane: "full_disk_access",
		});
		expect(run("preview_color_theme", nothing)).toEqual({
			kind: "preview-color-theme",
		});
		expect(run("open_task_manager", nothing)).toEqual({
			kind: "open-task-manager",
		});
		expect(run("open_token_manager", nothing)).toEqual({
			kind: "open-token-manager",
		});
		expect(run("install_cli", nothing)).toEqual({ kind: "install-cli" });
		expect(run("import_from_browser", nothing)).toEqual({
			kind: "import-from-browser",
		});
		expect(run("save_clipboard_as_secret", nothing)).toEqual({
			kind: "save-clipboard-as-secret",
		});
		expect(run("migrate_secrets", nothing)).toEqual({
			kind: "migrate-secrets",
		});
		expect(run("restart_terminals", nothing)).toEqual({
			kind: "restart-terminals",
		});
		expect(run("focus_sidebar", nothing)).toEqual({ kind: "focus-sidebar" });
		// Both directions, unconditionally: the model holds which way round it
		// is, so there is nothing here to decide and nothing to gate on.
		expect(run("toggle_sidebar", nothing)).toEqual({ kind: "toggle-sidebar" });
		expect(run("show_chord_help", nothing)).toEqual({
			kind: "open-chord-help",
		});
		expect(run("open_command_line", nothing)).toEqual({
			kind: "open-command-line",
		});
		// Back and Forward are offered only where the history has somewhere
		// to go — which is what hides them from the command line otherwise.
		const history = {
			...nothing,
			history: { canGoBack: true, canGoForward: false },
		};
		expect(run("navigate_back", history)).toEqual({
			kind: "navigate-history",
			direction: "back",
		});
		expect(run("navigate_forward", history)).toBeUndefined();
	});

	it("asks for the alert to go whether or not one is showing", () => {
		// Whether anything is on screen is a fact about a page. This layer says
		// "put it away" unconditionally and the page answers with nothing when
		// it has nothing to put away, which is what keeps one chord right in
		// every state rather than a gate here that cannot see the screen.
		expect(run("dismiss_alert", snapshotOf())).toEqual({
			kind: "dismiss-alert",
		});
	});

	it("opens the notification history whether or not anything was said", () => {
		// An empty history is still the history: it says so.
		expect(run("open_notification_history", snapshotOf())).toEqual({
			kind: "open-notification-history",
		});
	});

	it("resolves the double prefix to nothing: the router forwards it", () => {
		expect(run("forward_prefix", snapshotOf())).toBeUndefined();
	});
});

/**
 * What a key pressed after the prefix (`<D-q>`) runs in DevHub's default
 * table, read as main's layer reads it (`keyboard.ts` `routedKeyOf`).
 */
function afterPrefix(stroke: KeyStroke): string | undefined {
	const read = readKey(
		{
			key: stroke.key ?? "",
			code: stroke.code,
			ctrlKey: stroke.control,
			altKey: stroke.option,
			metaKey: stroke.command,
			shiftKey: stroke.shift,
		},
		false,
		{ base: () => undefined },
	);
	if (read.kind !== "key") return undefined;
	const found = new MainKeymap([], "mac").lookup(["<D-q>", read.key], "shell");
	return found.kind === "binding" ? found.binding.command : undefined;
}

describe("the default table", () => {
	function press(
		key: string,
		code: string,
		modifiers: Partial<Omit<KeyStroke, "key" | "code">> = {},
	) {
		const flags = {
			command: false,
			shift: false,
			option: false,
			control: false,
			isAutoRepeat: false,
			...modifiers,
		};
		return afterPrefix({ key, code, ...flags });
	}

	it("reaches the picker by the finder key", () => {
		expect(press("f", "KeyF")).toBe("add_workspace");
	});

	it("gives the bare letters to what has the keyboard, and Command to the rest", () => {
		// `s` and `v` open "the same" below and to the right, their capitals
		// choose; the Sidebar is reached from the command line.
		expect(press("s", "KeyS")).toBe("pane");
		expect(press("v", "KeyV")).toBe("pane");
		expect(press("v", "KeyV", { command: true })).toBeUndefined();
		expect(press("t", "KeyT", { command: true })).toBe("browser_take_over");
		expect(press("S", "KeyS", { shift: true })).toBe("pane");
		// The bare arrows resize the pane; Alt+arrows move rows.
		expect(press("ArrowLeft", "ArrowLeft")).toBe("pane");
		expect(press("ArrowUp", "ArrowUp")).toBe("pane");
		expect(press("ArrowUp", "ArrowUp", { option: true })).toBe("move_entry_up");
		expect(press("b", "KeyB")).toBe("toggle_sidebar");
		expect(press("u", "KeyU")).toBe("mark_agent_unread");
		expect(press("D", "KeyD", { shift: true })).toBe("dismiss_alert");
		expect(press("d", "KeyD")).toBe("detach_page");
		expect(press("m", "KeyM", { command: true })).toBe(
			"open_notification_history",
		);
		// One command, one key: the old ones are not bound beside the new.
		expect(press("[", "BracketLeft")).toBe("terminal_scroll_mode");
		expect(press("m", "KeyM")).toBe("pane");
		expect(press("M", "KeyM", { shift: true })).toBe(
			"toggle_workspace_managed",
		);
	});

	it("goes, moves, opens and arranges panes on one key each, with Vim's h j k l", () => {
		const keymap = new MainKeymap([], "mac");
		const bound = (...keys: string[]) => {
			const found = keymap.lookup(["<D-q>", ...keys], "terminal");
			return found.kind === "binding"
				? [found.binding.command, ...found.binding.args].join(" ")
				: found.kind;
		};
		expect(bound("k")).toBe("pane go up");
		expect(bound("L")).toBe("pane move focused right");
		expect(bound("v")).toBe("pane split right --choose --focus");
		expect(bound("s")).toBe("pane split down --choose --focus");
		expect(bound("V")).toBe("pane split right --same --focus");
		expect(bound("S")).toBe("pane split down --same --focus");
		expect(bound("c")).toBe("pane tab new --choose --focus");
		expect(bound("C")).toBe("pane tab new --same --focus");
		expect(bound("<Left>")).toBe("pane resize focused --width -5");
		expect(bound("z")).toBe("pane zoom");
		expect(bound("w")).toBe("pane focus --choose");
		// No family is left under the prefix: every pane key is one stroke.
		expect(
			keymap.bindings
				.filter((binding) => binding.command === "pane")
				.map((binding) => binding.keys.length),
		).toEqual(expect.arrayContaining([2]));
		expect(
			keymap.bindings.some(
				(binding) => binding.command === "pane" && binding.keys.length !== 2,
			),
		).toBe(false);
		// Taken keys stay theirs: x and the digits.
		expect(bound("x")).toBe("close_selection");
		expect(bound("r")).toBe("rename_selection");
		expect(bound("3")).toBe("select_entry_3");
	});

	it("keeps the case rule: lower acts inside, upper reaches further", () => {
		expect(press("A", "KeyA", { shift: true })).toBe("add_agent");
		expect(press("a", "KeyA")).toBe("send_agent_action");
		expect(press("e", "KeyE")).toBe("focus_editor");
		expect(press("W", "KeyW", { shift: true })).toBe("close_workspace");
		// Unshifted `w` chooses a pane: closing a workspace is not a key you
		// can hit by missing Shift.
		expect(press("w", "KeyW")).toBe("pane");
	});

	it("renames on r, and keeps settings on the shifted comma", () => {
		expect(press("r", "KeyR")).toBe("rename_selection");
		expect(press("<", "Comma", { shift: true })).toBe("open_settings");
	});

	it("no longer claims the workbench's terminal key", () => {
		expect(press("t", "KeyT")).toBeUndefined();
		expect(press("j", "KeyJ", { control: true })).toBeUndefined();
	});

	it("gives the three cycles three different keys", () => {
		expect(press(")", "Digit0", { shift: true })).toBe("next_workspace");
		expect(press("(", "Digit9", { shift: true })).toBe("previous_workspace");
		expect(press("]", "BracketRight", { command: true })).toBe("next_agent");
		expect(press("n", "KeyN")).toBe("next_tab");
		expect(press("n", "KeyN", { command: true })).toBe("next_tab");
		// The shifted letters move the tab; Control with the letter is free.
		expect(press("N", "KeyN", { shift: true })).toBe("pane");
		expect(press("n", "KeyN", { control: true })).toBeUndefined();
	});

	it("puts the unread narrowing on Shift, over the same brackets", () => {
		expect(press("}", "BracketRight", { shift: true })).toBe(
			"next_unread_agent",
		);
		expect(press("{", "BracketLeft", { shift: true })).toBe(
			"previous_unread_agent",
		);
	});

	it("reaches the Agent cycle with Command held, and only so", () => {
		expect(press("]", "BracketRight", { command: true })).toBe("next_agent");
		expect(press("[", "BracketLeft", { command: true })).toBe("previous_agent");
		expect(press("]", "BracketRight")).toBeUndefined();
	});

	it("puts Back and Forward on the comma and the full stop", () => {
		expect(press(",", "Comma")).toBe("navigate_back");
		expect(press(".", "Period")).toBe("navigate_forward");
		// Vim's h and l go to the pane that way.
		expect(press("h", "KeyH")).toBe("pane");
		expect(press("l", "KeyL")).toBe("pane");
	});

	it("matches the character, so a JIS keyboard reaches the same commands", () => {
		// The same two characters, from the keys a JIS keyboard makes them with.
		expect(press("{", "BracketRight", { shift: true })).toBe(
			"previous_unread_agent",
		);
		expect(press("}", "Backslash", { shift: true })).toBe("next_unread_agent");
		expect(press("[", "BracketRight", { command: true })).toBe(
			"previous_agent",
		);
		expect(press("]", "Backslash", { command: true })).toBe("next_agent");
		// `)` is Shift+9 there and Shift+0 on a US keyboard: one stroke.
		expect(press(")", "Digit9", { shift: true })).toBe("next_workspace");
		// And the key a US keyboard would have read as `{` is `@` there, which
		// is no chord at all rather than the wrong one.
		expect(press("@", "BracketLeft", { shift: true })).toBeUndefined();
	});
});

/**
 * The list on screen and the list the chords walk are the same list.
 *
 * The bug this covers: the sidebar grouped worktrees under their repository
 * and sorted the groups by name, while every cycle walked the order folders
 * happened to be opened in. Three presses of `Cmd+Q Cmd+N` landed nowhere near
 * the third row. The order lives in the projection now, so this builds a real
 * model, projects it the way main does, and checks that stepping the ring
 * visits exactly the rows the sidebar draws, in that order.
 */
describe("the order every cycle walks", () => {
	const codex = AgentProfile.create(
		agentProfileId("codex"),
		"Codex",
		"codex",
		"codex",
	);
	const id = (last: string) =>
		workspaceId(`550e8400-e29b-41d4-a716-446655${last}`);
	const agentOf = (last: string) =>
		agentId(`550e8400-e29b-41d4-a716-446655${last}`);

	// Opened in an order nobody would choose to read them in: a worktree before
	// its repository, an unrelated repository in between, and a workspace with
	// no Agents in it at all.
	const ZEBRA_WT = id("4000a1");
	const ALPHA = id("4000a2");
	const ZEBRA = id("4000a3");
	const MIDDLE = id("4000a4");

	function projected() {
		const model = scratchModel("/src/daily/20260923");
		for (const [workspace, path] of [
			[ZEBRA_WT, "/src/zebra_topic"],
			[ALPHA, "/src/alpha"],
			[ZEBRA, "/src/zebra"],
			[MIDDLE, "/src/middle"],
		] as const) {
			const opened = new Workspace(
				workspace,
				workspaceLocation({ kind: "local", path }),
				displayPath(path),
			);
			opened.setPinned(true);
			model.addWorkspace(opened);
		}
		model.addAgent(ZEBRA, agentOf("4000b1"), codex, "tui");
		model.addAgent(ZEBRA_WT, agentOf("4000b2"), codex, "tui");
		model.addAgent(ALPHA, agentOf("4000b3"), codex, "tui");
		// MIDDLE deliberately has none: a workspace with no Agents is still a row.
		const repositories = new Map<string, string>([
			[ZEBRA, "/src/zebra"],
			[ZEBRA_WT, "/src/zebra"],
			[ALPHA, "/src/alpha"],
		]);
		return snapshotWire(
			model.snapshot(),
			"ready",
			(workspace) => repositories.get(workspaceId(workspace)),
			() => undefined,
			() => false,
		);
	}

	/** The rows the sidebar draws, top to bottom: it renders this array. */
	function sidebarRows(
		snapshot: AppSnapshotWire,
	): readonly NavigationContext[] {
		const { scratch, rows } = sidebarWorkspaces(snapshot);
		return [scratch, ...rows].flatMap((workspace): NavigationContext[] => [
			{ kind: "workspace", workspaceId: workspace.id },
			...workspace.agents.map(
				(one): NavigationContext => ({
					kind: "agent",
					agentId: one.id,
				}),
			),
		]);
	}

	it("groups worktrees under their repository, by name", () => {
		expect(
			sidebarWorkspaces(projected()).rows.map((workspace) => workspace.label),
		).toEqual(["alpha", "middle", "zebra", "zebra_topic"]);
	});

	it("steps `next_tab` through the rows the sidebar draws", () => {
		const snapshot = projected();
		const rows = sidebarRows(snapshot);
		const visited: NavigationContext[] = [];
		let context: NavigationContext = scratchOf(snapshot);
		for (let step = 0; step < rows.length; step += 1) {
			const effect = run("next_tab", {
				...snapshot,
				selection: { context },
			});
			expect(effect?.kind).toBe("select-context");
			context =
				effect?.kind === "select-context"
					? effect.context
					: scratchOf(snapshot);
			visited.push(context);
		}
		// Round the ring once, ending back where it started.
		expect(visited).toEqual([...rows.slice(1), rows[0]]);
	});

	it("steps `next_agent` through the Agents in the same order", () => {
		const snapshot = projected();
		const agents = sidebarRows(snapshot).filter((row) => row.kind === "agent");
		const visited: NavigationContext[] = [];
		let context: NavigationContext = scratchOf(snapshot);
		for (let step = 0; step < agents.length; step += 1) {
			const effect = run("next_agent", {
				...snapshot,
				selection: { context },
			});
			context =
				effect?.kind === "select-context"
					? effect.context
					: scratchOf(snapshot);
			visited.push(context);
		}
		expect(visited).toEqual(agents);
	});

	it("names the rows a digit selects in the same order", () => {
		const snapshot = projected();
		expect(run("select_entry_1", snapshot)).toEqual(
			jumps({ kind: "workspace", workspaceId: ALPHA }),
		);
		// The workspace with no Agents is still an entry, and still visited.
		expect(run("select_entry_2", snapshot)).toEqual(
			jumps({ kind: "workspace", workspaceId: MIDDLE }),
		);
	});
});

describe("moving the row that is selected", () => {
	/** A repository with two worktrees, between two folders it may move past. */
	const alpha = workspace("alpha", ["a1", "a2"]);
	const widget = workspace("widget", []);
	const wtA = workspace("widget_a", [], { groupKey: "/workspaces/widget" });
	const wtB = workspace("widget_b", [], { groupKey: "/workspaces/widget" });
	const zebra = workspace("zebra", []);
	const tree = [alpha, widget, wtA, wtB, zebra];

	const move = (context: NavigationContext, commandId: CommandId) =>
		run(commandId, snapshotOf({ workspaces: tree, context }));

	const onWorkspace = (id: string): NavigationContext => ({
		kind: "workspace",
		workspaceId: id,
	});

	it("moves a repository past the group below it, worktrees and all", () => {
		expect(move(onWorkspace("widget"), "move_entry_down")).toEqual({
			kind: "reorder-entries",
			order: ["alpha", "zebra", "widget", "widget_a", "widget_b"],
		});
	});

	it("moves a worktree within its own group", () => {
		expect(move(onWorkspace("widget_b"), "move_entry_up")).toEqual({
			kind: "reorder-entries",
			order: ["alpha", "widget", "widget_b", "widget_a", "zebra"],
		});
	});

	it("will not lift a worktree over its own repository", () => {
		expect(move(onWorkspace("widget_a"), "move_entry_up")).toBeUndefined();
	});

	it("is a no-op at either end of the range", () => {
		expect(move(onWorkspace("alpha"), "move_entry_up")).toBeUndefined();
		expect(move(onWorkspace("zebra"), "move_entry_down")).toBeUndefined();
		expect(move(onWorkspace("widget_b"), "move_entry_down")).toBeUndefined();
	});

	it("moves an Agent within its own workspace", () => {
		expect(move({ kind: "agent", agentId: "a2" }, "move_entry_up")).toEqual({
			kind: "reorder-entries",
			workspaceId: "alpha",
			order: ["a2", "a1"],
		});
		expect(
			move({ kind: "agent", agentId: "a1" }, "move_entry_up"),
		).toBeUndefined();
	});

	it("does nothing on Scratch, which is the first row by definition", () => {
		expect(move(SCRATCH, "move_entry_down")).toBeUndefined();
		expect(move(SCRATCH, "move_entry_up")).toBeUndefined();
	});

	it("is reached by Option and an arrow, on any keyboard", () => {
		// An arrow key carries a name rather than a character, so there is no
		// layout for the two to differ under: a US and a JIS keyboard both report
		// `ArrowUp`.
		const press = (key: string) =>
			afterPrefix({
				key,
				code: key,
				command: false,
				shift: false,
				option: true,
				control: false,
				isAutoRepeat: false,
			});
		expect(press("ArrowUp")).toBe("move_entry_up");
		expect(press("ArrowDown")).toBe("move_entry_down");
	});
});

describe("a Workspace's pages and panes", () => {
	const inTree: AppSnapshotWire = {
		...snapshotOf({
			workspaces: [one],
			context: { kind: "workspace", workspaceId: "one" },
		}),
		keysInPanes: true,
	};
	const onAgent = snapshotOf({
		workspaces: [one],
		context: { kind: "agent", agentId: "a1" },
	});

	it("shows a page of the Workspace at its panes, never hides it, with or without an Agent on screen", () => {
		const contexts = [
			[one, { kind: "agent", agentId: "a1" }],
			[two, { kind: "workspace", workspaceId: "two" }],
			[empty, { kind: "workspace", workspaceId: "empty" }],
		] as const;
		for (const page of ["terminal", "browser", "editor"] as const) {
			const command = `show_${page}` as const;
			for (const [workspace, context] of contexts) {
				// Where it is shown is main's one rule (the tree's place for the
				// subject): the chord names the Workspace, never an Agent.
				expect(
					run(command, snapshotOf({ workspaces: [workspace], context })),
				).toEqual({
					kind: "show-workspace-page",
					workspaceId: workspace.id,
					page,
				});
			}
		}
	});

	it("shows the pages of a Workspace with no Agent, Scratch's included", () => {
		expect(run("show_editor", snapshotOf())).toEqual({
			kind: "show-workspace-page",
			workspaceId: SCRATCH_ID,
			page: "editor",
		});
		// The Editor's Markdown preview: the Workspace in view's Editor.
		expect(run("toggle_markdown_preview", snapshotOf())).toEqual({
			kind: "toggle-markdown-preview",
			workspaceId: SCRATCH_ID,
		});
		// The Editor's HTML file in a browser: the Workspace in view's Editor.
		expect(run("open_in_builtin_browser", snapshotOf())).toEqual({
			kind: "open-editor-file-in-browser",
			workspaceId: SCRATCH_ID,
			where: "builtin",
		});
		expect(run("open_in_system_browser", snapshotOf())).toEqual({
			kind: "open-editor-file-in-browser",
			workspaceId: SCRATCH_ID,
			where: "system",
		});
	});

	it("acts on what has the keys: in the panes, X closes the pane, , renames the tab and N and P walk the tabs; else the Agent and the Sidebar", () => {
		// The Workspace's row with the keys in the Sidebar: its rows.
		const { keysInPanes: _, ...onRow } = inTree;
		expect(run("next_tab", onRow)).toEqual(
			passes({ kind: "agent", agentId: "a1" }),
		);
		expect(run("close_selection", inTree)).toEqual({
			kind: "pane-words",
			words: ["close", "focused", "--top"],
		});
		expect(run("detach_page", inTree)).toEqual({
			kind: "pane-words",
			words: ["detach", "focused"],
		});
		expect(run("rename_selection", inTree)).toEqual({
			kind: "rename-tab",
		});
		expect(run("next_tab", inTree)).toEqual({
			kind: "pane-words",
			words: ["tab", "next"],
		});
		expect(run("previous_tab", inTree)).toEqual({
			kind: "pane-words",
			words: ["tab", "prev"],
		});
		expect(run("close_selection", onAgent)).toEqual({
			kind: "close-agent",
			agentId: "a1",
		});
		expect(run("rename_selection", onAgent)).toEqual({
			kind: "rename-agent",
			agentId: "a1",
		});
	});

	it("takes over the browser, and switches Agents' access from the command line", () => {
		expect(
			run(
				"browser_take_over",
				snapshotOf({
					workspaces: [one],
					context: { kind: "agent", agentId: "a1" },
				}),
			),
		).toEqual({ kind: "browser-take-over", workspaceId: "one" });
		// A browser grant is the selected Agent's own.
		expect(
			run(
				"browser_access_private",
				snapshotOf({
					workspaces: [one],
					context: { kind: "agent", agentId: "a1" },
				}),
			),
		).toEqual({
			kind: "toggle-agent-grant",
			agentId: "a1",
			grant: "private",
		});
		const here = snapshotOf({
			workspaces: [one],
			context: { kind: "agent", agentId: "a1" },
		});
		// With no browser page there is nothing to pick in; with one, it is
		// the Workspace's.
		expect(run("browser_pick_element", here)).toBeUndefined();
		expect(
			run("browser_pick_element", {
				...here,
				browserPage: {
					url: "https://example.com/",
					loading: false,
					canGoBack: false,
					canGoForward: false,
					operated: false,
					picking: false,
					tabs: 1,
				},
			}),
		).toEqual({
			kind: "browser",
			workspaceId: "one",
			command: "browser_pick_element",
		});
	});

	it("switches Agents' terminal access from the command line, as the browser's", () => {
		const here = snapshotOf({
			workspaces: [one],
			context: { kind: "agent", agentId: "a1" },
		});
		expect(run("toggle_terminal_agents", here)).toEqual({
			kind: "toggle-terminal-agents",
			workspaceId: "one",
		});
		for (const access of ["off", "text", "full"] as const)
			expect(run(`terminal_access_${access}`, here)).toEqual({
				kind: "set-terminal-access",
				workspaceId: "one",
				access,
			});
	});

	it("still focuses the sidebar from the command line", () => {
		expect(run("focus_sidebar", snapshotOf())).toEqual({
			kind: "focus-sidebar",
		});
	});
});

describe("reopening what was closed", () => {
	it("reopens the newest, or lists them, while there is something to reopen", () => {
		const snapshot = { ...snapshotOf(), recentlyClosed: 2 };
		expect(run("reopen_closed", snapshot)).toEqual({ kind: "reopen-closed" });
		expect(run("open_recently_closed", snapshot)).toEqual({
			kind: "open-recently-closed",
		});
	});

	it("is a no-op with nothing closed", () => {
		const snapshot = { ...snapshotOf(), recentlyClosed: 0 };
		expect(run("reopen_closed", snapshot)).toBeUndefined();
		expect(run("open_recently_closed", snapshot)).toBeUndefined();
	});

	it("is offered for main to decide when the snapshot does not say", () => {
		expect(run("reopen_closed", snapshotOf())).toEqual({
			kind: "reopen-closed",
		});
	});

	it("is Cmd+Q Cmd+Shift+T", () => {
		const stroke: KeyStroke = {
			key: "T",
			code: "KeyT",
			command: true,
			control: false,
			option: false,
			shift: true,
			isAutoRepeat: false,
		};
		expect(afterPrefix(stroke)).toBe("reopen_closed");
	});
});

describe("the Orchestrator row's Workspace", () => {
	const orchestrator = workspace("orch-ws", ["orch", "helper"], {
		label: "Orchestrator",
	});
	const withOrchestrator = (context: NavigationContext): AppSnapshotWire => ({
		...snapshotOf({ workspaces: [orchestrator, one], context }),
		orchestratorAgentId: "orch",
		orchestratorWorkspaceId: "orch-ws",
	});

	it("walks its helpers, but neither its row nor the orchestrator agent", () => {
		expect(
			run("next_tab", withOrchestrator({ kind: "agent", agentId: "helper" })),
		).toEqual(passes(SCRATCH));
		expect(run("previous_tab", withOrchestrator(SCRATCH))).toEqual(
			passes({ kind: "agent", agentId: "helper" }),
		);
	});

	it("gives it no digit: 1 is still the first ordinary row", () => {
		expect(run("select_entry_1", withOrchestrator(SCRATCH))).toEqual(
			jumps({ kind: "workspace", workspaceId: "one" }),
		);
	});

	it("is the Workspace in view on the row: its board's Terminal and Editor take a Workspace's chords", () => {
		const row = withOrchestrator({ kind: "orchestrator" });
		expect(run("show_editor", row)).toEqual({
			kind: "show-workspace-page",
			workspaceId: "orch-ws",
			page: "editor",
		});
		expect(run("show_terminal", row)).toEqual({
			kind: "show-workspace-page",
			workspaceId: "orch-ws",
			page: "terminal",
		});
		expect(run("browser_take_over", row)).toEqual({
			kind: "browser-take-over",
			workspaceId: "orch-ws",
		});
		expect(run("add_agent", row)).toEqual({
			kind: "open-agent-picker",
			workspaceId: "orch-ws",
		});
	});

	it("keeps the row's own answers (no close), and takes the Workspace's for the rest: the Agent last in, its Editor", () => {
		const row = withOrchestrator({ kind: "orchestrator" });
		expect(run("close_workspace", row)).toBeUndefined();
		expect(run("close_selection", row)).toBeUndefined();
		expect(run("toggle_workspace_managed", row)).toBeUndefined();
		expect(run("toggle_workspace_agent", row)).toEqual({
			kind: "select-context",
			context: { kind: "agent", agentId: "orch" },
		});
		expect(run("focus_editor", row)).toEqual({
			kind: "show-workspace-page",
			workspaceId: "orch-ws",
			page: "editor",
		});
	});

	it("steps the workspace cycle from the row, which is above Scratch, from the row and from a helper", () => {
		expect(
			run("next_workspace", withOrchestrator({ kind: "orchestrator" })),
		).toEqual(passes(SCRATCH));
		expect(
			run(
				"next_workspace",
				withOrchestrator({ kind: "agent", agentId: "helper" }),
			),
		).toEqual(passes(SCRATCH));
		expect(
			run(
				"previous_workspace",
				withOrchestrator({ kind: "agent", agentId: "helper" }),
			),
		).toEqual(passes({ kind: "workspace", workspaceId: "one" }));
	});

	it("does not close it, from its editor or from a helper", () => {
		expect(
			run(
				"close_workspace",
				withOrchestrator({ kind: "workspace", workspaceId: "orch-ws" }),
			),
		).toBeUndefined();
		expect(
			run(
				"close_workspace",
				withOrchestrator({ kind: "agent", agentId: "helper" }),
			),
		).toBeUndefined();
	});
});

describe("Cmd+Q Y: a link to what is selected", () => {
	it("copies the selected Agent's link, canonical or as Markdown", () => {
		const snapshot = snapshotOf({
			workspaces: [one],
			context: { kind: "agent", agentId: "a1" },
		});
		expect(run("copy_link", snapshot)).toEqual({
			kind: "copy-link",
			link: "devhub:agent/a1",
			markdown: false,
		});
		expect(run("copy_markdown_link", snapshot)).toEqual({
			kind: "copy-link",
			link: "devhub:agent/a1",
			markdown: true,
		});
	});

	it("copies a Workspace's link, and nothing on Scratch, whose folder is today's", () => {
		expect(
			run(
				"copy_link",
				snapshotOf({
					workspaces: [one],
					context: { kind: "workspace", workspaceId: "one" },
				}),
			),
		).toMatchObject({ link: "devhub:workspace/one" });
		expect(run("copy_link", snapshotOf())).toBeUndefined();
	});

	it("copies the task open on the Orchestrator row, else the row", () => {
		const orchestrator = snapshotOf({ context: { kind: "orchestrator" } });
		expect(run("copy_link", orchestrator)).toMatchObject({
			link: "devhub:orchestrator",
		});
		expect(
			run("copy_link", {
				...orchestrator,
				orchestratorView: {
					view: { kind: "task", id: 12 },
					seq: 1,
				} as never,
			}),
		).toMatchObject({ link: "devhub:task/12" });
	});
});

describe("deleting the task open over the board", () => {
	it("acts on the task's page or its node's popover, nothing elsewhere", () => {
		const orchestrator = snapshotOf({ context: { kind: "orchestrator" } });
		expect(run("delete_task", orchestrator)).toBeUndefined();
		expect(
			run("delete_task", {
				...orchestrator,
				orchestratorView: {
					view: { kind: "task", id: 12 },
					seq: 1,
				} as never,
			}),
		).toEqual({ kind: "delete-task", taskId: 12, worktree: false });
		expect(
			run("delete_task_and_worktree", {
				...orchestrator,
				orchestratorView: {
					view: { kind: "graph", popover: "t7" },
					seq: 1,
				} as never,
			}),
		).toEqual({ kind: "delete-task", taskId: 7, worktree: true });
		// A gate's popover is no task.
		expect(
			run("delete_task", {
				...orchestrator,
				orchestratorView: {
					view: { kind: "graph", popover: "g3" },
					seq: 1,
				} as never,
			}),
		).toBeUndefined();
		// Off the Orchestrator row, nothing is in view.
		expect(run("delete_task", snapshotOf())).toBeUndefined();
	});
});

describe("the orchestrator's restarts from the command line", () => {
	it("restart and clean restart while one runs, nothing while none does", () => {
		const running = { ...snapshotOf(), orchestratorAgentId: "orch" };
		expect(run("orchestrator_restart", running)).toEqual({
			kind: "orchestrator-restart",
			clean: false,
		});
		expect(run("orchestrator_clean_restart", running)).toEqual({
			kind: "orchestrator-restart",
			clean: true,
		});
		expect(run("orchestrator_restart", snapshotOf())).toBeUndefined();
		expect(run("orchestrator_clean_restart", snapshotOf())).toBeUndefined();
	});
});

describe("what a button or a menu did without a command, now one (#299)", () => {
	const onAgent = (extra: Partial<AgentWire>) =>
		snapshotOf({
			workspaces: [{ ...one, agents: [agent("a1", "one", 0, extra)] }],
			context: { kind: "agent", agentId: "a1" },
		});

	it("continues an Agent in its other presentation, as the row menu does", () => {
		const tui = onAgent({ presentation: "tui" });
		expect(run("continue_in_gui", tui)).toEqual({
			kind: "continue-agent",
			agentId: "a1",
		});
		expect(run("continue_in_terminal", tui)).toBeUndefined();
		const gui = onAgent({ presentation: "gui" });
		expect(run("continue_in_terminal", gui)).toEqual({
			kind: "continue-agent",
			agentId: "a1",
		});
		expect(
			run("continue_in_gui", onAgent({ controlState: { kind: "stopping" } })),
		).toBeUndefined();
	});

	it("switches direct talk on an Agent the Orchestrator answers for, and only there", () => {
		expect(run("toggle_direct_talk", onAgent({}))).toBeUndefined();
		expect(run("toggle_direct_talk", onAgent({ managed: true }))).toEqual({
			kind: "toggle-direct-talk",
			agentId: "a1",
		});
	});

	it("retries and locates only a Workspace that is not available", () => {
		const here = { kind: "workspace", workspaceId: "one" } as const;
		expect(
			run("retry_workspace", snapshotOf({ workspaces: [one], context: here })),
		).toBeUndefined();
		const gone = snapshotOf({
			workspaces: [
				{
					...one,
					state: { kind: "unavailable" },
				} as unknown as WorkspaceWire,
			],
			context: here,
		});
		expect(run("retry_workspace", gone)).toEqual({
			kind: "retry-workspace",
			workspaceId: "one",
		});
		expect(run("locate_workspace", gone)).toEqual({
			kind: "locate-workspace",
			workspaceId: "one",
		});
	});

	it("flips Keep awake from what the snapshot says", () => {
		expect(run("toggle_keep_awake", snapshotOf())).toEqual({
			kind: "keep-awake",
			on: true,
		});
		expect(
			run("toggle_keep_awake", { ...snapshotOf(), keepAwake: true }),
		).toEqual({ kind: "keep-awake", on: false });
	});

	it("runs the menu bar's items and the board's recheck", () => {
		expect(run("open_developer_tools", snapshotOf())).toEqual({
			kind: "open-developer-tools",
		});
		expect(run("open_help", snapshotOf())).toEqual({ kind: "open-help" });
		expect(run("quit", snapshotOf())).toEqual({ kind: "quit" });
		expect(run("orchestrator_recheck", snapshotOf())).toBeUndefined();
		expect(
			run("orchestrator_recheck", {
				...snapshotOf(),
				orchestratorAgentId: "o",
			}),
		).toEqual({ kind: "orchestrator-recheck" });
	});
});
