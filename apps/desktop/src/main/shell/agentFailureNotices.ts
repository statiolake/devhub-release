/**
 * A message DevHub queued for one Agent that it could not send
 * (`AgentInjection.failed`), as the toast that says it: one per Agent while
 * its readings say it (`Notices.standing`).
 *
 * The Agent's own failure is not said here: it is the trouble of that
 * Agent's page, its page notice (`model/agentFailureNotice.ts`,
 * `docs/page-notices.md`).
 *
 * It is said while it is the last thing the Agent's queue has to say: the
 * message stays queued and goes when the Agent is next ready, and the next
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
