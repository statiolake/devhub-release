/**
 * `group …`: the Workspaces' group chats (`docs/group-chat.md`).
 */

import type { TellCall, VerbTable } from "../call.js";
import type { TellAnswer, TellPorts } from "../ports.js";
import { nameAndId } from "../../../../model/idNames.js";

type Ports = Pick<TellPorts, "group">;

export function groupVerbs(
	ports: Ports,
): VerbTable<"group-ask" | "group-show"> {
	return {
		"group-ask": (command, call) => {
			const answer = ports.group.ask(call.caller?.agentId, command.handles);
			return { message: answer, data: { answer } };
		},
		"group-show": (command, call) => groupShow(ports, call, command.workspace),
	};
}

/** `group show [W]`: the named Workspace's group, or the caller's own. */
function groupShow(
	ports: Ports,
	call: TellCall,
	name: string | undefined,
): TellAnswer {
	const workspace =
		name !== undefined
			? call.workspace(name)
			: call.workspaceOf(
					call.callerAgent(
						["group", "show"],
						"ワークスペースを名指ししてください: devhub --tell group show <ワークスペース>",
					),
				);
	const group = ports.group.wire(workspace.id);
	const lines = [
		`group of ${nameAndId(workspace.name, workspace.id)}`,
		group.members.length === 0
			? "no members"
			: `members: ${group.members.map((one) => `${one.handle} (${one.kind}, ${one.status})`).join(", ")}`,
		`answering: ${group.floor === undefined ? "なし (マスターの番)" : `${group.floor.handle} (${group.floor.state})`}`,
		`due: ${group.queue.length === 0 ? "none" : group.queue.join(" → ")}`,
		`held: ${group.held.length === 0 ? "none" : group.held.join(", ")}`,
		`この回の残り予算: ${String(group.left)} (回の始めは ${String(group.budget)})`,
		"",
		...group.log.flatMap((entry) => [
			entry.kind === "person"
				? `#${String(entry.n)} master → ${entry.to.length === 0 ? "nobody" : entry.drawn ? `everyone (order: ${entry.to.join(" → ")})` : entry.to.join(", ")}`
				: entry.kind === "said"
					? `#${String(entry.n)} ${entry.handle}${entry.asked.length === 0 ? "" : ` → asks ${entry.asked.join(", ")}`}`
					: `#${String(entry.n)} DevHub`,
			entry.text,
		]),
	];
	return { message: lines.join("\n"), data: group };
}
