/** An Agent asked for in a Workspace of its own, over a real coordinator. */

import type { Effect } from "../../model/coordinator.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import { workspaceLocation } from "../../model/location.js";
import {
	operationId,
	requestedAtPath,
	requestedLocation,
	type ProviderEvent,
	type UserIntent,
} from "../../model/intents.js";
import {
	coordinatorFor,
	scratchModel,
} from "../../model/workspaces.testKit.js";

const WS = workspaceId("550e8400-e29b-41d4-a716-446655440000");
export const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const PROFILE = AgentProfile.create(
	agentProfileId("claude"),
	"Claude",
	"claude",
	"claude",
);

/** A coordinator with one Agent whose launch is under way, and its completion. */
export function launching(profile: AgentProfile = PROFILE) {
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
		coordinator.dispatchUser(intent, operationId(fresh()));
	let launch: Effect | undefined;
	const run = () => {
		for (let next = effects(); next.length > 0; next = effects())
			for (const effect of next) {
				const { kind } = effect;
				if (kind === "persist_state")
					accept({ type: "state_persisted", token: effect.token });
				else if (kind === "resolve_workspace_path")
					accept({
						type: "workspace_path_resolved",
						token: effect.token,
						location: workspaceLocation(
							requestedAtPath(effect.location, effect.location.path),
						),
					});
				else if (kind === "resolve_agent_profile")
					accept({
						type: "profile_resolution_completed",
						token: effect.token,
						workspaceId: WS,
						result: { kind: "resolved", profile },
					});
				else if (kind === "launch_agent") launch = effect;
			}
	};
	dispatch({
		type: "open_folder",
		location: requestedLocation({ kind: "local", path: "/dev/project" }),
	});
	run();
	dispatch({
		type: "create_agent",
		workspaceId: WS,
		profileId: profile.id,
	});
	run();
	const finish = () => {
		if (launch?.kind !== "launch_agent") throw new Error("no launch");
		accept({
			type: "agent_launch_completed",
			token: launch.token,
			agentId: AGENT,
			result: { kind: "started", profile },
		});
	};
	return { coordinator, finish };
}
