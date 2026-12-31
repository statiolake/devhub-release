/**
 * What crosses to the pages (`model/sent.ts`): each variant distinct, with what
 * is listed of it inside it. A payload beside its tag, as an optional field,
 * would make `{ state: "available", stateDiagnostic: "cleanup_failed" }`
 * writable. That the reason which crosses is the reason a person reads is
 * `model/closeFailureWords.test.ts`.
 */

import { defaultConfig } from "../../model/config.js";
const BUILT_IN_AGENTS = defaultConfig().agents;
import { domainRefusal, agentRefusal } from "../../model/requestRefusals.js";
import { describe, expect, it } from "vitest";
import {
	claude,
	codex,
	mine,
	addRunningAgent,
} from "../../model/agents.testKit.js";
import {
	CLOSE_STEPS,
	DIAGNOSTIC_CODES,
	type DiagnosticCode,
	type Close,
} from "../../model/close.js";
import { type WorkspaceState } from "../../model/workspace.js";
import { DomainError, DomainErrorCode } from "../../model/domainError.js";
import {
	agentProfilesWire,
	promptCachesWire,
	snapshotWire,
} from "./snapshotWire.js";
import {
	errorWire,
	NamedFailure,
	namedFailureAt,
} from "../../model/failure.js";
import { pageIntent } from "../../ipc/appShell.js";
import type {
	AgentSnapshot,
	AppSnapshot,
	WorkspaceSnapshot,
} from "../../model/appModel.js";
import { bothRead } from "../../model/refusal.js";
import { localWorkspace } from "../../model/workspaces.testKit.js";
import {
	anAgentId,
	aNode,
	aWorkspaceId,
	aTaskId,
} from "../../model/ids.testKit.js";
import {
	sshHost,
	workspaceRoot,
	workspaceLocation,
} from "../../model/location.js";
import type { WorkspaceId } from "../../model/ids.js";
import {
	anAgentSnapshot,
	aWorkspaceSnapshot,
	anAppSnapshot,
} from "../../model/snapshots.testKit.js";
import { aPromptCache } from "../../model/usage.testKit.js";
import { AgentProfile } from "../../model/agentProfile.js";
import type { WorkspaceLocation } from "../../model/location.js";

/** `snapshot` as it crosses, with no group, no home known and no Agent the person talks with. */
const crossed = (snapshot: AppSnapshot) =>
	snapshotWire(
		snapshot,
		"ready",
		() => undefined,
		() => undefined,
		() => false,
	);
const AGENT = anAgentId("11111111-1111-4111-8111-111111111111");
const WORKSPACE = aWorkspaceId("22222222-2222-4222-8222-222222222222");

const agent = (close: Close) =>
	anAgentSnapshot(AGENT, WORKSPACE, { name: "claude 1", close });

const workspace = (
	state: WorkspaceState,
	agents: readonly AgentSnapshot[] = [],
) => aWorkspaceSnapshot(WORKSPACE, "/example", { state, agents });

function projectWorkspace(state: WorkspaceState) {
	return crossed(anAppSnapshot([workspace(state)])).workspaces[0]!.state;
}

function projectClose(close: Close) {
	return crossed(
		anAppSnapshot([{ ...workspace({ kind: "available" }), close }]),
	).workspaces[0]!.close;
}

function projectAgentClose(close: Close) {
	return crossed(
		anAppSnapshot([workspace({ kind: "available" }, [agent(close)])]),
	).workspaces[0]!.agents[0]!.close;
}

const WORKSPACE_STATES: readonly WorkspaceState[] = [
	{ kind: "available" },
	{ kind: "unavailable", reason: "root_missing" },
];

const CLOSES: readonly Close[] = [
	{ kind: "idle" },
	{ kind: "running" },
	{ kind: "failed", step: "editor", diagnostic: "close_editor_unresponsive" },
];

describe("a Workspace's state across the wire", () => {
	it("carries each variant whole", () => {
		for (const state of WORKSPACE_STATES) {
			expect(projectWorkspace(state)).toEqual(state);
		}
	});

	it("gives every variant a distinct wire value", () => {
		const seen = WORKSPACE_STATES.map((state) =>
			JSON.stringify(projectWorkspace(state)),
		);
		expect(new Set(seen).size).toBe(WORKSPACE_STATES.length);
	});
});

