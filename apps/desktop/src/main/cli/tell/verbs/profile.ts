/**
 * `profile`: the profiles an Agent can be started with.
 */

import { failureText } from "../../../../model/failure.js";
import { memberProfileProblem } from "../../../../model/startRules.js";
import { memberProblemWords, profileRowText } from "../words/profile.js";
import {
	percentLeft,
	planLimitWindow,
	type UsageReading,
} from "../../../../model/usage.js";
import type { TellCall, VerbTable } from "../call.js";
import type { TellAnswer, TellClock, TellPorts } from "../ports.js";

type Ports = Pick<TellPorts, "profiles" | "profileProblem">;

export function profileVerbs(
	ports: Ports,
	clock: TellClock,
): VerbTable<"profile-list"> {
	return { "profile-list": (_command, call) => list(ports, clock, call) };
}

/**
 * The agent picker's profiles, in its order, with the mode each starts in
 * unless told otherwise and whether its program is there to start —
 * asked on the machine of the workspace the caller is in.
 */
async function list(
	ports: Ports,
	clock: TellClock,
	call: TellCall,
): Promise<TellAnswer> {
	const profiles = ports.profiles();
	const where = call.caller?.workspaceId;
	const rows = await Promise.all(
		profiles.map(async (profile) => {
			const problem = await ports
				.profileProblem(profile.id, where)
				.catch((error: unknown) => failureText(error));
			return {
				...profile,
				available: problem === undefined,
				unavailable: problem ?? null,
			};
		}),
	);
	const now = clock.now();
	const listed = rows.map((row) => {
		const problem = memberProfileProblem(row);
		return {
			...row,
			member:
				problem === undefined ? null : memberProblemWords(row, problem, now),
		};
	});
	// To the Agent that asked, why in its words alone.
	const data = listed.map(({ id, displayName, left, limited, ...row }) => ({
		id,
		name: displayName,
		...row,
		...(left === undefined ? {} : { left: leftData(left) }),
		...(limited === undefined
			? {}
			: {
					limited: {
						...(limited.until === undefined ? {} : { until: limited.until }),
						why: limited.reason.message,
					},
				}),
	}));
	return {
		message:
			listed.length === 0
				? "エージェントのプロファイルは設定されていません。"
				: listed.map((row) => profileRowText(row, now)).join("\n"),
		data: { profiles: data },
	};
}

/** What a profile's plan has left, as `--json` has it: each window's share left, null where it is not known. */
function leftData(left: UsageReading) {
	if (left.kind === "no_plan_limits") return { kind: "none" };
	return {
		kind: left.kind,
		windows: left.windows.map((one) => ({
			...planLimitWindow(one),
			percent: percentLeft(one.usedPercent) ?? null,
			resetsAt: one.resetsAt ?? null,
		})),
	};
}
