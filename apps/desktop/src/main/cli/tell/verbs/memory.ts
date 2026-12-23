/**
 * `memory`: what the Orchestrator keeps in mind between its turns.
 */

import type { TellPorts, TellAnswer } from "../ports.js";
import type { VerbTable, TellCall } from "../call.js";
import {
	lessonsAsText,
	memoryDigest,
	memoryLines,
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

/** `memory show`: the leader's memory, a numbered line each. */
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
 * `memory edit N` / `memory forget N`: line N of the leader's memory
 * rewritten or gone, through the person's own save
 * (`LeaderMemory.editMemory`). The leader's and the master's
 * alone (their cards' `by`). The answer names the line as it was, so a number read from
 * an older list is seen at once.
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
	const lines = memoryLines(lessonsAsText(lessons));
	const was = lines[command.line - 1];
	if (was === undefined)
		throw new Refusal(
			`リーダーの記憶に ${String(command.line)} 行目はありません (いま ${String(lines.length)} 行)。memory show で番号を確かめてください。`,
		);
	if (command.verb === "memory-edit" && /[\r\n]/u.test(command.text.trim()))
		throw new Refusal(
			"記憶は 1 行 1 件です。--text は 1 行で書いてください (分けるなら別の行を書き直してください)。",
		);
	const now = command.verb === "memory-edit" ? command.text.trim() : undefined;
	const next = lines.flatMap((line, at) =>
		at !== command.line - 1 ? [line] : now === undefined ? [] : [now],
	);
	ports.orchestrator.memory.editMemory(
		next.join("\n"),
		memoryDigest(lessons),
		agentId === undefined ? "the master (CLI)" : `the leader (${agentId})`,
	);
	return {
		message:
			now === undefined
				? `リーダーの記憶の ${String(command.line)} 行目「${was}」を消しました (いま ${String(next.length)} 行)。`
				: `リーダーの記憶の ${String(command.line)} 行目「${was}」を「${now}」に書き直しました。`,
		data: { line: command.line, was, ...(now === undefined ? {} : { now }) },
	};
}