describe("a Workspace's close across the wire", () => {
	it("carries each variant whole", () => {
		for (const close of CLOSES) {
			expect(projectClose(close)).toEqual(close);
		}
	});

	it("carries both halves of a failure: the step, and the reason", () => {
		// Every step reports the same handful of diagnostics: without the step nobody
		// knows which one stopped.
		for (const step of CLOSE_STEPS) {
			for (const diagnostic of DIAGNOSTIC_CODES) {
				expect(projectClose({ kind: "failed", step, diagnostic })).toEqual({
					kind: "failed",
					step,
					diagnostic,
				});
			}
		}
	});

	it("says nothing about a close in the Workspace's availability", () => {
		const projected = crossed(
			anAppSnapshot([
				{
					...workspace({ kind: "unavailable", reason: "root_missing" }),
					close: { kind: "running" },
				},
			]),
		).workspaces[0]!;
		expect(projected.state).toEqual({
			kind: "unavailable",
			reason: "root_missing",
		});
		expect(projected.close).toEqual({ kind: "running" });
	});
});

describe("an Agent's close across the wire", () => {
	it("carries each variant whole", () => {
		for (const close of CLOSES) {
			expect(projectAgentClose(close)).toEqual(close);
		}
	});

	it("carries the reason a close failed, whichever it is", () => {
		const codes: readonly DiagnosticCode[] = DIAGNOSTIC_CODES;
		for (const diagnostic of codes) {
			const projected = projectAgentClose({
				kind: "failed",
				step: "agents",
				diagnostic,
			});
			if (projected.kind !== "failed") throw new Error("unreachable");
			expect(projected.diagnostic).toBe(diagnostic);
		}
	});
});

describe("a field nobody listed", () => {
	it("stays in main, however deep it is", () => {
		const unlisted = { notForPages: "notForPages" };
		const held = {
			...agent({ kind: "idle", ...unlisted } as Close),
			...unlisted,
			failure: {
				code: "conversation_failed" as const,
				reason: { message: "gone", shown: "gone", ...unlisted },
				...unlisted,
			},
		};
		const snapshot = {
			...anAppSnapshot([
				{
					...workspace({ kind: "available", ...unlisted } as WorkspaceState, [
						held,
					]),
					...unlisted,
					location: {
						kind: "ssh",
						host: sshHost("nas"),
						path: workspaceRoot("/srv"),
						...unlisted,
					},
					container: { ref: { by: "name", name: "box", ...unlisted } },
				} satisfies WorkspaceSnapshot,
			]),
			...unlisted,
			sidebar: { width: 248, collapsed: false, ...unlisted },
			smartButtons: { gui: { kind: "free", right: 1, bottom: 2, ...unlisted } },
			orchestratorView: {
				view: { kind: "graph", popover: aNode("t1"), ...unlisted },
				arrived: "open",
			},
		} satisfies AppSnapshot;
		const wire = crossed(snapshot);
		expect(JSON.stringify(wire)).not.toContain("notForPages");
		const [row] = wire.workspaces;
		expect(row!.location).toEqual({ kind: "ssh", host: "nas" });
		expect(row!.container).toEqual({ ref: { by: "name", name: "box" } });
		expect(row!.agents[0]!.failure).toEqual({
			code: "conversation_failed",
			reason: { message: "gone", shown: "gone" },
		});
		expect(wire.orchestratorView?.view).toEqual({
			kind: "graph",
			popover: aNode("t1"),
		});
	});
});

describe("the Agents' prompt caches", () => {
	it("are by the Agent, those that have one, and nothing nobody listed", () => {
		const unlisted = { notForPages: true };
		const caches = [
			anAgentSnapshot(anAgentId("a"), WORKSPACE, {
				promptCache: { ...aPromptCache({ ttlSeconds: 300 }), ...unlisted },
			}),
			anAgentSnapshot(anAgentId("b"), WORKSPACE, { promptCache: undefined }),
		];
		expect(promptCachesWire(caches)).toEqual({
			a: aPromptCache({ ttlSeconds: 300 }),
		});
	});
});

