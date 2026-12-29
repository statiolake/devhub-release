/**
 * `orchestrator`: its start and stop, its mode, and what it has been told and is
 * doing.
 */

import { turnReadable } from "../../../../model/turns.js";
import { RECHECK_TAKES } from "../../../../model/ruleCards.js";
import { byName } from "../../../../model/nameOrder.js";
import { leaderRunningWords } from "../../../../model/orchestratorLaunch.js";
import { escalationRef } from "../../../../model/raised.js";
import type { Agent } from "../../../../model/agent.js";
import { dateTime, timeOfDay } from "../../../../model/clockTime.js";
import type { TellPorts, TellClock, TellAnswer } from "../ports.js";
import type { VerbTable, TellCall } from "../call.js";
import {
	modeLine,
	githubPollingLine,
	modeJson,
} from "../words/orchestrator.js";
import { forkWaitEnglish } from "../../../../model/forkWait.js";
import { Refusal } from "../../../../model/refusal.js";
import type { TellCommand } from "../command.js";
import { refuseMissing } from "../missing.js";
import { openAgent } from "../agents.js";
import { countsWords } from "../words/plan.js";
import { byState } from "../../../../model/taskState.js";
import { nameAndId } from "../../../../model/idNames.js";

const DROPPED = "を捨てました (マスターが捨てたと記録しました)。";

type Ports = Pick<
	TellPorts,
	"orchestrator" | "orchestratorRow" | "workspaces" | "drawn"
>;

export function orchestratorVerbs(
	ports: Ports,
	clock: TellClock,
	agents: VerbTable<"agent-stop" | "agent-restart">,
): VerbTable<
	| "orchestrator-start"
	| "orchestrator-status"
	| "orchestrator-stop"
	| "orchestrator-restart"
	| "orchestrator-pause"
	| "orchestrator-mode"
	| "orchestrator-mode-show"
	| "orchestrator-resume"
	| "orchestrator-recheck"
	| "orchestrator-events"
	| "orchestrator-forks"
	| "orchestrator-forks-stop"
	| "orchestrator-forks-drop"
	| "orchestrator-emit"
	| "orchestrator-timer-list"
> {
	return {
		"orchestrator-start": (command) => startOrchestrator(ports, command),
		"orchestrator-status": () => orchestratorStatus(ports, clock),
		"orchestrator-stop": (_command, call) =>
			agents["agent-stop"](
				{
					verb: "agent-stop",
					agent: orchestratorAgent(ports, call, "stop").id,
				},
				call,
			),
		"orchestrator-restart": (_command, call) =>
			agents["agent-restart"](
				{
					verb: "agent-restart",
					agent: orchestratorAgent(ports, call, "restart").id,
				},
				call,
			),
		"orchestrator-pause": () => {
			ports.orchestrator.modes.setMode("off");
			return {
				message: `Orchestrator を止めました。${modeLine(ports.orchestrator.modes)}再開は orchestrator resume か orchestrator mode full です。`,
				data: modeJson(ports.orchestrator.modes.mode),
			};
		},
		"orchestrator-mode-show": () => modeAnswer(ports),
		"orchestrator-mode": (command) => {
			ports.orchestrator.modes.setMode(command.mode);
			return modeAnswer(ports);
		},
		"orchestrator-resume": () => {
			ports.orchestrator.modes.setMode("full");
			return {
				message: "リーダーへのイベントをまた配信します。",
				data: modeJson(ports.orchestrator.modes.mode),
			};
		},
		"orchestrator-recheck": () => {
			const { withdrawn, reviewed } = ports.orchestrator.escalations.recheck();
			return {
				message: [
					withdrawn.length === 0
						? `開いているものに${RECHECK_TAKES}はないので、何も取り下げていません。`
						: `取り下げ、上げたエージェントそれぞれに見直すよう伝えました: ${withdrawn.map((id) => escalationRef(id)).join(", ")}。`,
					reviewed
						? "計画の見直しを送りました。"
						: "開いているタスクがないので、計画の見直しは送っていません。",
				].join("\n"),
				data: { withdrawn: [...withdrawn], reviewed },
			};
		},
		"orchestrator-events": (command) => orchestratorEvents(ports, command.last),
		"orchestrator-forks": () => {
			const forks = ports.orchestrator.leaderTurns.forkList();
			// Named wrong turns chosen again and again: a sign the
			// instructions need work (`docs/orchestrator.md`, "Named wrong turns").
			const decoys = ports.orchestrator.decoys.counts;
			const chosen = Object.entries(decoys).sort(
				(a, b) => b[1] - a[1] || byName(a[0], b[0]),
			);
			return {
				message: [
					forks.length === 0
						? "配信中のリーダーはいません (待ち・実行中・最近終わったものなし)。"
						: forks
								.map(
									(one) =>
										`${one.key} ${one.state}${one.person === true ? " (マスターの言葉)" : ""}${one.model === undefined ? "" : ` (model ${one.model})`} ${one.label}${one.state === "queued" ? ` — waiting: ${forkWaitEnglish(one.held)}` : one.state === "failed" ? ` — ${one.failure.message}` : ""}`,
								)
								.join("\n"),
					...(chosen.length === 0
						? []
						: [
								`decoys chosen: ${chosen.map(([key, count]) => `${key} ×${String(count)}`).join(", ")}`,
							]),
				].join("\n"),
				data: {
					forks: forks.map((one) =>
						// Printed of a failed one: a routed one is not listed.
						one.state === "failed" ? { ...one, routed: false } : one,
					),
					decoys,
				},
			};
		},
		"orchestrator-forks-stop": (command) => {
			if (!ports.orchestrator.leaderTurns.stopFork(command.key))
				throw new Refusal(
					`${command.key} は実行中ではありません。実行中のものは orchestrator forks で見てください (待っているものは forks drop で捨てます)。`,
				);
			return {
				message: `${command.key} を止めました。したことはそのまま残ります。直すなら、それを変えるコマンド (task show、task plan) で直してください。`,
				data: { stopped: command.key },
			};
		},
		"orchestrator-forks-drop": (command) => {
			if (command.allWaiting === true) {
				const keys = ports.orchestrator.leaderTurns.dropWaitingForks();
				return {
					message:
						keys.length === 0
							? "捨てる待ちはありません (マスターの言葉はキーを指定したときだけ捨てます)。"
							: `${keys.join(", ")} ${DROPPED}`,
					data: { dropped: keys },
				};
			}
			ports.orchestrator.leaderTurns.dropFork(
				command.key!,
				command.words === true,
			);
			return {
				message: `${command.key!} ${DROPPED}`,
				data: { dropped: [command.key!] },
			};
		},
		"orchestrator-emit": (command) => {
			const emitted = ports.orchestrator.lines.emit(command.type, command.text);
			return {
				message: `${emitted.line}\n-- ${emitted.fate === "delivered" ? "delivered" : `保留 (${emitted.reason ?? "off"}): Orchestrator が${emitted.reason === "no orchestrator" ? "動いていて有効" : "有効"}になったら一度だけ伝えます。同じ種類と文面のものは 1 つにまとめます`}`,
				data: emitted,
			};
		},
		"orchestrator-timer-list": () => timerList(ports),
	};
}

