/**
 * A message DevHub queued for one Agent that it could not send
 * (`AgentInjection.failed`), as its toast.
 *
 * It stands while it is the last thing the Agent's queue has to say: the next
 * ending (sent, cancelled) or a new message queued retires it. The message
 * itself is among the conversation's waiting ones (`QueuedMessages`), saying
 * the same.
 */

import type { AppModel } from "../../model/appModel.js";
import type { FactNotice } from "./noticeBoard.js";

export function injectionFailures(
	model: Pick<AppModel, "agents" | "agentLabel">,
): FactNotice[] {
	return model.agents.flatMap((agent) => {
		const { failed } = agent.reading.injection;
		return failed === undefined
			? []
			: [
					{
						key: `inject:${agent.id}`,
						kind: "inject",
						summary: `${model.agentLabel(agent.id)} へのメッセージを送信できませんでした。`,
						detail:
							"キューに残っています。エージェントの準備ができたら送信します。",
						technical: failed,
					},
				];
	});
}
