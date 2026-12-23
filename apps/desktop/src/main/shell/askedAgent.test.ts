/**
 * An Agent asked for (`askedAgent.ts`): there at once, started later, and what
 * its launch is for until then. Against the coordinator itself.
 */

import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentProfileId, sessionId } from "../../model/ids.js";
import {
	operationId,
	type IntentOutcome,
	type UserIntent,
} from "../../model/intents.js";
import {
	coordinatorFor,
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { AskedAgents, type AskedAgentsPorts } from "./askedAgent.js";

const CLAUDE = AgentProfile.create(
	agentProfileId("claude"),
	"Claude",
	"claude",
	"claude",
);

function world(ports: Partial<AskedAgentsPorts> = {}) {
	const model = scratchModel();
	const workspace = localWorkspace("/dev/widget");
	model.addWorkspace(workspace);
	const coordinator = coordinatorFor(model);
	const dispatched: UserIntent[] = [];
	const ends: ((outcome: IntentOutcome) => void)[] = [];
	const agents = new AskedAgents({
		coordinator,
		dispatch: (intent, began) => {
			dispatched.push(intent);
			const operation = operationId(randomUUID());
			const outcome = coordinator.dispatchUser(intent, operation);
			began(operation);
			// The profile is found at once, as the running app answers it.
			for (const event of coordinator.take())
				if (
					event.kind === "effect" &&
					event.effect.kind === "resolve_agent_profile"
				)
					coordinator.acceptProviderEvent({
						type: "profile_resolution_completed",
						token: event.effect.token,
						workspaceId: workspace.id,
						result: { kind: "resolved", profile: CLAUDE },
					});
			return outcome.kind === "deferred"
				? new Promise((resolve) => ends.push(resolve))
				: Promise.resolve(outcome);
		},
		waitsForTrust: () => false,
		holder: () => undefined,
		tryAgain: () => Promise.resolve(),
		...ports,
	});
	return { agents, model, workspace, dispatched, ends };
}

describe("an Agent asked for", () => {
	it("is in the model before it has started, with what it is for on record", async () => {
		const { agents, model, workspace } = world();
		const seen: string[] = [];
		const asked = await agents.ask(
			{ workspaceId: workspace.id, profileId: CLAUDE.id },
			{ role: "router" },
			(id) => seen.push(id),
		);
		expect(model.agent(asked.id)?.launch).toBeDefined();
		expect(seen).toEqual([asked.id]);
		expect(agents.contextOf(asked.id)).toEqual({ role: "router" });
	});

	it("on a session an open Agent is on is that Agent, gone to; none is started beside it", async () => {
		const tried: string[] = [];
		const { agents, model, workspace, dispatched } = world({
			holder: (session) =>
				session === "s-1" ? model.agents.at(-1) : undefined,
			tryAgain: async (id) => {
				tried.push(id);
			},
		});
		const start = { workspaceId: workspace.id, profileId: CLAUDE.id };
		const first = await agents.ask({ ...start, resume: sessionId("s-0") });
		const before = model.agents.length;
		dispatched.length = 0;

		const again = await agents.ask({ ...start, resume: sessionId("s-1") });
		expect(again.id).toBe(first.id);
		expect(dispatched).toEqual([
			{
				type: "select_context",
				context: { kind: "agent", agentId: first.id },
				reason: "explicit",
			},
		]);
		dispatched.length = 0;
		await agents.ask({ ...start, resume: sessionId("s-1"), focus: "none" });
		expect(dispatched).toEqual([]);
		expect(tried).toEqual([]);

		// A place named for its pane: an Agent is in one pane, so it says whose it is.
		await expect(
			agents.ask({
				...start,
				resume: sessionId("s-1"),
				place: { kind: "tab", focus: false },
			}),
		).rejects.toThrow(first.id);
		expect(model.agents).toHaveLength(before);
	});

	it("is among those a trust question holds only while it is the one that waits", async () => {
		const waiting = new Set<string>();
		const { agents, model, workspace } = world({
			waitsForTrust: (id) => waiting.has(id),
		});
		const asked = await agents.ask({
			workspaceId: workspace.id,
			profileId: CLAUDE.id,
		});
		waiting.add("another");
		expect(agents.awaitingTrust()).toEqual([]);
		waiting.add(asked.id);
		expect(agents.awaitingTrust()).toEqual([
			{ agent: model.agent(asked.id), workspace, task: undefined },
		]);
	});
});
