/**
 * `usage`: the plans' limits, and who used how many tokens.
 */

import { usageJson, usageText } from "../usage.js";
import { tokensJson, tokensText } from "../tokens.js";
import type { TokenQueryWire } from "../../../../ipc/tokenUsage.js";
import type { TellCommand } from "../command.js";
import type { VerbTable } from "../call.js";
import type { TellAnswer, TellClock, TellPorts } from "../ports.js";

type Ports = Pick<TellPorts, "usage" | "tokens">;

export function usageVerbs(
	ports: Ports,
	clock: TellClock,
): VerbTable<"usage" | "usage-tokens"> {
	return {
		usage: () => {
			const now = clock.now();
			const report = ports.usage();
			return {
				message: usageText(report, now),
				data: usageJson(report, now),
			};
		},
		"usage-tokens": (command) => tokens(ports, clock, command),
	};
}

/** `usage --by …`: the token report, as a table or the whole of it. */
async function tokens(
	ports: Ports,
	clock: TellClock,
	command: Extract<TellCommand, { verb: "usage-tokens" }>,
): Promise<TellAnswer> {
	const now = clock.now();
	const { since } = command;
	const query: TokenQueryWire =
		"range" in since
			? { range: since.range, by: command.by }
			: {
					range: "custom",
					by: command.by,
					from: "agoMs" in since ? now - since.agoMs : since.at,
					...(command.until === undefined ? {} : { to: command.until }),
				};
	const report = await ports.tokens(query);
	return {
		message: tokensText(report, command.cache, now),
		data: tokensJson(report, command.cache),
	};
}
