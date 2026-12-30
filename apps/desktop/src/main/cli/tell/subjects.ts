import { tasksOfSets } from "./edges.js";
import {
	type EscalationNumber,
	type GateNumber,
	parseMarkedTaskNumber,
	type TaskNumber,
} from "../../../model/orchestrationNumbers.js";
import type { EscalationId, GateId, TaskId } from "../../../model/ids.js";
import {
	typedEscalation,
	typedGate,
	typedTask,
} from "../../../model/tellArguments.js";
import { ownTakes } from "../../../model/verbCards.js";
import type { TellCommand } from "./command.js";
import type { TellPorts } from "./ports.js";
import { argumentField } from "./line.js";

export interface TypedSubjects {
	readonly tasks: readonly TaskNumber[];
	readonly escalations: readonly EscalationNumber[];
	readonly gates: readonly GateNumber[];
}

/**
 * What `command` names: each argument its card reads as a task, an
 * escalation or a gate. Two name a task in a word of their own form: the
 * dependencies `task deps set` lists, and `agent resume %T`.
 */
export function typedSubjects(command: TellCommand): TypedSubjects {
	const named = <T extends number>(reads: (text: string) => T): T[] => {
		const takes = ownTakes(command.verb);
		const fields = command as unknown as Readonly<Record<string, unknown>>;
		return [...(takes.positionals ?? []), ...(takes.flags ?? [])]
			.filter((one) => one.reads === reads)
			.flatMap((one) => fields[argumentField(one)] ?? [])
			.filter((number): number is T => typeof number === "number");
	};
	const tasks =
		command.verb === "task-deps-set"
			? tasksOfSets(command)
			: command.verb === "agent-resume"
				? [parseMarkedTaskNumber(command.session) ?? []].flat()
				: named(typedTask);
	return {
		tasks,
		escalations: named(typedEscalation),
		gates: named(typedGate),
	};
}

export interface Subjects {
	readonly tasks: readonly TaskId[];
	readonly escalations: readonly EscalationId[];
	readonly gates: readonly GateId[];
}

/** Of what `command` names, what stands now: the rest is the verb's own to refuse. */
export function subjectsOf(
	ports: Pick<TellPorts, "taskStore" | "orchestrator">,
	command: TellCommand,
): Subjects {
	const { tasks, escalations, gates } = typedSubjects(command);
	return {
		tasks: idsOf(ports.taskStore.tasks(), tasks),
		escalations: idsOf(ports.orchestrator.escalations.all(), escalations),
		gates: idsOf(ports.orchestrator.gates.all(), gates),
	};
}

export function idsOf<Id, N extends number>(
	open: readonly { readonly id: Id; readonly number: N }[],
	numbers: readonly N[],
): readonly Id[] {
	return numbers.flatMap(
		(number) => open.find((one) => one.number === number)?.id ?? [],
	);
}
