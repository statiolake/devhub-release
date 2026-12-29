import { AppModel } from "../../model/appModel.js";
import type { ContainerAttachment } from "../../model/container.js";
import type { NavigationContext } from "../../model/navigationContext.js";
import type { OrchestratorView } from "../../model/orchestratorView.js";
import { OWN_SESSION_KEY, PARENT_KEY } from "../../model/ownSessions.js";
import { groundOf, aKeyStroke } from "./chords.testKit.js";
import { workspaceLocation } from "../../model/location.js";
import {
	AgentProfile,
	type AgentProfileKind,
} from "../../model/agentProfile.js";
import {
	agentId,
	agentProfileId,
	workspaceId,
	type AgentId,
	type WorkspaceId,
} from "../../model/ids.js";
import { Workspace } from "../../model/workspace.js";
import { aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
import { browserWith } from "../../model/browserChrome.testKit.js";
import { taskId } from "../../model/orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
	addRunningAgent,
	codex as codexProfile,
} from "../../model/agents.testKit.js";
import { COMMANDS, type CommandId } from "../../model/commands.js";
import { MainKeymap } from "../../model/keybindings.js";
import { readKey } from "../../model/vimKeys.js";
import { resolveChord, type CommandGround, type KeyStroke } from "./chords.js";
import { wireOf, scratchModel } from "../../model/workspaces.testKit.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import { sidebarWorkspaces } from "../../model/sidebarOrder.js";

/** What a test says of an Agent; what it leaves out is a GUI Agent's that has been read. */
interface AgentSaid {
	readonly id: AgentId;
	readonly kind?: AgentProfileKind;
	readonly managed?: true;
	readonly unread?: true;
	/** The Agent whose conversation it is shown in: a session of DevHub's own. */
	readonly parent?: AgentId;
}

/** What a test says of a Workspace; what it leaves out is an open one's of the person's. */
interface WorkspaceSaid {
	readonly id: WorkspaceId;
	readonly agents: readonly AgentSaid[];
	/** False: the orchestrator opened it by itself. */
	readonly pinned?: false;
	readonly managed?: true;
	/** The repository it is a worktree of. */
	readonly repository?: string;
	readonly container?: ContainerAttachment;
	readonly lastAgentId?: AgentId;
	readonly state?: "closing" | "gone" | "failed" | "under_way";
	/** Its machine does not answer. */
	readonly silent?: true;
}

/** What a test says of the window: the Workspaces from the top, and what is selected. */
interface Said
	extends Partial<
		Pick<CommandGround, "browser" | "keysInPanes" | "recentlyClosed">
	> {
	readonly scratch: WorkspaceSaid;
	readonly workspaces: readonly WorkspaceSaid[];
	readonly context: NavigationContext;
	readonly orchestratorAgentId?: AgentId;
	/** The Workspace at the orchestrator's root. */
	readonly orchestratorWorkspaceId?: WorkspaceId;
	readonly view?: OrchestratorView;
	readonly keepAwake?: true;
}

/**
 * `"a1"` for an Agent that has been read, `"a1!"` for one that is unread.
 *
 * The mark is in the name so that a test's expectation reads as the ring it is
 * walking — `["a1!", "b1", "b2!"]` is the whole fixture — rather than as a
 * second list of ids somewhere else that has to be kept in step with it.
 */
function workspace(
	id: WorkspaceId,
	agentIds: readonly AgentId[],
	extra: Partial<WorkspaceSaid> = {},
): WorkspaceSaid {
	return {
		id,
		agents: agentIds.map((written) =>
			written.endsWith("!")
				? { id: anAgentId(written.slice(0, -1)), unread: true }
				: { id: anAgentId(written) },
		),
		...extra,
	};
}

const rootOf = (id: string) => `/workspaces/${id}`;

function made({ id, state }: WorkspaceSaid): Workspace {
	return new Workspace(
		id,
		workspaceLocation({ kind: "local", path: rootOf(id) }),
		state === "failed" || state === "under_way" ? { stays: true } : undefined,
	);
}

/** The model a test says, with what main's other parts know of it. */
function groundSaid({
	scratch,
	workspaces,
	context,
	orchestratorAgentId,
	orchestratorWorkspaceId,
	view,
	keepAwake,
	browser,
	keysInPanes = false,
	recentlyClosed = 0,
}: Said): CommandGround {
	const all = [scratch, ...workspaces];
	const model = new AppModel(made(scratch));
	for (const one of workspaces) model.addWorkspace(made(one));
	model.setWorkspaceOrder(all.map(({ id }) => id));
	for (const one of all) {
		if (one.pinned !== false) model.pinWorkspace(one.id);
		if (one.managed) model.setWorkspaceManaged(one.id, true);
		if (one.container) model.setWorkspaceContainer(one.id, one.container);
		for (const { id, kind = "claude", managed, parent } of one.agents) {
			const profile = AgentProfile.create(
				agentProfileId(kind),
				kind,
				kind,
				kind,
			);
			model.addAgent(
				one.id,
				id,
				profile,
				"none",
				undefined,
				undefined,
				parent === undefined
					? undefined
					: { [OWN_SESSION_KEY]: "delivery", [PARENT_KEY]: parent },
			);
			model.agentLaunched(id, profile);
			model.setAgentStatus(id, "idle");
			if (managed) model.setAgentManaged(id, true);
		}
		if (one.lastAgentId) model.restoreLastAgent(one.id, one.lastAgentId);
		if (one.state === "closing") model.beginWorkspaceClose(one.id);
		if (one.state === "gone")
			model.markWorkspaceUnavailable(one.id, "root_missing");
		if (one.state === "failed")
			model.workspaceOpeningFailed(one.id, "no such folder");
	}
	if (orchestratorWorkspaceId)
		model.setOrchestratorRoot(rootOf(orchestratorWorkspaceId));
	model.setOrchestratorAgent(orchestratorAgentId);
	if (view) model.showOrchestratorView(view);
	if (keepAwake) model.setKeepAwake(true);
	model.selectContext(context, "explicit");
	for (const { id, unread } of all.flatMap((one) => one.agents))
		if (unread) model.markAgentUnread(id);
	return groundOf(model, {
		browser,
		keysInPanes,
		recentlyClosed,
		repositoryOf: (id) => all.find((one) => one.id === id)?.repository,
		silent: (id) => all.find((one) => one.id === id)?.silent === true,
	});
}

