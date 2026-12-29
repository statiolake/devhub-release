/**
 * Which session of its CLI each open Agent is in (`openSessions.ts`): asked of
 * its conversation, for no longer than a close may wait, and as it is on
 * record.
 */

import { anAgentProfileId } from "../../model/ids.testKit.js";
import { aConfiguredAgentProfile } from "../../model/configTables/agentProfiles.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { agentId, sessionId, type SessionId } from "../../model/ids.js";
import { PLAIN_ASK } from "../../model/agentLaunch.js";
import type { AgentProfileKind } from "../../model/agentProfile.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { toDomainProfile } from "./domainProfile.js";
import { servicesWith } from "./lateServices.testKit.js";
import { OpenSessions } from "./openSessions.js";

const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const SESSION = sessionId("550e8400-e29b-41d4-a716-4466554400c0");

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

/** One Agent of `kind`, whose conversation answers `session`. */
function world(
	session: () => Promise<string | undefined>,
	{
		kind = "claude" as AgentProfileKind,
		known,
		recorded = [],
		readBack = () => Promise.reject(new Error("not asked here")),
	}: {
		readonly kind?: AgentProfileKind;
		readonly known?: SessionId;
		readonly recorded?: readonly string[];
		readonly readBack?: () => Promise<unknown>;
	} = {},
) {
	const model = scratchModel();
	addRunningAgent(
		model,
		model.scratchWorkspaceId,
		AGENT,
		toDomainProfile(
			aConfiguredAgentProfile({
				id: anAgentProfileId(kind),
				display_name: kind,
				kind,
				command: kind,
			}),
		),
	);
	const ports = {
		model: () => model,
	};
	if (known !== undefined) model.setAgentSession(AGENT, known);
	return {
		model,
		sessions: new OpenSessions({
			...ports,
			services: servicesWith({
				agents: { conversations: { session, readBack } } as never,
				tasks: {
					tasks: () => [{ agents: [{ agentId: AGENT, sessions: recorded }] }],
				},
			}),
		}),
	};
}

describe("the session an Agent is in now", () => {
	it("is its conversation's; none is told of an Agent that is gone", async () => {
		const { sessions } = world(async () => SESSION);
		expect(await sessions.now(AGENT)).toBe(SESSION);
		expect(
			await sessions.now(agentId("550e8400-e29b-41d4-a716-4466554400a9")),
		).toBeUndefined();
	});

	it("is not asked of a CLI that names none", async () => {
		const asked = vi.fn(async () => SESSION);
		const { sessions } = world(asked, { kind: "custom" });
		expect(await sessions.now(AGENT)).toBeUndefined();
		expect(asked).not.toHaveBeenCalled();
	});

	it("is unknown, with a word in the log, when it is not told in time or at all", async () => {
		const silent = world(() => new Promise(() => undefined));
		const asked = silent.sessions.now(AGENT);
		await vi.advanceTimersByTimeAsync(3_000);
		expect(await asked).toBeUndefined();

		const failing = world(() => Promise.reject(new Error("the CLI is gone")));
		expect(await failing.sessions.now(AGENT)).toBeUndefined();
		expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(2);
	});
});

describe("what an Agent leaves as it closes", () => {
	const session = async () => undefined;

	it("is its session and what goes on with it, once its conversation is read back", async () => {
		const { sessions } = world(session, {
			readBack: async () => ({ sessionId: SESSION, carries: ["line"] }),
		});
		expect(await sessions.leaving(AGENT)).toEqual({
			session: SESSION,
			carries: ["line"],
		});
	});

	it("is the session on record, and said to be unread, when it is not", async () => {
		const failing = world(session, {
			known: sessionId("known"),
			readBack: () => Promise.reject(new Error("too slow")),
		});
		expect(await failing.sessions.leaving(AGENT)).toEqual({
			session: "known",
			carries: [],
			unread: true,
		});
		expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(1);
	});

	it("is nothing of a CLI whose sessions are not gone on with", async () => {
		const { sessions } = world(session, { kind: "custom" });
		expect(await sessions.leaving(AGENT)).toEqual({
			session: undefined,
			carries: [],
		});
	});
});

describe("the session on record for an Agent", () => {
	it("is the one it is known to run, else the last its task's record names", () => {
		const session = async () => undefined;
		expect(
			world(session, {
				known: sessionId("known"),
				recorded: ["old"],
			}).sessions.recorded(AGENT),
		).toBe("known");
		expect(
			world(session, { recorded: ["old", "last"] }).sessions.recorded(AGENT),
		).toBe("last");
		expect(world(session).sessions.recorded(AGENT)).toBeUndefined();
	});
});

describe("the open Agent on a session", () => {
	it("is the one known to run it, or asked for on it and not started yet", () => {
		const session = async () => undefined;
		const { sessions } = world(session, { known: SESSION });
		expect(sessions.holder(SESSION)?.id).toBe(AGENT);
		expect(sessions.holder(sessionId("another"))).toBeUndefined();

		const starting = world(session);
		const id = agentId("550e8400-e29b-41d4-a716-4466554400a1");
		starting.model.addAgent(
			starting.model.scratchWorkspaceId,
			id,
			starting.model.agent(AGENT)!.profile,
			"none",
			undefined,
			undefined,
			undefined,
			{ ...PLAIN_ASK, resume: SESSION },
		);
		expect(starting.sessions.holder(SESSION)?.id).toBe(id);
	});
});
