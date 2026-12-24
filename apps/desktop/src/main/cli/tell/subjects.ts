/** What a command is about: the tasks, escalations and gates it names. */

import { parseMarkedTaskId } from "../../../model/orchestrationIds.js";
import type {
	TaskId,
	EscalationId,
	GateId,
} from "../../../model/orchestrationIds.js";
import {
	typedEscalationId,
	gateId,
	typedTaskId,
	type TellSignature,
} from "../../../model/tellArguments.js";
import { cardOf } from "../../../model/verbCards.js";
import type { TellCommand } from "./command.js";
import { argumentField } from "./line.js";

export interface Subjects {
	readonly tasks: readonly TaskId[];
	readonly escalations: readonly EscalationId[];
	readonly gates: readonly GateId[];
}

/**
 * What `command` names: each argument its card reads as a task, an
 * escalation or a gate. Two name a task in a word of their own form: the
 * dependencies `task deps set` lists, and `agent resume %T`.
 */
export function commandSubjects(command: TellCommand): Subjects {
	const named = <T extends number>(reads: (text: string) => T): T[] => {
		const card = cardOf(command.verb);
		const takes: TellSignature =
			card !== undefined && "takes" in card ? card.takes : {};
		const fields = command as unknown as Readonly<Record<string, unknown>>;
		return [...(takes.positionals ?? []), ...(takes.flags ?? [])]
			.filter((one) => one.reads === reads)
			.flatMap((one) => fields[argumentField(one)] ?? [])
			.filter((id): id is T => typeof id === "number");
	};
	const tasks =
		command.verb === "task-deps-set"
			? [...new Set(command.sets.flatMap((one) => [one.id, ...one.after]))]
			: command.verb === "agent-resume"
				? [parseMarkedTaskId(command.session) ?? []].flat()
				: named(typedTaskId);
	return { tasks, escalations: named(typedEscalationId), gates: named(gateId) };
}
