/**
 * Where the Workspaces' group chats (`group/groupService.ts`) are put
 * together: kept beside `state.json`, fed the Agents as they stand, their
 * words sent through each Agent's own queue.
 */

import { transcriptOf } from "./agentConversations.js";
import { openWorkspaceIds } from "./openIds.js";
import type { NetworkRead } from "../../model/memberState.js";
import { drawnLine } from "../../model/notice.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import { failureText } from "../../model/failure.js";
import { orchestratorOwns } from "../../model/sidebarOrder.js";
import { GroupService } from "../group/groupService.js";
import { groupsOnDisk } from "../group/groupStore.js";
import type { GroupChatPages } from "./groupChatPages.js";
import { type KeptRecords } from "./keptRecords.js";
import type { LateServices } from "./lateServices.js";
import type { Notices } from "./notices.js";

export interface GroupParts {
	/** Where DevHub's state is: `state.json`'s folder. */
	readonly stateFolder: string;
	readonly config: () => Pick<Config, "agents">;
	readonly model: () => AppModel;
	readonly services: Pick<LateServices, "agents">;
	readonly kept: Pick<KeptRecords, "drafts" | "workspaceIds">;
	readonly pages: Pick<GroupChatPages, "publish">;
	readonly network: NetworkRead;
	readonly notices: Pick<Notices, "report">;
}

export function wireGroups(parts: GroupParts): GroupService {
	const { config, model, services, kept, pages, network, notices } = parts;
	return new GroupService(
		{
			network,
			agents: () => model().agents,
			orchestrators: (agent) =>
				orchestratorOwns(model(), { id: agent.workspaceId }, agent),
			workspaceName: (workspaceId) => {
				const workspace = model().workspace(workspaceId);
				return workspace && model().workspaceLabel(workspace.id);
			},
			transcript: (agentId) =>
				transcriptOf(services.agents.conversations, agentId),
			queue: (agentId, text, delivered) =>
				services.agents.adapter.queueInjection({
					agentId: agentId,
					text,
					origin: "group",
					settled: delivered,
				}),
			withdraw: (agentId, injectionId) => {
				services.agents.adapter
					.cancelInjection(agentId, injectionId)
					.catch((failure: unknown) => {
						notices.report({
							summary:
								"グループの順番を飛ばしましたが、送る予定だったメッセージを取り除けませんでした。会話の送信待ちから取り除いてください。",
							technical: failureText(failure),
						});
					});
			},
			failed: (said) => {
				console.error(
					`[devhub] group chat: ${drawnLine(said)}${said.technical === undefined ? "" : ` (${said.technical})`}`,
				);
				// An event: each failure is its own, and the log keeps it.
				notices.report(said);
			},
			changed: (workspaceId) => {
				pages.publish(workspaceId);
			},
			budget: () => config().agents.group_budget,
			every: (ms, run) => {
				const timer = setInterval(run, ms);
				return () => {
					clearInterval(timer);
				};
			},
		},
		groupsOnDisk(
			parts.stateFolder,
			() => openWorkspaceIds(model()),
			kept.drafts,
			kept.workspaceIds,
		),
	);
}