describe("the order the projection puts the rows in", () => {
	const row = (id: WorkspaceId, label: string, path: string) =>
		aWorkspaceSnapshot(id, path, { label });

	const A = aWorkspaceId("22222222-2222-4222-8222-22222222000a");
	const B = aWorkspaceId("22222222-2222-4222-8222-22222222000b");
	const W = aWorkspaceId("22222222-2222-4222-8222-22222222000c");

	const project = (order: readonly WorkspaceId[]) =>
		snapshotWire(
			{
				...anAppSnapshot([
					row(B, "beta", "/b"),
					row(A, "alpha", "/a"),
					row(W, "alpha_wt", "/a_wt"),
				]),
				workspaceOrder: order,
			},
			"ready",
			(id) => (id === A || id === W ? "/a" : undefined),
			() => undefined,
			() => false,
		).workspaces;

	it("says which group each row is in, so nobody has to work it out twice", () => {
		expect(project([]).map((one) => [one.label, one.groupKey])).toEqual([
			["alpha", "/a"],
			["alpha_wt", "/a"],
			["beta", "/b"],
		]);
	});

	it("applies the person's arrangement over the automatic rule", () => {
		expect(project([B, A]).map((one) => one.label)).toEqual([
			"beta",
			"alpha",
			"alpha_wt",
		]);
	});
});

/** `~` is a fact about a path and a machine. */
describe("the path a row shows", () => {
	const HOME = "/Users/example";
	const REMOTE_HOME = "/volume1/home/example";

	function rowAt(
		root: string,
		location: WorkspaceLocation,
		home: (id: string) => string,
	) {
		const one = {
			...aWorkspaceSnapshot(WORKSPACE, root),
			location,
		};
		return snapshotWire(
			anAppSnapshot([one]),
			"ready",
			() => undefined,
			(at) => home(at.kind === "ssh" ? at.host : "local"),
			() => false,
		).workspaces[0]!;
	}

	const local = workspaceLocation({ kind: "local", path: "/x" });
	const nas = workspaceLocation({ kind: "ssh", host: "nas", path: "/x" });

	it("abbreviates a folder under this machine's home", () => {
		const row = rowAt(`${HOME}/projects/x`, local, () => HOME);
		expect(row.displayRoot).toBe("~/projects/x");
		expect(row.root).toBe(`${HOME}/projects/x`);
	});

	it("leaves a folder that is not under it alone", () => {
		const row = rowAt("/srv/api", local, () => HOME);
		expect(row.displayRoot).toBe("/srv/api");
	});

	it("uses the remote machine's home for a remote folder", () => {
		// This Mac's home is no prefix of a NAS's.
		const row = rowAt(`${REMOTE_HOME}/api`, nas, (id) =>
			id === "nas" ? REMOTE_HOME : HOME,
		);
		expect(row.displayRoot).toBe("~/api");
	});

	it("shows the true path until the machine has answered", () => {
		// A host not reached yet: longer, never wrong.
		const row = rowAt(`${REMOTE_HOME}/api`, nas, () => "");
		expect(row.displayRoot).toBe(`${REMOTE_HOME}/api`);
	});
});

