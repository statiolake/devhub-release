/**
 * `help` and `skill`: what `devhub --tell` is, said to whoever asks.
 */

import { tellHelp } from "../command.js";
import type { VerbTable } from "../call.js";
import type { TellPorts } from "../ports.js";

type Ports = Pick<TellPorts, "orchestratorSkill" | "configSkill" | "skill">;

export function helpVerbs(ports: Ports): VerbTable<"help" | "skill"> {
	return {
		help: ({ of }) => {
			const usage = tellHelp(of);
			return { message: usage, data: { usage } };
		},
		skill: (command) => {
			const skill =
				command.orchestrator === true
					? ports.orchestratorSkill()
					: command.config === true
						? ports.configSkill()
						: ports.skill(command.name);
			return { message: skill.text, data: skill };
		},
	};
}
