/**
 * An Agent whose launch is under way, over a real coordinator, and that
 * launch's completion.
 */

import {
	anAgentId,
	anOperationId,
	aWorkspaceId,
} from "../../model/ids.testKit.js";
import { claude } from "../../model/agents.testKit.js";
import type { Effect } from "../../model/coordinator.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { workspaceLocation, requestedAtPath } from "../../model/location.js";
import {
	requestedLocation,
	type ProviderEvent,
	type UserIntent,
} from "../../model/intents.js";
import {
	coordinatorFor,
	scratchModel,
} from "../../model/workspaces.testKit.js";

const WS = aWorkspaceId("550e8400-e29b-41d4-a716-446655440000");
export const AGENT = anAgentId("550e8400-e29b-41d4-a716-4466554400a0");
export function launching(profile: AgentProfile = claude) {
	const coordinator = coordinatorFor(scratchModel(), {
		workspaceId: () => WS,
		agentId: () => AGENT,
	});
	let ids = 0;
	const fresh = () =>
		`550e8400-e29b-41d4-a716-${(++ids).toString(16).padStart(12, "0")}`;
	const effects = (): Effect[] =>
		coordinator
			.take()
			.flatMap((event) => (event.kind === "effect" ? [event.effect] : []));
	const accept = (event: ProviderEvent) =>
		coordinator.acceptProviderEvent(event);
	const dispatch = (intent: UserIntent) =>
		coordinator.dispatchUser(intent, anOperationId(fresh()));
	let launch: Effect | undefined;
	const run = () => {
		for (let next = effects(); next.length > 0; next = effects())
			for (const effect of next) {
				const { kind } = effect;
				if (kind === "persist_state")
					accept({ kind: "state_persisted", token: effect.token });
				else if (kind === "resolve_workspace_path")
					accept({
						kind: "workspace_path_resolved",
						token: effect.token,
						location: workspaceLocation(
							requestedAtPath(effect.location, effect.location.path),
						),
					});
				else if (kind === "resolve_agent_profile")
					accept({
						kind: "profile_resolution_completed",
						token: effect.token,
						workspaceId: WS,
						result: { kind: "resolved", profile },
					});
				else if (kind === "launch_agent") launch = effect;
			}
	};
	dispatch({
		kind: "open_folder",
		location: requestedLocation({ kind: "local", path: "/dev/project" }),
	});
	run();
	dispatch({
		kind: "create_agent",
		workspaceId: WS,
		profileId: profile.id,
	});
	run();
	const finish = () => {
		if (launch?.kind !== "launch_agent") throw new Error("no launch");
		accept({
			kind: "agent_launch_completed",
			token: launch.token,
			agentId: AGENT,
			result: { kind: "started", profile },
		});
	};
	return { coordinator, finish };
}
