import { OWNER } from "./tmux.testKit.js";
import {
	aNumberedPtyId,
	aWorkspaceId,
	anAgentId,
} from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { heldAgentIds } from "../../model/snapshotKeys.js";
import type { OwnedSessionRecord } from "./ports.js";
import {
	strayCommands,
	strayName,
	sweepAccounting,
	type SweepAccounting,
	sweepPlan,
} from "./sessionAccounting.js";
import {
	heldState,
	before,
	theirs,
	mine,
	accounting,
	agentSession,
	workspaceSession,
	AGENT_TWO,
	AGENT_ONE,
	WORKSPACE_ONE,
} from "./sessionAccounting.testKit.js";
const WORKSPACE_TWO = aWorkspaceId("22222222-2222-4222-8222-222222222222");

function unaccountedSessions(
	records: readonly OwnedSessionRecord[],
	accounted: SweepAccounting,
): readonly OwnedSessionRecord[] {
	return sweepPlan(
		records.map((record) => ({ record, owner: OWNER })),
		accounted,
		OWNER,
	).close;
}

const SCRATCH: OwnedSessionRecord = {
	kind: "scratch",
	sessionName: "devhub-scratch",
};

describe("what the model and the state account for", () => {
	const sessions = [
		agentSession(anAgentId(AGENT_ONE), aWorkspaceId(WORKSPACE_ONE)),
		agentSession(anAgentId(AGENT_TWO), aWorkspaceId(WORKSPACE_ONE)),
	];
	const model = [{ id: WORKSPACE_ONE, agents: [{ id: AGENT_ONE }] }];

	it("is an Agent held for a key its snapshot gives, by its record in the state", () => {
		const held = heldAgentIds(heldState());
		expect(held).toEqual([AGENT_TWO]);
		expect(
			unaccountedSessions(sessions, sweepAccounting(model, held, true)),
		).toEqual([]);
		expect(
			unaccountedSessions(sessions, sweepAccounting(model, [], true)).map(
				(session) => session.sessionName,
			),
		).toEqual([`ag-${AGENT_TWO}`]);
	});

	it("ends nothing while the state is not wholly known", () => {
		const plan = sweepPlan(
			sessions.map((record) => ({ record, owner: OWNER })),
			sweepAccounting(model, [], false),
			OWNER,
		);
		expect(plan.close).toEqual([]);
		expect(plan.unsure).toEqual([sessions[1]]);
	});

	it("takes every terminal session", () => {
		const accounted = sweepAccounting(model, [], true);
		expect([...accounted.agentIds]).toEqual([AGENT_ONE]);
		expect([...accounted.workspaceIds]).toEqual([WORKSPACE_ONE]);
		const terminal: OwnedSessionRecord = {
			kind: "terminal",
			terminalId: AGENT_ONE,
			workspaceId: aWorkspaceId(WORKSPACE_ONE),
			sessionName: `tm-${AGENT_ONE}`,
		};
		expect(
			unaccountedSessions(
				[workspaceSession(aWorkspaceId(WORKSPACE_ONE)), terminal],
				accounted,
			),
		).toEqual([terminal]);
	});
});

describe("which owned sessions nothing accounts for", () => {
	it("keeps the ones the model still has, and reaps the old scratch anchor", () => {
		const stray = unaccountedSessions(
			[
				SCRATCH,
				workspaceSession(aWorkspaceId(WORKSPACE_ONE)),
				agentSession(anAgentId(AGENT_ONE), aWorkspaceId(WORKSPACE_ONE)),
			],
			accounting([WORKSPACE_ONE], [AGENT_ONE]),
		);
		expect(stray).toEqual([SCRATCH]);
	});

	it("names a terminal session whose Workspace is gone and an Agent's whose Agent is", () => {
		const stray = unaccountedSessions(
			[
				SCRATCH,
				workspaceSession(aWorkspaceId(WORKSPACE_ONE)),
				workspaceSession(WORKSPACE_TWO),
				agentSession(anAgentId(AGENT_ONE), aWorkspaceId(WORKSPACE_ONE)),
				agentSession(anAgentId(AGENT_TWO), WORKSPACE_TWO),
			],
			accounting([WORKSPACE_ONE], [AGENT_ONE]),
		);
		expect(stray.map((session) => session.sessionName)).toEqual([
			"devhub-scratch",
			`ws-${WORKSPACE_TWO.slice(0, 20)}`,
			`ag-${AGENT_TWO}`,
		]);
	});
});