/** Scratch: today's daily-folder Workspace, entry 0 of every sidebar. */
const SCRATCH_ID = aWorkspaceId("0f6b1c52-7a3d-4e18-9c40-5d2e8f7a6b31");
const SCRATCH: NavigationContext = {
	kind: "workspace",
	workspaceId: SCRATCH_ID,
};

/** A window with Scratch in it, first, with no Agents unless `scratch` is given. */
function snapshotOf({
	workspaces = [],
	scratch = workspace(SCRATCH_ID, []),
	context = SCRATCH,
}: Partial<Pick<Said, "workspaces" | "scratch" | "context">> = {}): Said {
	return { scratch, workspaces, context };
}

// Two Agents in one tree have panes of their own, named from the hexadecimal
// digits of their ids.
const ORCHESTRATOR = anAgentId("0c");
const HELPER_AGENT = anAgentId("4e");

const one = workspace(aWorkspaceId("one"), [anAgentId("a1")]);
const two = workspace(aWorkspaceId("two"), [anAgentId("b1"), anAgentId("b2")]);
const empty = workspace(aWorkspaceId("empty"), []);

function run(commandId: CommandId, said: Said) {
	return resolveChord(commandId, groundSaid(said));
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
			jumps({ kind: "workspace", workspaceId: aWorkspaceId("two") }),
		);
	});

	it("does nothing for a digit past the end of the list", () => {
		expect(run("select_entry_3", snapshot)).toBeUndefined();
	});

	it("steps through Scratch and the workspaces, wrapping at both ends", () => {
		expect(run("next_workspace", snapshot)).toEqual(
			selects({ kind: "workspace", workspaceId: aWorkspaceId("one") }),
		);
		expect(run("previous_workspace", snapshot)).toEqual(
			selects({ kind: "workspace", workspaceId: aWorkspaceId("two") }),
		);
		expect(
			run(
				"next_workspace",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "workspace", workspaceId: aWorkspaceId("two") },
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
					context: { kind: "agent", agentId: anAgentId("b2") },
				}),
			),
		).toEqual(selects({ kind: "workspace", workspaceId: aWorkspaceId("one") }));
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
					context: { kind: "agent", agentId: anAgentId("a1") },
				}),
			),
		).toEqual(selects({ kind: "agent", agentId: anAgentId("b1") }));
	});

	it("wraps around the whole list, not around one workspace", () => {
		expect(
			run(
				"next_agent",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "agent", agentId: anAgentId("b2") },
				}),
			),
		).toEqual(selects({ kind: "agent", agentId: anAgentId("a1") }));
		expect(
			run(
				"previous_agent",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "agent", agentId: anAgentId("a1") },
				}),
			),
		).toEqual(selects({ kind: "agent", agentId: anAgentId("b2") }));
	});

	it("starts at the first or the last from a row that is not an Agent", () => {
		expect(run("next_agent", snapshot)).toEqual(
			selects({ kind: "agent", agentId: anAgentId("a1") }),
		);
		expect(run("previous_agent", snapshot)).toEqual(
			selects({ kind: "agent", agentId: anAgentId("b2") }),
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
			scratch: workspace(SCRATCH_ID, [anAgentId("s1")]),
			workspaces: [
				one,
				workspace(aWorkspaceId("two"), [anAgentId("b1"), anAgentId("b2")], {
					lastAgentId: anAgentId("b2"),
				}),
			],
			context: { kind: "workspace", workspaceId: "two" } as NavigationContext,
		};
		expect(run("next_agent", snapshotOf(ring))).toEqual(
			selects({ kind: "agent", agentId: anAgentId("b1") }),
		);
		expect(run("previous_agent", snapshotOf(ring))).toEqual(
			selects({ kind: "agent", agentId: anAgentId("a1") }),
		);
	});

	it("steps from a workspace with no Agents from where its row is", () => {
		const ring = {
			scratch: workspace(SCRATCH_ID, [anAgentId("s1")]),
			workspaces: [one, empty, two],
			context: { kind: "workspace", workspaceId: "empty" } as NavigationContext,
		};
		expect(run("next_agent", snapshotOf(ring))).toEqual(
			selects({ kind: "agent", agentId: anAgentId("b1") }),
		);
		expect(run("previous_agent", snapshotOf(ring))).toEqual(
			selects({ kind: "agent", agentId: anAgentId("a1") }),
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
	const mixedOne = workspace(aWorkspaceId("one"), [
		anAgentId("a1"),
		anAgentId("a2!"),
	]);
	const mixedTwo = workspace(aWorkspaceId("two"), [
		anAgentId("b1!"),
		anAgentId("b2"),
	]);
	const mixed = [mixedOne, mixedTwo];

	function from(agentId: AgentId, commandId: CommandId) {
		return run(
			commandId,
			snapshotOf({ workspaces: mixed, context: { kind: "agent", agentId } }),
		);
	}

	it("skips the Agents that have been read, in sidebar order", () => {
		expect(from(anAgentId("a1"), "next_unread_agent")).toEqual(
			selects({ kind: "agent", agentId: anAgentId("a2") }),
		);
		expect(from(anAgentId("a2"), "next_unread_agent")).toEqual(
			selects({ kind: "agent", agentId: anAgentId("b1") }),
		);
		expect(from(anAgentId("b2"), "previous_unread_agent")).toEqual(
			selects({ kind: "agent", agentId: anAgentId("b1") }),
		);
	});

	it("wraps around the whole ring, crossing workspaces", () => {
		expect(from(anAgentId("b1"), "next_unread_agent")).toEqual(
			selects({ kind: "agent", agentId: anAgentId("a2") }),
		);
		expect(from(anAgentId("a1"), "previous_unread_agent")).toEqual(
			selects({ kind: "agent", agentId: anAgentId("b1") }),
		);
	});

	it("starts at the top from a row that is not an Agent", () => {
		const snapshot = snapshotOf({ workspaces: mixed });
		expect(run("next_unread_agent", snapshot)).toEqual(
			selects({ kind: "agent", agentId: anAgentId("a2") }),
		);
		expect(run("previous_unread_agent", snapshot)).toEqual(
			selects({ kind: "agent", agentId: anAgentId("b1") }),
		);
		// An editor steps from its own row: the first unread Agent under
		// two's row is two's own b1.
		expect(
			run(
				"next_unread_agent",
				snapshotOf({
					workspaces: mixed,
					context: { kind: "workspace", workspaceId: aWorkspaceId("two") },
				}),
			),
		).toEqual(selects({ kind: "agent", agentId: anAgentId("b1") }));
	});

	it("is a no-op with nothing unread, and with no Agents at all", () => {
		const read = snapshotOf({
			workspaces: [one, two],
			context: { kind: "agent", agentId: anAgentId("a1") },
		});
		expect(run("next_unread_agent", read)).toBeUndefined();
		expect(run("previous_unread_agent", read)).toBeUndefined();
		expect(
			run("next_unread_agent", snapshotOf({ workspaces: [empty] })),
		).toBeUndefined();
	});

	it("leaves the unnarrowed cycle alone", () => {
		expect(from(anAgentId("a1"), "next_agent")).toEqual(
			selects({ kind: "agent", agentId: anAgentId("a2") }),
		);
		expect(from(anAgentId("a2"), "next_agent")).toEqual(
			selects({ kind: "agent", agentId: anAgentId("b1") }),
		);
		expect(from(anAgentId("b1"), "previous_agent")).toEqual(
			selects({ kind: "agent", agentId: anAgentId("a2") }),
		);
	});
});

describe("the tab cycle", () => {
	const snapshot = snapshotOf({ workspaces: [one, two] });

	it("walks every row in order without minding which kind it is", () => {
		// global, one, a1, two, b1, b2.
		expect(run("next_tab", snapshot)).toEqual(
			passes({ kind: "workspace", workspaceId: aWorkspaceId("one") }),
		);
		expect(
			run(
				"next_tab",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "workspace", workspaceId: aWorkspaceId("one") },
				}),
			),
		).toEqual(passes({ kind: "agent", agentId: anAgentId("a1") }));
		expect(
			run(
				"next_tab",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "agent", agentId: anAgentId("a1") },
				}),
			),
		).toEqual(passes({ kind: "workspace", workspaceId: aWorkspaceId("two") }));
	});

	it("steps past an Agent shown in another's conversation, from either side", () => {
		const shown = workspace(aWorkspaceId("one"), [], {
			agents: [
				{ id: anAgentId("a1") },
				{ id: anAgentId("a1-fork"), parent: anAgentId("a1") },
				{ id: anAgentId("a2") },
			],
		});
		const from = (agentId: AgentId) =>
			snapshotOf({ workspaces: [shown], context: { kind: "agent", agentId } });
		expect(run("next_tab", from(anAgentId("a1")))).toEqual(
			passes({ kind: "agent", agentId: anAgentId("a2") }),
		);
		expect(run("previous_tab", from(anAgentId("a2")))).toEqual(
			passes({ kind: "agent", agentId: anAgentId("a1") }),
		);
		expect(run("next_agent", from(anAgentId("a1")))).toEqual(
			selects({ kind: "agent", agentId: anAgentId("a2") }),
		);
	});

	it("wraps from the last row back to Scratch", () => {
		expect(
			run(
				"next_tab",
				snapshotOf({
					workspaces: [one, two],
					context: { kind: "agent", agentId: anAgentId("b2") },
				}),
			),
		).toEqual(passes(SCRATCH));
		expect(run("previous_tab", snapshot)).toEqual(
			passes({ kind: "agent", agentId: anAgentId("b2") }),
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
					context: { kind: "agent", agentId: anAgentId("b2") },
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
					workspaces: [
						workspace(aWorkspaceId("two"), [anAgentId("b1"), anAgentId("b2")], {
							lastAgentId: anAgentId("b2"),
						}),
					],
					context: { kind: "workspace", workspaceId: aWorkspaceId("two") },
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
					context: { kind: "workspace", workspaceId: aWorkspaceId("two") },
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
					workspaces: [workspace(aWorkspaceId("empty"), [])],
					context: { kind: "workspace", workspaceId: aWorkspaceId("empty") },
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
					context: { kind: "agent", agentId: anAgentId("b1") },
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
					context: { kind: "agent", agentId: anAgentId("b1") },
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
		const editorOf = (workspaceId: WorkspaceId) => ({
			kind: "show-workspace-page",
			workspaceId,
			page: "editor",
		});
		expect(
			run(
				"focus_editor",
				snapshotOf({
					workspaces: [two],
					context: { kind: "agent", agentId: anAgentId("b1") },
				}),
			),
		).toEqual(editorOf(aWorkspaceId("two")));
		expect(
			run(
				"focus_editor",
				snapshotOf({
					workspaces: [two],
					context: { kind: "workspace", workspaceId: aWorkspaceId("two") },
				}),
			),
		).toEqual(editorOf(aWorkspaceId("two")));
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
		context: { kind: "workspace", workspaceId: aWorkspaceId("two") },
	});
	const onAgent = snapshotOf({
		workspaces: [one, two],
		context: { kind: "agent", agentId: anAgentId("b2") },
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
					workspaces: [
						workspace(aWorkspaceId("shut"), [], { state: "closing" }),
					],
					context: { kind: "workspace", workspaceId: aWorkspaceId("shut") },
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
			kind: "intent",
			intent: { type: "mark_agent_unread", agentId: "b2" },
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
					scratch: workspace(SCRATCH_ID, [anAgentId("s1")]),
					context: { kind: "agent", agentId: anAgentId("s1") },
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
		context: { kind: "workspace", workspaceId: aWorkspaceId("two") },
	});

	it("attaches on any Workspace but Scratch and the Orchestrator's own", () => {
		expect(run("attach_container", onTwo)).toEqual({
			kind: "attach-container",
			workspaceId: "two",
		});
		expect(run("attach_container", snapshotOf())).toBeUndefined();
		expect(
			run("attach_container", {
				...onTwo,
				orchestratorWorkspaceId: aWorkspaceId("two"),
			}),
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
			context: { kind: "workspace", workspaceId: aWorkspaceId("two") },
		});
		expect(run("detach_container", attached)).toEqual({
			kind: "intent",
			intent: { type: "set_workspace_container", workspaceId: "two" },
		});
	});

	it("reopens in the dev container on any Workspace but Scratch and the Orchestrator's own", () => {
		expect(run("reopen_in_container", onTwo)).toEqual({
			kind: "reopen-in-container",
			workspaceId: "two",
		});
		expect(run("reopen_in_container", snapshotOf())).toBeUndefined();
		expect(
			run("reopen_in_container", {
				...onTwo,
				orchestratorWorkspaceId: aWorkspaceId("two"),
			}),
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
			context: { kind: "workspace", workspaceId: aWorkspaceId("two") },
		});
		expect(run("open_container_terminal", attached)).toEqual({
			kind: "open-container-terminal",
			workspaceId: "two",
		});
	});
});