function modeAnswer(ports: Ports): TellAnswer {
	const now = ports.orchestrator.modes;
	return {
		message: modeLine(now),
		data: { mode: now.mode, auto: now.autoSaving ?? null },
	};
}

function orchestratorAgent(ports: Ports, call: TellCall, act: string): Agent {
	const id = ports.orchestrator.orchestratorAgentId;
	if (id === undefined)
		throw new Refusal(
			`${act} する Orchestrator がありません。devhub --tell orchestrator start --root <path> で始めてください。`,
		);
	return call.agent(id);
}

async function startOrchestrator(
	ports: Ports,
	command: Extract<TellCommand, { verb: "orchestrator-start" }>,
): Promise<TellAnswer> {
	const missing: string[] = [];
	if (command.root === undefined) {
		const configured = ports.orchestratorRow.configuredRoot();
		missing.push(
			`--root <path> を付けてください: リーダーが動くフォルダです${configured === undefined ? "" : ` (orchestrator.root は ${configured})`}`,
		);
	}
	const running = ports.orchestrator.orchestratorAgentId;
	if (running !== undefined) missing.push(leaderRunningWords(running));
	refuseMissing(missing);
	const agentId = await ports.orchestratorRow.start({
		root: command.root!,
		prompt: command.prompt,
	});
	return {
		message: `リーダー ${agentId} (Claude Code、GUI) を ${command.root!} で起動しています。準備ができたら ${command.prompt === undefined ? "init イベント" : "--prompt"} を送ります。devhub --tell focus orchestrator で表示できます。`,
		data: { agentId, root: command.root },
	};
}

function orchestratorEvents(ports: Ports, last: number): TellAnswer {
	const entries = ports.orchestrator.lines.eventLog(last);
	return {
		message:
			entries.length === 0
				? "イベントはまだありません。"
				: entries
						.map(
							(entry) =>
								`${String(entry.seq).padStart(4)} ${timeOfDay(entry.at, "seconds")} ${entry.fate.padEnd(9)} ${entry.line}`,
						)
						.join("\n"),
		data: { events: entries },
	};
}

function timerList(ports: Ports): TellAnswer {
	const timers = ports.orchestrator.timers.list();
	const lines =
		timers.length === 0
			? [
					"タイマーはありません。タイマーは設定の [[orchestrator.timers]] で作ります。",
				]
			: timers.map(
					(timer) =>
						`${timer.name}  every ${timer.interval}  (${timer.source})  next ${dateTime(timer.nextAt)}`,
				);
	return {
		message: lines.join("\n"),
		data: { timers },
	};
}

function orchestratorStatus(ports: Ports, clock: TellClock): TellAnswer {
	const board = ports.orchestrator.board.wire();
	const github = ports.orchestratorRow.github();
	const mode = ports.orchestrator.modes;
	const leader = ports.orchestrator.orchestratorAgentId;
	const agent = openAgent(ports, leader);
	const status = agent && ports.drawn(agent).status;
	const counts = Object.fromEntries(
		byState(board.tasks).map(({ state, tasks }) => [state, tasks.length]),
	);
	return {
		message: [
			agent === undefined
				? "リーダーは動いていません。"
				: `orchestrator: ${nameAndId(agent.name, agent.id)}, ${status}${turnReadable(agent) ? "" : ", terminal"}`,
			`tasks: ${countsWords(board)}`,
			modeLine(mode),
			githubPollingLine(github, leader, clock.now()),
		].join("\n"),
		data: {
			agentId: agent?.id ?? null,
			status: status ?? null,
			presentation: agent?.presentation ?? null,
			counts,
			...modeJson(mode.mode),
			autoSaving: mode.autoSaving ?? null,
			github,
			root: ports.orchestratorRow.configuredRoot() ?? null,
		},
	};
}
