/**
 * What an Agent takes no command for, decided once and before anything is
 * written, by what its adapter says of it in the transcript: which subagents
 * take messages, which tasks can be stopped, what can go to the background,
 * which acts each MCP server has, what its goal can be asked. An adapter is
 * handed only what this lets through (`neverWritten`).
 */

import { goalRefused } from "../../../model/goal.js";
import type { Transcript } from "../../../model/conversation.js";
import type { AskedCommand } from "./protocolAdapter.js";

/** Why this conversation does not take `command` now, and what to do instead; undefined when it does. */
export function refusedCommand(
	transcript: Transcript,
	command: AskedCommand,
): string | undefined {
	switch (command.kind) {
		case "interrupt":
		case "answer":
		case "aside":
			return undefined;
		case "instruct": {
			const call = transcript.entries.find(
				(each) => each.id === command.subagent,
			);
			return call?.kind === "tool" && call.spawns?.takesMessages === true
				? undefined
				: "このサブエージェントは直接のメッセージを受け取れません。メインの会話で伝えてください。";
		}
		case "stop-task": {
			const task = transcript.backgroundTasks.find(
				(each) => each.id === command.task,
			);
			if (task === undefined)
				return "このバックグラウンドの作業はもう動いていないため、停止するものがありません。";
			return task.stoppable === true ? undefined : task.stoppable.reason;
		}
		case "background": {
			const { call } = command;
			const offered = transcript.foregroundTasks;
			return (
				call === undefined
					? offered.length > 0
					: offered.some((task) => task.call === call)
			)
				? undefined
				: "ターンが終わりを待っている処理のうち、いまバックグラウンドに移せるものはありません。";
		}
		case "mcp": {
			const { request } = command;
			if (
				!transcript.session.commands.some((command) => command.route === "mcp")
			)
				return "このエージェントは MCP サーバーの状態を DevHub に伝えません。エージェントの CLI の設定で確かめてください。";
			if (request.action === "refresh") return undefined;
			const server = transcript.mcp.servers?.find(
				(each) => each.name === request.server,
			);
			return server?.actions.includes(request.action) === true
				? undefined
				: `MCP サーバー ${request.server} には、いまその操作ができません。/mcp で今の状態を確かめてください。`;
		}
		case "goal": {
			const { goals } = transcript.session;
			return goals === undefined
				? "このエージェントには目標を決められません。目標の代わりにメッセージで頼んでください。"
				: goalRefused(command.request, goals);
		}
	}
}