describe("Manage with Orchestrator, by the keyboard and the command line", () => {
	it("hands the selected Agent to the Orchestrator, does nothing on a managed one, and never the Orchestrator itself or a terminal", () => {
		const onB1 = snapshotOf({
			workspaces: [one, two],
			context: { kind: "agent", agentId: anAgentId("b1") },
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
			context: { kind: "agent", agentId: anAgentId("b1") },
		});
		// The person never takes one back.
		expect(run("toggle_workspace_managed", managed)).toBeUndefined();
		expect(
			run("toggle_workspace_managed", {
				...onB1,
				orchestratorAgentId: anAgentId("b1"),
			}),
		).toBeUndefined();
		// Its turns cannot be read.
		expect(
			run(
				"toggle_workspace_managed",
				snapshotOf({
					workspaces: [
						one,
						{
							...two,
							agents: two.agents.map((agent) => ({
								...agent,
								kind: "custom" as const,
							})),
						},
					],
					context: { kind: "agent", agentId: anAgentId("b1") },
				}),
			),
		).toBeUndefined();
	});

	it("sets the managed flag on the selected workspace, and does nothing on a managed one, on Scratch or on the Orchestrator's own", () => {
		const onTwo = snapshotOf({
			workspaces: [one, two],
			context: { kind: "workspace", workspaceId: aWorkspaceId("two") },
		});
		expect(run("toggle_workspace_managed", onTwo)).toEqual({
			kind: "intent",
			intent: {
				type: "set_workspace_managed",
				workspaceId: "two",
				managed: true,
			},
		});
		const managed = snapshotOf({
			workspaces: [one, { ...two, managed: true as const }],
			context: { kind: "workspace", workspaceId: aWorkspaceId("two") },
		});
		expect(run("toggle_workspace_managed", managed)).toBeUndefined();
		expect(run("toggle_workspace_managed", snapshotOf())).toBeUndefined();
		expect(
			run("toggle_workspace_managed", {
				...snapshotOf({
					workspaces: [one],
					context: { kind: "workspace", workspaceId: aWorkspaceId("one") },
				}),
				orchestratorWorkspaceId: aWorkspaceId("one"),
			}),
		).toBeUndefined();
	});
});

