/**
 * `browser …`, an Agent's own browser (`docs/browser.md`), and `agent-access`,
 * what an Agent may do in it and outside it.
 */

import type { Agent } from "../../../../model/agent.js";
import { isThisMachine, THIS_MACHINE } from "../../../../model/machineId.js";
import { toBrowser } from "../../../browser/verbs.js";
import { BROWSER_VERB_CARDS } from "../../../../model/browserVerbCards.js";
import {
	browserReach,
	grantsLine,
	grantsOrigin,
	programReach,
} from "../../../../model/grants.js";
import type { BrowserVerb, TellCommand } from "../command.js";
import type { TellCall, VerbTable } from "../call.js";
import type { TellAnswer, TellPorts } from "../ports.js";

type Ports = Pick<TellPorts, "browser">;

export function browserVerbs(
	ports: Ports,
): VerbTable<
	BrowserVerb | "agent-access" | "agent-access-take" | "agent-access-show"
> {
	/**
	 * On the asking Agent's Workspace's browser, always, as the terminal is;
	 * from a host, over the same socket — the files a verb writes and reads
	 * are this machine's, and the answer says when it cannot reach them.
	 */
	const run = (
		command: Extract<TellCommand, { verb: BrowserVerb }>,
		call: TellCall,
	): Promise<TellAnswer> => {
		const agent = call.callerAgent(
			BROWSER_VERB_CARDS[command.verb].spelled.split(" "),
		);
		const gone = call.caller?.gone;
		return ports.browser.run(agent.id, toBrowser(command), {
			local: isThisMachine(call.caller?.machine ?? THIS_MACHINE),
			cwd: command.cwd ?? "/",
			...(gone === undefined ? {} : { gone }),
		});
	};
	return {
		...(Object.fromEntries(
			Object.keys(BROWSER_VERB_CARDS).map((verb) => [verb, run]),
		) as unknown as VerbTable<BrowserVerb>),
		...accessVerbs(ports),
	};
}

/**
 * `agent-access <agent> [--settings] [<grant>=on|off]...`: an Agent's grants, the
 * browser's and the others, said or set — the status bar's popup, from
 * a command line. The person's: an Agent never widens what it may do.
 */
function accessVerbs(
	ports: Ports,
): VerbTable<"agent-access" | "agent-access-take" | "agent-access-show"> {
	const said = (agent: Agent): TellAnswer => {
		const held = ports.browser.held(agent.id);
		const grants = held.on;
		return {
			message: `${agent.name}: 許可は ${grantsLine(grants)} (${grantsOrigin(held)}。ブラウザで届くもの: ${browserReach(grants)}。ブラウザの外: ${programReach(grants)})。`,
			data: { agent: agent.id, grants, setHere: held.here },
		};
	};
	const set = (
		command: Extract<
			TellCommand,
			{ verb: "agent-access" | "agent-access-take" }
		>,
		call: TellCall,
	): TellAnswer => {
		const agent = call.agent(command.agent);
		if (command.verb === "agent-access" && command.settings === true)
			ports.browser.resetGrants(agent.id);
		for (const one of command.set)
			ports.browser.setGrant(agent.id, one.grant, one.on);
		return said(agent);
	};
	return {
		"agent-access-show": (command, call) => said(call.agent(command.agent)),
		"agent-access-take": set,
		"agent-access": set,
	};
}