describe("whose sessions a sweep may close", () => {
	it("closes only its own that its model no longer names", () => {
		const plan = sweepPlan(
			[
				mine(agentSession(anAgentId(AGENT_ONE), aWorkspaceId(WORKSPACE_ONE))),
				mine(agentSession(anAgentId(AGENT_TWO), aWorkspaceId(WORKSPACE_ONE))),
			],
			accounting([WORKSPACE_ONE], [AGENT_ONE]),
			OWNER,
		);
		expect(plan.close.map((one) => one.sessionName)).toEqual([
			`ag-${AGENT_TWO}`,
		]);
		expect(plan.strays).toEqual([]);
	});

	it("never closes another DevHub's on a host two Macs reach, and says it is there", () => {
		const plan = sweepPlan(
			[
				theirs(SCRATCH),
				theirs(workspaceSession(WORKSPACE_TWO)),
				theirs(agentSession(anAgentId(AGENT_TWO), WORKSPACE_TWO)),
				mine(agentSession(anAgentId(AGENT_ONE), aWorkspaceId(WORKSPACE_ONE))),
			],
			accounting([WORKSPACE_ONE], [AGENT_ONE]),
			OWNER,
		);
		expect(plan.close).toEqual([]);
		expect(plan.adopt).toEqual([]);
		expect(plan.strays.map((one) => one.record.sessionName)).toEqual([
			"devhub-scratch",
			`ws-${WORKSPACE_TWO.slice(0, 20)}`,
			`ag-${AGENT_TWO}`,
		]);
	});

	it("adopts one from before owners that its model names, and leaves one it does not", () => {
		const plan = sweepPlan(
			[
				before(agentSession(anAgentId(AGENT_ONE), aWorkspaceId(WORKSPACE_ONE))),
				before(agentSession(anAgentId(AGENT_TWO), aWorkspaceId(WORKSPACE_ONE))),
			],
			accounting([WORKSPACE_ONE], [AGENT_ONE]),
			OWNER,
		);
		expect(plan.adopt.map((one) => one.sessionName)).toEqual([
			`ag-${AGENT_ONE}`,
		]);
		expect(plan.close).toEqual([]);
		expect(plan.strays.map((one) => one.record.sessionName)).toEqual([
			`ag-${AGENT_TWO}`,
		]);
	});
});

describe("a PTY", () => {
	const PTY = aNumberedPtyId(1);
	const pty = (
		terminal: boolean,
		workspaceId: typeof WORKSPACE_TWO | undefined,
	): OwnedSessionRecord => ({
		kind: "pty",
		ptyId: PTY,
		runs: terminal
			? { kind: "terminal" }
			: { kind: "agent", agentId: AGENT_TWO },
		workspaceId,
		sessionName: "devhub-pty",
	});

	it("that is a terminal is its Workspace's, and goes with it", () => {
		const accounted = accounting([WORKSPACE_ONE], [AGENT_ONE]);
		const left = pty(true, WORKSPACE_TWO);
		expect(
			unaccountedSessions(
				[left, pty(true, WORKSPACE_ONE), pty(true, undefined)],
				accounted,
			),
		).toEqual([left]);
		// An Agent's is the Agent's, whatever its Workspace.
		expect(unaccountedSessions([pty(false, WORKSPACE_ONE)], accounted)).toEqual(
			[pty(false, WORKSPACE_ONE)],
		);
	});

	it("left running is named, looked at and ended as its window, never as the session of all", () => {
		const record = pty(true, WORKSPACE_TWO);
		expect(strayName(record)).toBe(`devhub-pty:${PTY}`);
		const [look, end] = strayCommands(record);
		expect(look.at(-1)).toContain(PTY);
		expect(end[0]).toBe("kill-window");
		expect(end.at(-1)).toContain(PTY);
	});
});