describe("the commands that need nothing at all", () => {
	it("opens the pickers, the settings and the help", () => {
		const nothing = snapshotOf();
		expect(run("add_workspace", nothing)).toEqual({
			kind: "add_workspace",
		});
		expect(run("open_tab_picker", nothing)).toEqual({
			kind: "open_tab_picker",
		});
		expect(run("open_issue_picker", nothing)).toEqual({
			kind: "open_issue_picker",
		});
		expect(run("refresh_repositories", nothing)).toEqual({
			kind: "refresh_repositories",
		});
		expect(run("open_settings", nothing)).toEqual({ kind: "open_settings" });
		expect(run("open_log", nothing)).toEqual({ kind: "open_log" });
		expect(run("open_files_privacy_settings", nothing)).toEqual({
			kind: "open-privacy-settings",
			pane: "files_and_folders",
		});
		expect(run("open_full_disk_access_settings", nothing)).toEqual({
			kind: "open-privacy-settings",
			pane: "full_disk_access",
		});
		expect(run("preview_color_theme", nothing)).toEqual({
			kind: "preview_color_theme",
		});
		expect(run("open_task_manager", nothing)).toEqual({
			kind: "open_task_manager",
		});
		expect(run("open_token_manager", nothing)).toEqual({
			kind: "open_token_manager",
		});
		expect(run("install_cli", nothing)).toEqual({ kind: "install_cli" });
		expect(run("import_from_browser", nothing)).toEqual({
			kind: "import_from_browser",
		});
		expect(run("register_secret", nothing)).toEqual({
			kind: "register_secret",
		});
		expect(run("migrate_secrets", nothing)).toEqual({
			kind: "migrate_secrets",
		});
		expect(run("restart_terminals", nothing)).toEqual({
			kind: "restart_terminals",
		});
		expect(run("focus_sidebar", nothing)).toEqual({ kind: "focus_sidebar" });
		// Both directions, unconditionally: the model holds which way round it
		// is, so there is nothing here to decide and nothing to gate on.
		expect(run("toggle_sidebar", nothing)).toEqual({
			kind: "intent",
			intent: { type: "toggle_sidebar" },
		});
		expect(run("show_chord_help", nothing)).toEqual({
			kind: "show_chord_help",
		});
		expect(run("open_command_line", nothing)).toEqual({
			kind: "open_command_line",
		});
		// Back and Forward are offered only where the history has somewhere
		// to go — which is what hides them from the command line otherwise.
		const history = snapshotOf({ context: { kind: "orchestrator" } });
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
			kind: "dismiss_alert",
		});
	});

	it("opens the notification history whether or not anything was said", () => {
		// An empty history is still the history: it says so.
		expect(run("open_notification_history", snapshotOf())).toEqual({
			kind: "open_notification_history",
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

	const repositories = new Map<string, string>([
		[ZEBRA, "/src/zebra"],
		[ZEBRA_WT, "/src/zebra"],
		[ALPHA, "/src/alpha"],
	]);
	const repositoryOf = (id: string) => repositories.get(id);

	function opened() {
		const model = scratchModel("/src/daily/20260923");
		for (const [workspace, path] of [
			[ZEBRA_WT, "/src/zebra_topic"],
			[ALPHA, "/src/alpha"],
			[ZEBRA, "/src/zebra"],
			[MIDDLE, "/src/middle"],
		] as const) {
			model.addWorkspace(
				new Workspace(workspace, workspaceLocation({ kind: "local", path })),
			);
			model.pinWorkspace(workspace);
		}
		addRunningAgent(model, ZEBRA, agentOf("4000b1"), codexProfile);
		addRunningAgent(model, ZEBRA_WT, agentOf("4000b2"), codexProfile);
		addRunningAgent(model, ALPHA, agentOf("4000b3"), codexProfile);
		// MIDDLE deliberately has none: a workspace with no Agents is still a row.
		return model;
	}

	/** `commandId` pressed until each of `rows` could have been stood on, from Scratch. */
	function walked(
		model: AppModel,
		commandId: CommandId,
		rows: readonly NavigationContext[],
	): readonly NavigationContext[] {
		model.selectContext({
			kind: "workspace",
			workspaceId: model.scratchWorkspaceId,
		});
		return rows.map(() => {
			const effect = resolveChord(commandId, groundOf(model, { repositoryOf }));
			if (effect?.kind !== "select-context")
				throw new Error(`${commandId} selects nothing`);
			model.selectContext(effect.context);
			return effect.context;
		});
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
			sidebarWorkspaces(wireOf(opened())).rows.map(
				(workspace) => workspace.label,
			),
		).toEqual(["alpha", "middle", "zebra", "zebra_topic"]);
	});

	it("steps `next_tab` through the rows the sidebar draws", () => {
		const model = opened();
		const rows = sidebarRows(wireOf(model));
		// Round the ring once, ending back where it started.
		expect(walked(model, "next_tab", rows)).toEqual([
			...rows.slice(1),
			rows[0],
		]);
	});

	it("steps `next_agent` through the Agents in the same order", () => {
		const model = opened();
		const agents = sidebarRows(wireOf(model)).filter(
			(row) => row.kind === "agent",
		);
		expect(walked(model, "next_agent", agents)).toEqual(agents);
	});

	it("names the rows a digit selects in the same order", () => {
		const ground = groundOf(opened(), { repositoryOf });
		expect(resolveChord("select_entry_1", ground)).toEqual(
			jumps({ kind: "workspace", workspaceId: ALPHA }),
		);
		// The workspace with no Agents is still an entry, and still visited.
		expect(resolveChord("select_entry_2", ground)).toEqual(
			jumps({ kind: "workspace", workspaceId: MIDDLE }),
		);
	});
});

