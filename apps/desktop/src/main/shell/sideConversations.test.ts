import { describe, expect, it } from "vitest";
import { AgentProfile } from "../../model/agentProfile.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { EMPTY_TRANSCRIPT, type Transcript } from "../../model/conversation.js";
import { theySaid } from "../../model/conversation.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { agentProfileId, sessionId, type AgentId } from "../../model/ids.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { ownSessionMeta } from "../../model/ownSessions.js";
import { SIDE_NOTHING_YET } from "../../model/sideConversation.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { AgentMoves } from "../agent/agentMoves.js";
import type { InjectionRequest } from "./adapters.js";
import type { AskForAgent } from "./askedAgent.js";
import { anOutcome } from "./operations.testKit.js";
import {
	SideConversations,
	type SideConversationsPorts,
} from "./sideConversations.js";

const HOME = aWorkspaceId("workspace-1");
const PARENT = anAgentId("parent");
const SIDE = anAgentId("side");

const talked: Transcript = {
	...EMPTY_TRANSCRIPT,
	session: {
		...EMPTY_TRANSCRIPT.session,
		sessionId: sessionId("s1"),
		aside: { way: "fork", tools: "none" },
	},
	entries: [theySaid("fix it")],
};

const profile = AgentProfile.create(
	agentProfileId("mine"),
	"Mine",
	"claude",
	"claude",
	[],
	new Map(),
);

function world(transcript: Transcript = talked) {
	const model = scratchModel();
	model.addWorkspace(localWorkspace("/work", HOME));
	addRunningAgent(model, HOME, PARENT, profile);
	const moves = new AgentMoves();
	const asked: AskForAgent[] = [];
	const queued: InjectionRequest[] = [];
	const held: AgentId[] = [];
	const closed: AgentId[] = [];
	const addSide = () =>
		addRunningAgent(
			model,
			HOME,
			SIDE,
			profile,
			"none",
			undefined,
			undefined,
			ownSessionMeta("side", PARENT),
		);
	const sides = new SideConversations({
		model: () => model,
		agents: () =>
			fakeOf<ReturnType<SideConversationsPorts["agents"]>>("agents", {
				conversations: {
					of: () =>
						Promise.resolve({
							snapshot: () => Promise.resolve({ transcript }),
						}),
				},
				adapter: {
					queueInjection: (request: InjectionRequest) => {
						queued.push(request);
						return "send";
					},
				},
			}),
		askForAgent: (start) => {
			asked.push(start);
			addSide();
			return Promise.resolve({
				id: SIDE,
				started: Promise.resolve(anOutcome),
			});
		},
		dispatch: () => Promise.resolve(anOutcome),
		moves,
		ownSessions: {
			hold: (id) => held.push(id),
			close: (id) => closed.push(id),
		},
		runsOver: () => ({}),
	});
	const parentGoes = () => {
		model.beginAgentClose(PARENT);
		moves.moved(PARENT);
	};
	moves.observe(model.agents);
	return { sides, model, asked, queued, held, closed, addSide, parentGoes };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("a side conversation", () => {
	it("is a fork of its parent's session, told the person's words first, and goes on with the next", async () => {
		const { sides, asked, queued } = world();
		// At once: the second is not to open another.
		await Promise.all([
			sides.say(PARENT, "/review this"),
			sides.say(PARENT, "and that"),
		]);
		expect(asked).toEqual([
			expect.objectContaining({
				workspaceId: HOME,
				profileId: "mine",
				extraArgs: ["--resume", "s1", "--fork-session"],
				meta: ownSessionMeta("side", PARENT),
			}),
		]);
		expect(queued).toEqual([
			expect.objectContaining({
				agentId: SIDE,
				origin: "side",
				text: expect.stringMatching(/^\/review this\n\n/u) as string,
			}),
			{ agentId: SIDE, origin: "side", text: "and that" },
		]);
	});

	it("is refused of a conversation with nothing in it, and where the CLI forks none", async () => {
		const empty = world({ ...talked, entries: [] });
		await expect(empty.sides.say(PARENT, "why?")).rejects.toThrow(
			SIDE_NOTHING_YET,
		);
		const unable = world({
			...talked,
			session: { ...talked.session, aside: undefined },
		});
		await expect(unable.sides.say(PARENT, "why?")).rejects.toThrow(
			"session/fork",
		);
		expect([...empty.asked, ...unable.asked]).toEqual([]);
	});

	it("is closed by the person, and with its parent", async () => {
		const { sides, closed, parentGoes } = world();
		await sides.say(PARENT, "why?");
		expect(() => sides.close(PARENT)).toThrow("no side conversation");
		expect(closed).toEqual([]);
		sides.close(SIDE);
		expect(closed).toEqual([SIDE]);
		parentGoes();
		await settled();
		expect(closed).toEqual([SIDE, SIDE]);
	});

	it("goes on after a restart of DevHub, until its parent is gone", async () => {
		const { sides, held, closed, addSide, parentGoes } = world();
		addSide();
		sides.goOn();
		await settled();
		expect(held).toEqual([SIDE]);
		expect(closed).toEqual([]);
		parentGoes();
		await settled();
		expect(closed).toEqual([SIDE]);
	});
});
