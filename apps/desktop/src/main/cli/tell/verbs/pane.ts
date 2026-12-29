/**
 * `pane …` and `term …`: the panes of DevHub's window and their terminals.
 */

import type { TellCommand, PaneVerb } from "../command.js";
import type { PaneCommandName } from "../../../../model/paneCommands.js";
import type { PaneActor, PaneCaller } from "../../../pane/paneCall.js";
import type { TellCall, VerbTable } from "../call.js";
import { OUTSIDE_LABEL, type TellCaller } from "../caller.js";
import type { TellAnswer, TellPorts } from "../ports.js";
import { paneStartRecord } from "../starts.js";
import { Refusal } from "../../../../model/refusal.js";

type Ports = Pick<TellPorts, "panes" | "orchestrator">;

export function paneVerbs(ports: Ports): VerbTable<PaneVerb> {
	return {
		pane: (command, call) => pane(ports, call, command),
		"pane-read": (command, call) => pane(ports, call, command),
		term: (command, call) => pane(ports, call, command),
		"term-read": (command, call) => pane(ports, call, command),
	};
}

type PaneLineCommand = Extract<TellCommand, { verb: PaneVerb }>;

/**
 * Who asks a `pane` / `term` line, as the pane service tells callers apart:
 * an Agent, a program DevHub did not start (by its `--as` label), or else
 * the person — their own terminal in DevHub. No caller at all is DevHub's
 * own window acting for the person.
 */
export function paneCaller(
	caller: TellCaller | undefined,
	command: Pick<PaneLineCommand, "tty" | "stdin" | "cwd">,
): PaneCaller {
	const actor: PaneActor =
		caller?.agentId !== undefined
			? { kind: "agent", agentId: caller.agentId }
			: caller?.paneless === true
				? { kind: "external", label: caller.label ?? OUTSIDE_LABEL }
				: { kind: "person" };
	return {
		actor,
		...(caller?.machine === undefined ? {} : { machine: caller.machine }),
		...(caller?.workspaceId === undefined
			? {}
			: { workspaceId: caller.workspaceId }),
		// A pane DevHub did not start is not one of its terminal's panes.
		...(command.tty === undefined || caller?.paneless === true
			? {}
			: { selfTty: command.tty }),
		...(command.stdin === undefined ? {} : { stdin: command.stdin }),
		...(command.cwd === undefined ? {} : { cwd: command.cwd }),
		...(caller?.asker === undefined ? {} : { asker: caller.asker }),
		...(caller?.proof === undefined ? {} : { proof: caller.proof }),
	};
}

/** Which command a line of `pane …` / `term …` is. */
const PANE_WORDS: Readonly<Record<PaneLineCommand["verb"], PaneCommandName>> = {
	pane: "pane",
	"pane-read": "pane",
	term: "term",
	"term-read": "term",
};

/** `pane …` / `term …`, for whoever asks: guarded for any caller but the person. */
async function pane(
	ports: Ports,
	call: TellCall,
	command: PaneLineCommand,
): Promise<TellAnswer> {
	const name: PaneCommandName = PANE_WORDS[command.verb];
	const { declined, ...answer } = await ports.panes.runWords(
		name,
		command.words,
		{
			...paneCaller(call.caller, command),
			startRecord: (how) => paneStartRecord(ports, call, how),
		},
	);
	// A caller that cannot see the window: what the person declined is said to
	// it as nothing done, which is how a script knows.
	if (declined === true) throw new Refusal(answer.message);
	return answer;
}