describe("moving the row that is selected", () => {
	/** A repository with two worktrees, between two folders it may move past. */
	const alpha = workspace(aWorkspaceId("alpha"), [
		anAgentId("a1"),
		anAgentId("a2"),
	]);
	const widget = workspace(aWorkspaceId("widget"), []);
	const wtA = workspace(aWorkspaceId("widget_a"), [], {
		repository: rootOf("widget"),
	});
	const wtB = workspace(aWorkspaceId("widget_b"), [], {
		repository: rootOf("widget"),
	});
	const zebra = workspace(aWorkspaceId("zebra"), []);
	const tree = [alpha, widget, wtA, wtB, zebra];

	const move = (context: NavigationContext, commandId: CommandId) =>
		run(commandId, snapshotOf({ workspaces: tree, context }));

	const onWorkspace = (id: WorkspaceId): NavigationContext => ({
		kind: "workspace",
		workspaceId: id,
	});

	it("moves a repository past the group below it, worktrees and all", () => {
		expect(
			move(onWorkspace(aWorkspaceId("widget")), "move_entry_down"),
		).toEqual({
			kind: "intent",
			intent: {
				type: "reorder_workspaces",
				order: ["alpha", "zebra", "widget", "widget_a", "widget_b"],
			},
		});
	});

	it("moves a worktree within its own group", () => {
		expect(
			move(onWorkspace(aWorkspaceId("widget_b")), "move_entry_up"),
		).toEqual({
			kind: "intent",
			intent: {
				type: "reorder_workspaces",
				order: ["alpha", "widget", "widget_b", "widget_a", "zebra"],
			},
		});
	});

	it("will not lift a worktree over its own repository", () => {
		expect(
			move(onWorkspace(aWorkspaceId("widget_a")), "move_entry_up"),
		).toBeUndefined();
	});

	it("is a no-op at either end of the range", () => {
		expect(
			move(onWorkspace(aWorkspaceId("alpha")), "move_entry_up"),
		).toBeUndefined();
		expect(
			move(onWorkspace(aWorkspaceId("zebra")), "move_entry_down"),
		).toBeUndefined();
		expect(
			move(onWorkspace(aWorkspaceId("widget_b")), "move_entry_down"),
		).toBeUndefined();
	});

	it("moves an Agent within its own workspace", () => {
		expect(
			move({ kind: "agent", agentId: anAgentId("a2") }, "move_entry_up"),
		).toEqual({
			kind: "intent",
			intent: {
				type: "reorder_agents",
				workspaceId: "alpha",
				order: ["a2", "a1"],
			},
		});
		expect(
			move({ kind: "agent", agentId: anAgentId("a1") }, "move_entry_up"),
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
			afterPrefix(aKeyStroke({ key, code: key, command: false, option: true }));
		expect(press("ArrowUp")).toBe("move_entry_up");
		expect(press("ArrowDown")).toBe("move_entry_down");
	});
});

describe("a Workspace's pages and panes", () => {
	const inTree: Said = {
		...snapshotOf({
			workspaces: [one],
			context: { kind: "workspace", workspaceId: aWorkspaceId("one") },
		}),
		keysInPanes: true,
	};
	const onAgent = snapshotOf({
		workspaces: [one],
		context: { kind: "agent", agentId: anAgentId("a1") },
	});

	it("shows a page of the Workspace at its panes, never hides it, with or without an Agent on screen", () => {
		const contexts = [
			[one, { kind: "agent", agentId: anAgentId("a1") }],
			[two, { kind: "workspace", workspaceId: aWorkspaceId("two") }],
			[empty, { kind: "workspace", workspaceId: aWorkspaceId("empty") }],
		] as const;
		for (const page of ["terminal", "browser", "editor", "group"] as const) {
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

	it.each([
		["a page", inTree],
		["an Agent", { ...onAgent, keysInPanes: true as const }],
	])(
		"acts on the panes where they have the keys, whatever the tab holds: %s",
		(_what, snapshot) => {
			expect(run("close_selection", snapshot)).toEqual({
				kind: "pane-words",
				words: ["close", "focused", "--top"],
			});
			expect(run("detach_page", snapshot)).toEqual({
				kind: "pane-words",
				words: ["detach", "focused"],
			});
			expect(run("rename_selection", snapshot)).toEqual({
				kind: "rename-tab",
			});
			expect(run("next_tab", snapshot)).toEqual({
				kind: "pane-words",
				words: ["tab", "next"],
			});
			expect(run("previous_tab", snapshot)).toEqual({
				kind: "pane-words",
				words: ["tab", "prev"],
			});
		},
	);

	it("acts on the Sidebar's row, an Agent's or a Workspace's, where that has the keys", () => {
		// The Workspace's row with the keys in the Sidebar: its rows.
		const { keysInPanes: _, ...onRow } = inTree;
		expect(run("next_tab", onRow)).toEqual(
			passes({ kind: "agent", agentId: anAgentId("a1") }),
		);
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
					context: { kind: "agent", agentId: anAgentId("a1") },
				}),
			),
		).toEqual({ kind: "browser-take-over", workspaceId: "one" });
		// A browser grant is the selected Agent's own.
		expect(
			run(
				"browser_access_private",
				snapshotOf({
					workspaces: [one],
					context: { kind: "agent", agentId: anAgentId("a1") },
				}),
			),
		).toEqual({
			kind: "toggle-agent-grant",
			agentId: "a1",
			grant: "private",
		});
		expect(
			run(
				"agent_access_reset",
				snapshotOf({
					workspaces: [one],
					context: { kind: "agent", agentId: anAgentId("a1") },
				}),
			),
		).toEqual({ kind: "reset-agent-grants", agentId: "a1" });
		const here = snapshotOf({
			workspaces: [one],
			context: { kind: "agent", agentId: anAgentId("a1") },
		});
		// With no browser page there is nothing to pick in; with one, it is
		// the Workspace's.
		expect(run("browser_pick_element", here)).toBeUndefined();
		expect(
			run("browser_pick_element", {
				...here,
				browser: browserWith(),
			}),
		).toEqual({
			kind: "browser",
			workspaceId: "one",
			command: "browser_pick_element",
		});
	});

	it("still focuses the sidebar from the command line", () => {
		expect(run("focus_sidebar", snapshotOf())).toEqual({
			kind: "focus_sidebar",
		});
	});
});

