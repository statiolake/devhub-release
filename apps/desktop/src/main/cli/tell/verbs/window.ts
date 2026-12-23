/**
 * DevHub's own window, from a command line: its commands, going somewhere in
 * it, and a notification.
 */

import type { Agent } from "../../../../model/agent.js";
import type { TellCall, VerbTable } from "../call.js";
import type { TellAnswer, TellPorts } from "../ports.js";
import { Refusal } from "../../../../model/refusal.js";
import { IMPORT_FROM_BROWSER } from "../../../../model/secretRef.js";
import { SETTINGS_SECTION_NAMES } from "../../../../model/settingsSections.js";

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

/**
 * The commands `run` runs: those that change neither the selection,
 * nor what the window shows, nor the keyboard, nor which window is in front.
 * Every other one moves something the person is using, and only `focus`
 * (or an explicit `--focus`) may do that from a command line.
 */
const FOCUS_FREE_COMMANDS: ReadonlySet<string> = new Set([
	"refresh_repositories",
	"mark_agent_unread",
]);

/**
 * The commands that act on DevHub's secret store: the person's, run from
 * the window. `run` refuses them, saying what to run from a terminal
 * instead (where the store's verbs refuse an Agent, `VerbCard.by`).
 */
const THE_PERSONS_SECRETS: Readonly<Record<string, string>> = {
	register_secret: `ターミナルからなら、値を secrets set <参照> にパイプで渡してください。エージェントは、どの参照に何のキーが要るかをマスターに伝えて、DevHub の設定の「${SETTINGS_SECTION_NAMES.Secrets}」での登録を頼んでください。`,
	migrate_secrets:
		"ターミナルからなら secrets migrate を実行してください。エージェントは、マスターに実行を頼んでください。",
};

/**
 * The commands that put a picker or a question up in the window, and
 * what to run instead. `run` refuses them: a command line never leaves a
 * sheet over the person's window that nobody there asked for.
 */
const ASKS_IN_THE_WINDOW: Readonly<Record<string, string>> = {
	add_workspace: "workspace open <path> を使ってください。",
	add_agent:
		"agent new --workspace <w> --profile <p> --name <n> … を使ってください (プロファイルは profile list)。",
	open_issue_picker:
		"issue assign <url> … を使ってください (アクションは issue actions)。",
	open_tab_picker: "focus <agent|workspace> を使ってください。",
	send_agent_action: "agent send <a> --text <t> を使ってください。",
	rename_selection:
		"エージェントなら agent rename <a> <name>、画面のタブなら pane tab rename <name> を使ってください。",
	close_selection:
		"エージェントなら agent stop <a>、自分のターミナルのペーンなら pane close <pane> を使ってください。",
	close_workspace: "ワークスペースは DevHub で閉じてください。",
	restart_agent: "agent restart <a> を使ってください。",
	open_recently_closed: "最新のものなら run reopen_closed を使ってください。",
	attach_container: "コンテナは DevHub で選んでください。",
	detach_container: "コンテナは DevHub で切り離してください。",
	reopen_in_container: "dev container での開き直しは DevHub でしてください。",
	open_container_terminal: "コンテナのターミナルは DevHub で開いてください。",
	preview_color_theme: "テーマは DevHub で選んでください。",
	show_chord_help: "一覧は command list で見てください。",
	open_command_line: "command list と run <command-id> を使ってください。",
	import_from_browser: `Cookie とパスワードの取り込みは、マスター本人が DevHub でプロファイルとサイトを選び、macOS ではキーチェーンの許可に答えて行うもので、エージェントからはできません。必要なら、マスターに頼んでください (そのまま伝えられる文: 「Chrome / Edge から Cookie とパスワードを DevHub に取り込んでください。DevHub の設定の『${SETTINGS_SECTION_NAMES.Secrets}』か、コマンドラインの『${IMPORT_FROM_BROWSER}』です」)。再試行しても結果は変わりません。`,
};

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
	const secrets = THE_PERSONS_SECRETS[id];
	if (secrets !== undefined)
		throw new Refusal(
			`${known.category}: ${known.label} は DevHub のシークレットの保存先を変えるもので、マスター本人が DevHub のウインドウで実行します。run からはしません。${secrets}`,
		);
	const instead = ASKS_IN_THE_WINDOW[id];
	if (instead !== undefined)
		throw new Refusal(
			`${known.category}: ${known.label} は DevHub のウインドウで選択や質問を出すもので、コマンドラインからはしません。${instead}`,
		);
	if (!FOCUS_FREE_COMMANDS.has(id))
		throw new Refusal(
			`${known.category}: ${known.label} は DevHub のウインドウの表示やキーボードの位置を変えるもので、マスターがほかのことをしている間にコマンドラインからは変えません。移動するコマンドは focus <agent|workspace> だけで、run で使えるのは ${[...FOCUS_FREE_COMMANDS].join(", ")} だけです。`,
		);
	const ran = ports.runCommand(id);
	return {
		message: ran
			? `${known.category}: ${known.label} を実行しました。`
			: `${known.category}: ${known.label} はいますることがありません。`,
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
		message: `${workspace.scratch ? "Scratch" : workspace.name} を選択しました。`,
		data: { workspaceId: workspace.id },
	};
}