describe("where the Smart Buttons were dragged, across the wire", () => {
	const place = (spot?: unknown) =>
		pageIntent(
			{
				kind: "place_smart_buttons",
				...(spot === undefined ? {} : { spot }),
			},
			"intent",
		);

	it("carries a place, and a put-back as no place", () => {
		expect(place({ kind: "free", right: 20, bottom: 30 })).toEqual({
			kind: "place_smart_buttons",
			spot: { kind: "free", right: 20, bottom: 30 },
		});
		expect(place({ kind: "anchored", edge: "top", along: 40 })).toEqual({
			kind: "place_smart_buttons",
			spot: { kind: "anchored", edge: "top", along: 40 },
		});
		expect(place()).toEqual({ kind: "place_smart_buttons" });
	});

	it("refuses a place that is not one", () => {
		expect(() => place({ kind: "free", right: -3, bottom: 0 })).toThrow(
			/fault of DevHub's own/u,
		);
		expect(() => place({ kind: "anchored", edge: "under", along: 0 })).toThrow(
			/fault of DevHub's own/u,
		);
		expect(() => place({ kind: "anchored", edge: "top", along: -1 })).toThrow(
			/fault of DevHub's own/u,
		);
		expect(() => place({ kind: "free", right: "20", bottom: 0 })).toThrow(
			/fault of DevHub's own/u,
		);
		expect(() => place(null)).toThrow(/fault of DevHub's own/u);
	});
});

describe("a name somebody gave an Agent, across the wire", () => {
	const project = (named: boolean) =>
		crossed(
			anAppSnapshot([
				workspace({ kind: "available" }, [
					{ ...agent({ kind: "running" }), named },
				]),
			]),
		).workspaces[0]!.agents[0]!;

	it("says named when somebody named it", () => {
		expect(project(true).named).toBe(true);
	});

	it("says it is not when the name is DevHub's own label", () => {
		expect(project(false).named).toBe(false);
	});
});

describe("an intent that is main's own", () => {
	const AGENT = "33333333-3333-4333-8333-333333333333";
	const WORKSPACE = "22222222-2222-4222-8222-222222222222";

	it("is refused of a page, which has none of them to ask for", () => {
		for (const given of [
			{ kind: "reset_agent_name", agentId: AGENT },
			{ kind: "set_agent_meta", agentId: AGENT, key: "role" },
			{ kind: "reconcile_agent", agentId: AGENT },
			{ kind: "retry_workspace", workspaceId: WORKSPACE },
			{ kind: "locate_workspace", workspaceId: WORKSPACE, path: "/dev/a" },
			{ kind: "open_folder", path: "/dev/a" },
			{ type: "nothing_known" },
			{},
			undefined,
		])
			expect(() => pageIntent(given, "intent")).toThrow(
				/fault of DevHub's own/u,
			);
	});

	it("detaches a container, and never attaches the one a page names", () => {
		const detach = {
			kind: "set_workspace_container",
			workspaceId: WORKSPACE,
		} as const;
		expect(pageIntent(detach, "intent")).toEqual(detach);
		expect(() =>
			pageIntent(
				{
					...detach,
					container: { ref: { by: "name", name: "app" }, user: "dev" },
				},
				"intent",
			),
		).toThrow(/main alone attaches one/u);
	});
});

describe("why a selection moves, across the wire", () => {
	const WORKSPACE = "22222222-2222-4222-8222-222222222222";
	const select = (reason?: unknown) =>
		pageIntent(
			{
				kind: "select_context",
				context: { kind: "workspace", workspaceId: WORKSPACE },
				...(reason === undefined ? {} : { reason }),
			},
			"intent",
		);

	it("carries an explicit destination (a click on a Sidebar row)", () => {
		expect(select("explicit")).toMatchObject({ reason: "explicit" });
	});

	it("says nothing for passing through, and refuses a word it does not know", () => {
		expect("reason" in select()).toBe(false);
		expect(() => select("sideways")).toThrow(/fault of DevHub's own/u);
	});
});

describe("an automatic action ticked, across the wire", () => {
	const AGENT = "33333333-3333-4333-8333-333333333333";
	const tick = (actionId: unknown, automatic: unknown) =>
		pageIntent(
			{
				kind: "set_automatic_action",
				agentId: AGENT,
				actionId,
				automatic,
			},
			"intent",
		);

	it("carries which action, for which Agent, on or off", () => {
		expect(tick("fix_ci", true)).toEqual({
			kind: "set_automatic_action",
			agentId: AGENT,
			actionId: "fix_ci",
			automatic: true,
		});
	});

	it("refuses an action that is not named, and a tick that is not one", () => {
		expect(() => tick("", true)).toThrow(/fault of DevHub's own/u);
		expect(() => tick(3, true)).toThrow(/fault of DevHub's own/u);
		expect(() => tick("fix_ci", "yes")).toThrow(/fault of DevHub's own/u);
	});
});

describe("how an Agent is shown, across the wire", () => {
	const WORKSPACE = "22222222-2222-4222-8222-222222222222";
	const request = (presentation?: unknown) =>
		pageIntent(
			{
				kind: "create_agent",
				workspaceId: WORKSPACE,
				profileId: "claude",
				...(presentation === undefined ? {} : { presentation }),
			},
			"intent",
		);

	it("carries no presentation from a New Agent's request, whatever it says", () => {
		expect(request()).not.toHaveProperty("presentation");
		expect(request("tui")).not.toHaveProperty("presentation");
	});

	it("offers each profile's presentation, and no other to choose", () => {
		const custom = mine;
		expect(
			agentProfilesWire([claude, custom], BUILT_IN_AGENTS).profiles,
		).toEqual([
			{
				id: "claude",
				displayName: "Claude",
				kind: "claude",
				presentation: "gui",
				model: BUILT_IN_AGENTS.claude.model,
				effort: BUILT_IN_AGENTS.claude.effort,
			},
			{
				id: "mine",
				displayName: "Mine",
				kind: "custom",
				presentation: "tui",
			},
		]);
	});

	it("says the model a Claude Agent's arguments name, and none when they name none", () => {
		const base = agent({ kind: "running" });
		const shown = crossed(
			anAppSnapshot([
				workspace({ kind: "available" }, [
					{
						...base,
						profile: AgentProfile.create(
							base.profile.id,
							"Claude",
							"claude",
							"claude",
							["--model", "haiku"],
						),
					},
				]),
			]),
		);
		expect(shown.workspaces[0]!.agents[0]!.model).toBe("haiku");
		const none = crossed(
			anAppSnapshot([workspace({ kind: "available" }, [base])]),
		);
		expect(none.workspaces[0]!.agents[0]).not.toHaveProperty("model");
	});

	it("says how each Agent was launched", () => {
		const shown = crossed(
			anAppSnapshot([
				workspace({ kind: "available" }, [
					{ ...agent({ kind: "running" }), presentation: "gui" },
				]),
			]),
		).workspaces[0]!.agents[0]!;
		expect(shown.presentation).toBe("gui");
	});
});

describe("a refusal the model raises", () => {
	it("is a named failure under the title its domain code reads as", () => {
		const cases: readonly [DomainErrorCode, string][] = [
			[DomainErrorCode.UnknownWorkspace, "unknown_context"],
			[DomainErrorCode.UnknownAgent, "unknown_context"],
			[DomainErrorCode.WorkspaceUnavailable, "workspace_unavailable"],
			[DomainErrorCode.WorkspaceClosing, "workspace_closing"],
			[DomainErrorCode.WorkspaceClosingFailed, "workspace_close_failed"],
			[DomainErrorCode.InvalidProfile, "agent_profile_unavailable"],
			[DomainErrorCode.ScratchCannotClose, "request_refused"],
		];
		for (const [code, wire] of cases) {
			const refusal = domainRefusal(code);
			expect(refusal).toBeInstanceOf(NamedFailure);
			expect(errorWire(refusal)).toBe(refusal.wire);
			expect(refusal.wire.code).toBe(wire);
		}
	});

	it("carries the raiser's sentence as its detail", () => {
		expect(
			domainRefusal(DomainErrorCode.InvalidProfile, "only as a terminal").wire,
		).toMatchObject({
			code: "agent_profile_unavailable",
			summary: "このプロファイルからエージェントを起動できませんでした。",
			detail: "only as a terminal",
		});
		expect(namedFailureAt("operation_pending").wire).not.toHaveProperty(
			"detail",
		);
	});

	it("says why a terminal is refused the orchestrator, whichever way the refusal came", () => {
		const refusal = domainRefusal(DomainErrorCode.TerminalAgentUnmanageable);
		expect(refusal.wire.code).toBe("invalid_intent");
		expect(refusal.wire.detail).toMatch(
			/^Orchestrator の管理下に置くことはできません: ターミナル \(TUI\) のエージェントは Orchestrator の管理下に置けません — DevHub はそのターンの内容を読めない/u,
		);
	});

	it("names the Agent port's refusal by what the port said", () => {
		// What was said to the asker goes with the person's words where it says more.
		expect(
			agentRefusal({
				code: "tmux_session_conflict",
				reason: {
					message: "taken by %3",
					shown: "ほかの DevHub が使っています。",
				},
			}).wire,
		).toMatchObject({
			code: "tmux_session_conflict",
			detail: "ほかの DevHub が使っています。",
			technical: "taken by %3",
		});
		expect(
			agentRefusal({ code: "tmux_session_conflict", reason: bothRead("taken") })
				.wire,
		).not.toHaveProperty("technical");
		expect(agentRefusal({ code: "agent_runtime_unavailable" }).wire.code).toBe(
			"agent_runtime_unavailable",
		);
		// A conversation's failure is drawn on its row.
		expect(() => agentRefusal({ code: "conversation_failed" })).toThrow(
			/not a port refusal/,
		);
	});

	it("is not a bare DomainError, which only the coordinator converts", () => {
		// One that escaped the coordinator is a broken invariant.
		expect(
			errorWire(new DomainError(DomainErrorCode.WorkspaceClosing)).code,
		).toBe("unexpected_failure");
	});
});

describe("an Agent's terminal, across the wire", () => {
	const WS = aWorkspaceId("22222222-2222-4222-8222-222222222222");
	const AG = anAgentId("33333333-3333-4333-8333-333333333333");

	async function withAgent() {
		const { scratchModel } = await import("../../model/workspaces.testKit.js");
		const model = scratchModel();
		model.addWorkspace(localWorkspace("/dev/w", WS));
		addRunningAgent(model, WS, AG, codex);
		model.selectContext({ kind: "agent", agentId: AG });
		return model;
	}

	it("marks no managed Agent unread unless the person talks with it", async () => {
		const model = await withAgent();
		model.selectContext({
			kind: "workspace",
			workspaceId: model.snapshot().scratchWorkspaceId,
		});
		model.setAgentStatus(AG, "working");
		model.setAgentStatus(AG, "idle");
		const unread = (direct: boolean) =>
			snapshotWire(
				model.snapshot(),
				"ready",
				() => undefined,
				() => undefined,
				() => direct,
			).workspaces.flatMap((one) => one.agents ?? [])[0]?.drawn.unread;
		expect(unread(false)).toBeDefined();
		model.setAgentManaged(AG, true);
		expect(unread(false)).toBeUndefined();
		expect(unread(true)).toBeDefined();
	});

	it("takes an Agent row's Manage with Orchestrator, and refuses any other flag: the person never takes one out", () => {
		const manage = (managed: unknown) =>
			pageIntent(
				{
					kind: "set_agent_managed",
					agentId: AG,
					managed,
				},
				"intent",
			);
		expect(manage(true)).toEqual({
			kind: "set_agent_managed",
			agentId: AG,
			managed: true,
		});
		expect(() => manage(false)).toThrow(/fault of DevHub's own/u);
		expect(() => manage("yes")).toThrow(/fault of DevHub's own/u);
		const workspace = (managed: unknown) =>
			pageIntent(
				{
					kind: "set_workspace_managed",
					workspaceId: WS,
					managed,
				},
				"intent",
			);
		expect(workspace(true)).toEqual({
			kind: "set_workspace_managed",
			workspaceId: WS,
			managed: true,
		});
		expect(() => workspace(false)).toThrow(/fault of DevHub's own/u);
	});

	it("takes the Keep awake switch, and refuses what it could not be", () => {
		const keep = (value: unknown) =>
			pageIntent({ kind: "keep_awake", on: value }, "intent");
		expect(keep(true)).toEqual({ kind: "keep_awake", on: true });
		expect(keep(false)).toEqual({ kind: "keep_awake", on: false });
		expect(() => keep("yes")).toThrow(/fault of DevHub's own/u);
	});
});

describe("the Orchestrator pane's intents", () => {
	it("reads a view, and its reason", () => {
		expect(
			pageIntent(
				{
					kind: "show_orchestrator_view",
					view: { kind: "task", id: aTaskId(3) },
					reason: "explicit",
				},
				"intent",
			),
		).toEqual({
			kind: "show_orchestrator_view",
			view: { kind: "task", id: aTaskId(3) },
			reason: "explicit",
		});
		expect(() =>
			pageIntent(
				{
					kind: "show_orchestrator_view",
					view: { kind: "terminal" },
				},
				"intent",
			),
		).toThrow();
		expect(pageIntent({ kind: "leave_orchestrator_view" }, "intent")).toEqual({
			kind: "leave_orchestrator_view",
		});
	});

	it("refuses a view that names nothing", () => {
		for (const view of [
			{ kind: "task", id: 0 },
			{ kind: "task", id: "3" },
			{ kind: "files" },
			{ kind: "file", path: "decisions.md" },
			{ kind: "tab" },
		])
			expect(() =>
				pageIntent(
					{
						kind: "show_orchestrator_view",
						view,
					},
					"intent",
				),
			).toThrow(/fault of DevHub's own/u);
	});
});