describe("reopening what was closed", () => {
	it("reopens the newest, or lists them, while there is something to reopen", () => {
		const snapshot = { ...snapshotOf(), recentlyClosed: 2 };
		expect(run("reopen_closed", snapshot)).toEqual({ kind: "reopen_closed" });
		expect(run("open_recently_closed", snapshot)).toEqual({
			kind: "open_recently_closed",
		});
	});

	it("is a no-op with nothing closed", () => {
		const snapshot = { ...snapshotOf(), recentlyClosed: 0 };
		expect(run("reopen_closed", snapshot)).toBeUndefined();
		expect(run("open_recently_closed", snapshot)).toBeUndefined();
	});

	it("is Cmd+Q Cmd+Shift+T", () => {
		const stroke: KeyStroke = aKeyStroke({
			key: "T",
			code: "KeyT",
			command: true,
			shift: true,
		});
		expect(afterPrefix(stroke)).toBe("reopen_closed");
	});
});

describe("the Orchestrator row's Workspace", () => {
	const orchestrator = workspace(aWorkspaceId("orch-ws"), [
		ORCHESTRATOR,
		HELPER_AGENT,
	]);
	const withOrchestrator = (context: NavigationContext): Said => ({
		...snapshotOf({ workspaces: [orchestrator, one], context }),
		orchestratorAgentId: ORCHESTRATOR,
		orchestratorWorkspaceId: aWorkspaceId("orch-ws"),
	});

	it("walks its helpers, but neither its row nor the orchestrator agent", () => {
		expect(
			run(
				"next_tab",
				withOrchestrator({ kind: "agent", agentId: HELPER_AGENT }),
			),
		).toEqual(passes(SCRATCH));
		expect(run("previous_tab", withOrchestrator(SCRATCH))).toEqual(
			passes({ kind: "agent", agentId: HELPER_AGENT }),
		);
	});

	it("gives it no digit: 1 is still the first ordinary row", () => {
		expect(run("select_entry_1", withOrchestrator(SCRATCH))).toEqual(
			jumps({ kind: "workspace", workspaceId: aWorkspaceId("one") }),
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
			context: { kind: "agent", agentId: ORCHESTRATOR },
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
				withOrchestrator({ kind: "agent", agentId: HELPER_AGENT }),
			),
		).toEqual(passes(SCRATCH));
		expect(
			run(
				"previous_workspace",
				withOrchestrator({ kind: "agent", agentId: HELPER_AGENT }),
			),
		).toEqual(passes({ kind: "workspace", workspaceId: aWorkspaceId("one") }));
	});

	it("does not close it, from its editor or from a helper", () => {
		expect(
			run(
				"close_workspace",
				withOrchestrator({
					kind: "workspace",
					workspaceId: aWorkspaceId("orch-ws"),
				}),
			),
		).toBeUndefined();
		expect(
			run(
				"close_workspace",
				withOrchestrator({ kind: "agent", agentId: HELPER_AGENT }),
			),
		).toBeUndefined();
	});
});

