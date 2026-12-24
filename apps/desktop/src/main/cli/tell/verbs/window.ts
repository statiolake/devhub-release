/**
 * DevHub's own window, from a command line: its commands, going somewhere in
 * it, and a notification.
 */

import type { Agent } from "../../../../model/agent.js";
import type { TellCall, VerbTable } from "../call.js";
import type { TellAnswer, TellPorts } from "../ports.js";
import { Refusal } from "../../../../model/refusal.js";
import { commandById, RUN_FROM_TELL } from "../../../../model/commands.js";

type Ports = Pick<
	TellPorts,
	| "commands"
	| "runCommand"
	| "focusAgent"
	| "focusWorkspace"
	| "orchestrator"
	| "orchestratorRow"
	| "notify"
>;

export function windowVerbs(
	ports: Ports,
): VerbTable<"command-list" | "run" | "focus" | "notify"> {
	return {
		"command-list": () => listCommands(ports),
		run: (command) => runCommand(ports, command.command),
		focus: (command, call) => focus(ports, call, command.target),
		notify: (command) => {
			ports.notify(command.text);
			return { message: "DevHub に表示しました。", data: { ok: true } };
		},
	};
}

function listCommands(ports: Ports): TellAnswer {
	const commands = ports.commands();
	return {
		message: commands
			.map(
				(command) =>
					`${command.available ? " " : "-"} ${command.id}  ${command.category}: ${command.label}`,
			)
			.join("\n"),
		data: { commands },
	};
}

function runCommand(ports: Ports, id: string): TellAnswer {
	const known = ports.commands().find((command) => command.id === id);
	if (!known)
		throw new Refusal(
			`コマンド ${JSON.stringify(id)} はありません。devhub --tell command list で確かめてください。`,
		);
	const named = `${known.category}: ${known.label}`;
	const from = commandById(id)?.fromTell;
	switch (from?.does) {
		case "runs":
			break;
		case "persons":
			throw new Refusal(
				`${named} は DevHub のシークレットの保存先を変えるもので、マスター本人が DevHub のウインドウで実行します。run からはしません。${from.instead}`,
			);
		case "asks":
			throw new Refusal(
				`${named} は DevHub のウインドウで選択や質問を出すもので、コマンドラインからはしません。${from.instead}`,
			);
		case undefined:
			throw new Refusal(
				`${named} は DevHub のウインドウの表示やキーボードの位置を変えるもので、マスターがほかのことをしている間にコマンドラインからは変えません。移動するコマンドは focus <agent|workspace> だけで、run で使えるのは ${RUN_FROM_TELL.join(", ")} だけです。`,
			);
	}
	const ran = ports.runCommand(id);
	return {
		message: ran
			? `${named} を実行しました。`
			: `${named} はいますることがありません。`,
		data: { command: id, ran },
	};
}

async function focus(
	ports: Ports,
	call: TellCall,
	target: string,
): Promise<TellAnswer> {
	if (target === "orchestrator") {
		await ports.orchestratorRow.focus();
		return {
			message: "Orchestrator の画面を表示しました。",
			data: { orchestrator: true },
		};
	}
	let agent: Agent | undefined;
	try {
		agent = call.agent(target);
	} catch {
		agent = undefined;
	}
	if (agent) {
		await ports.focusAgent(agent.id);
		return {
			message: `${agent.name} を選択しました。`,
			data: { agentId: agent.id },
		};
	}
	const workspace = call.workspace(target);
	await ports.focusWorkspace(workspace.id);
	return {
		message: `${workspace.name} を選択しました。`,
		data: { workspaceId: workspace.id },
	};
}
