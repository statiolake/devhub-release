import type { TellPorts, TellAnswer } from "../ports.js";
import type { VerbTable, TellCall } from "../call.js";
import {
	lessonsAsText,
	memoryDigest,
	memoryLines,
	withLine,
} from "../../../../model/leaderMemory.js";
import type { TellCommand } from "../command.js";
import { Refusal } from "../../../../model/refusal.js";

type Ports = Pick<TellPorts, "orchestrator">;

export function memoryVerbs(
	ports: Ports,
): VerbTable<"memory-show" | "memory-edit" | "memory-forget"> {
	return {
		"memory-show": () => memoryShow(ports),
		"memory-edit": (command, call) => memoryChange(ports, call, command),
		"memory-forget": (command, call) => memoryChange(ports, call, command),
	};
}

function memoryShow(ports: Ports): TellAnswer {
	const lines = memoryLines(lessonsAsText(ports.orchestrator.memory.lessons()));
	return {
		message:
			lines.length === 0
				? "リーダーの記憶は空です (0 行)。"
				: [
						`リーダーの記憶 (${String(lines.length)} 行。直すなら memory edit <n> --text "…"、消すなら memory forget <n>):`,
						...lines.map((line, at) => `${String(at + 1)}. ${line}`),
					].join("\n"),
		data: { lines },
	};
}

/**
 * `memory edit N` / `memory forget N`, through the person's own save
 * (`LeaderMemory.editMemory`). The leader's and the master's alone (their
 * cards' `by`).
 */
function memoryChange(
	ports: Ports,
	call: TellCall,
	command: Extract<
		TellCommand,
		{ verb: "memory-edit" } | { verb: "memory-forget" }
	>,
): TellAnswer {
	// No agent: the master's (a refused agent never gets here).
	const agentId = call.caller?.agentId;
	const lessons = ports.orchestrator.memory.lessons();
	const now = command.verb === "memory-edit" ? command.text.trim() : undefined;
	const next = withLine(lessons, command.line, now);
	if (next.kind === "refused") throw new Refusal(next.refusal);
	const { text, was, count } = next.value;
	ports.orchestrator.memory.editMemory(
		text,
		memoryDigest(lessons),
		agentId === undefined ? "the master (CLI)" : `the leader (${agentId})`,
	);
	return {
		message:
			now === undefined
				? `リーダーの記憶の ${String(command.line)} 行目「${was}」を消しました (いま ${String(count)} 行)。`
				: `リーダーの記憶の ${String(command.line)} 行目「${was}」を「${now}」に書き直しました。`,
		data: { line: command.line, was, ...(now === undefined ? {} : { now }) },
	};
}