/**
 * Whether each command would do something now is asked of all of them
 * whenever a command line runs, and the title bar's buttons are command
 * lines: one that could not be resolved from where the window is failed Back,
 * and every other button with it.
 */
describe("a place on screen that is no row of the list walked", () => {
	// In the tree's order: helper, held, m1, Scratch, one, a1. The digits' and
	// the Workspace cycle's list: Scratch, one.
	const on = (context: NavigationContext): Said => ({
		...snapshotOf({
			workspaces: [
				workspace(aWorkspaceId("orch-ws"), [ORCHESTRATOR, HELPER_AGENT]),
				one,
				workspace(aWorkspaceId("held"), [], {
					pinned: false,
					managed: true,
					agents: [{ id: anAgentId("m1"), managed: true }],
				}),
				workspace(aWorkspaceId("loose"), [], { pinned: false }),
			],
			context,
		}),
		orchestratorAgentId: ORCHESTRATOR,
		orchestratorWorkspaceId: aWorkspaceId("orch-ws"),
	});
	const HELPER: NavigationContext = {
		kind: "agent",
		agentId: HELPER_AGENT,
	};
	const ONE: NavigationContext = {
		kind: "workspace",
		workspaceId: aWorkspaceId("one"),
	};
	const LAST: NavigationContext = { kind: "agent", agentId: anAgentId("a1") };
	const inWorkspace = (workspaceId: WorkspaceId): NavigationContext => ({
		kind: "workspace",
		workspaceId,
	});
	const PLACES: readonly [string, NavigationContext][] = [
		["the Orchestrator row", { kind: "orchestrator" }],
		["another tab of its Workspace", inWorkspace(aWorkspaceId("orch-ws"))],
		["the orchestrator agent itself", { kind: "agent", agentId: ORCHESTRATOR }],
		[
			"a Workspace that is the orchestrator's alone",
			inWorkspace(aWorkspaceId("held")),
		],
		["an Agent in it", { kind: "agent", agentId: anAgentId("m1") }],
		[
			"a Workspace nothing holds, drawn nowhere",
			inWorkspace(aWorkspaceId("loose")),
		],
	];

	it.each(PLACES)("every command has an answer from %s", (_, context) => {
		const snapshot = on(context);
		for (const { id } of COMMANDS)
			expect(() => run(id, snapshot), id).not.toThrow();
		expect(run("navigate_back", snapshot)).toEqual({
			kind: "navigate-history",
			direction: "back",
		});
	});

	it.each(PLACES)(
		"the Workspace cycle steps from %s to its first entry, and back to its last",
		(_, context) => {
			expect(run("next_workspace", on(context))).toEqual(passes(SCRATCH));
			expect(run("previous_workspace", on(context))).toEqual(passes(ONE));
		},
	);

	it.each(
		PLACES.filter(
			([, context]) =>
				!(context.kind === "workspace" && context.workspaceId === "held") &&
				!(context.kind === "agent" && context.agentId === "m1"),
		),
	)(
		"the tree is walked from %s from its first row, and back from its last",
		(_, context) => {
			for (const next of ["next_tab", "next_agent"] as const)
				expect(run(next, on(context))).toEqual(passes(HELPER));
			for (const previous of ["previous_tab", "previous_agent"] as const)
				expect(run(previous, on(context))).toEqual(passes(LAST));
		},
	);

	it("a Workspace under the Orchestrator row is a row of the tree, and steps from its own", () => {
		const held = on(inWorkspace(aWorkspaceId("held")));
		expect(run("next_tab", held)).toEqual(
			passes({ kind: "agent", agentId: anAgentId("m1") }),
		);
		expect(run("previous_tab", held)).toEqual(passes(HELPER));
	});
});

