/**
 * What a command does to an Agent in the person's place — ends it, takes it
 * over, steers it or answers for it — is the caller's to do to its own
 * (`AppModel.agentIsOf`); of any other the person is asked first, once, by
 * the question a pane's close asks (`PaneRights.permitOverAgents`). What an
 * Agent only says to another under its own name (`agent send`) asks nothing.
 *
 * Asked last, when nothing else would refuse the command: the person never
 * answers for one that then fails.
 */

import { standing } from "../../standing.js";
import type { DoneToAgents } from "../../pane/paneRights.js";
import type { Agent } from "../../../model/agent.js";
import type { TellCall } from "./call.js";
import { Refusal } from "../../../model/refusal.js";
import { openAgent } from "./agents.js";
import type { TellPorts } from "./ports.js";
import { paneCaller } from "./verbs/pane.js";
import { nameAndId } from "../../../model/idNames.js";

/**
 * The same for one Agent, which the act is on: the person may take their time,
 * so whether it is still open is asked again after their answer.
 */
export async function permitOverAgent(
	ports: Pick<TellPorts, "panes" | "workspaces">,
	call: TellCall,
	agent: Agent,
	what: (names: string) => string,
	how: DoneToAgents = "over",
): Promise<void> {
	const open = standing(() => {
		if (openAgent(ports, agent.id) === undefined)
			throw new Refusal(
				`${nameAndId(agent.name, agent.id)} は、確認を待つあいだに閉じられました。何もしていません。`,
			);
	});
	open.after(await permitOver(ports, call, [agent], what, how));
}

/** Go on when `agents` are the caller's or the person lets it; throws on no. */
export async function permitOver(
	ports: Pick<TellPorts, "panes">,
	call: TellCall,
	agents: readonly Agent[],
	/** What is done to them, as the question says it: `names` are 「A」「B」. */
	what: (names: string) => string,
	how: DoneToAgents = "over",
): Promise<void> {
	await ports.panes.permitOverAgents(
		paneCaller(call.caller, {}),
		agents.map((agent) => ({
			workspace: call.workspaceOf(agent),
			agentId: agent.id,
		})),
		what,
		how,
	);
}