describe("Cmd+Q Y: a link to what is selected", () => {
	it("copies the selected Agent's link, canonical or as Markdown", () => {
		const snapshot = snapshotOf({
			workspaces: [one],
			context: { kind: "agent", agentId: anAgentId("a1") },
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
					context: { kind: "workspace", workspaceId: aWorkspaceId("one") },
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
				view: { kind: "task", id: taskId(12) },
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
				view: { kind: "task", id: taskId(12) },
			}),
		).toEqual({ kind: "delete-task", taskId: 12, worktree: false });
		expect(
			run("delete_task_and_worktree", {
				...orchestrator,
				view: { kind: "graph", popover: "t7" },
			}),
		).toEqual({ kind: "delete-task", taskId: 7, worktree: true });
		// A gate's popover is no task.
		expect(
			run("delete_task", {
				...orchestrator,
				view: { kind: "graph", popover: "g3" },
			}),
		).toBeUndefined();
		// Off the Orchestrator row, nothing is in view.
		expect(run("delete_task", snapshotOf())).toBeUndefined();
	});
});

describe("the orchestrator's restarts from the command line", () => {
	it("restart and clean restart while one runs, nothing while none does", () => {
		const running = {
			...snapshotOf({
				workspaces: [workspace(aWorkspaceId("orch-ws"), [ORCHESTRATOR])],
			}),
			orchestratorAgentId: ORCHESTRATOR,
		};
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

describe("what a button or a menu did without a command, now one", () => {
	const onAgent = (extra: Partial<AgentSaid>) =>
		snapshotOf({
			workspaces: [
				{
					...one,
					agents: [{ id: anAgentId("a1"), ...extra }],
				},
			],
			context: { kind: "agent", agentId: anAgentId("a1") },
		});

	it("opens an Agent's CLI in a terminal where DevHub knows how to go on with it", () => {
		expect(run("open_cli_in_terminal", onAgent({ kind: "claude" }))).toEqual({
			kind: "open-cli-in-terminal",
			agentId: "a1",
		});
		expect(
			run("open_cli_in_terminal", onAgent({ kind: "custom" })),
		).toBeUndefined();
	});

	it("asks whom the selected Agent is put together with as a group", () => {
		expect(run("group_agent", onAgent({}))).toEqual({
			kind: "group-agent",
			agentId: "a1",
		});
		// With no Agent selected there is nobody to put together.
		expect(
			run(
				"group_agent",
				snapshotOf({
					workspaces: [
						{
							...one,
							agents: [{ id: anAgentId("a1") }],
						},
					],
					context: { kind: "workspace", workspaceId: one.id },
				}),
			),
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
		const here = {
			kind: "workspace",
			workspaceId: aWorkspaceId("one"),
		} as const;
		expect(
			run("retry_workspace", snapshotOf({ workspaces: [one], context: here })),
		).toBeUndefined();
		const gone = snapshotOf({
			workspaces: [{ ...one, state: "gone" }],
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

	it("retries, and does not locate, one that could not be opened", () => {
		const at = (state: WorkspaceSaid["state"]) =>
			snapshotOf({
				workspaces: [{ ...one, state }],
				context: { kind: "workspace", workspaceId: aWorkspaceId("one") },
			});
		const failed = at("failed");
		expect(run("retry_workspace", failed)).toEqual({
			kind: "retry-workspace",
			workspaceId: "one",
		});
		expect(run("locate_workspace", failed)).toBeUndefined();
		expect(run("retry_workspace", at("under_way"))).toBeUndefined();
	});

	it("retries, and does not locate, one whose machine does not answer", () => {
		const silent = snapshotOf({
			workspaces: [{ ...one, silent: true }],
			context: { kind: "workspace", workspaceId: aWorkspaceId("one") },
		});
		expect(run("retry_workspace", silent)).toEqual({
			kind: "retry-workspace",
			workspaceId: "one",
		});
		expect(run("locate_workspace", silent)).toBeUndefined();
	});

	it("flips Keep awake from what the snapshot says", () => {
		expect(run("toggle_keep_awake", snapshotOf())).toEqual({
			kind: "intent",
			intent: { type: "keep_awake", on: true },
		});
		expect(
			run("toggle_keep_awake", { ...snapshotOf(), keepAwake: true }),
		).toEqual({ kind: "intent", intent: { type: "keep_awake", on: false } });
	});

	it("runs the menu bar's items and the board's recheck", () => {
		expect(run("open_developer_tools", snapshotOf())).toEqual({
			kind: "open_developer_tools",
		});
		expect(run("open_help", snapshotOf())).toEqual({ kind: "open_help" });
		expect(run("quit", snapshotOf())).toEqual({ kind: "quit" });
		expect(run("orchestrator_recheck", snapshotOf())).toBeUndefined();
		expect(
			run("orchestrator_recheck", {
				...snapshotOf({
					workspaces: [workspace(aWorkspaceId("orch-ws"), [anAgentId("o")])],
				}),
				orchestratorAgentId: anAgentId("o"),
			}),
		).toEqual({ kind: "orchestrator_recheck" });
	});
});
