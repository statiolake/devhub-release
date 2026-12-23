/**
 * Where the Workspaces' group chats (`group/groupService.ts`) are put
 * together: kept beside `state.json`, fed the Agents as they stand, their
 * words sent through each Agent's own queue.
 */

import type { NetworkRead } from "../../model/memberState.js";
import { drawnLine } from "../../model/notice.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import {
	agentId as parseAgentId,
	workspaceId as parseWorkspaceId,
} from "../../model/ids.js";
import { failureText } from "../../model/failure.js";
import { orchestratorOwns } from "../../model/sidebarOrder.js";
import { turnReadable } from "../../model/turns.js";
import { GroupService } from "../group/groupService.js";
import { groupsOnDisk } from "../group/groupStore.js";
import type { GroupChatPages } from "./groupChatPages.js";
import { openWorkspaceIds, type KeptRecords } from "./keptRecords.js";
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
			agents: () =>
				model().agents.map((agent) => ({
					id: agent.id,
					name: agent.name,
					workspaceId: agent.workspaceId,
					status: agent.status,
					presentation: turnReadable(agent) ? "gui" : "tui",
					orchestrators: orchestratorOwns(
						model(),
						{ id: agent.workspaceId },
						agent,
					),
					kind: agent.profile.kind,
					...(agent.reading.injection.written === undefined
						? {}
						: { written: agent.reading.injection.written }),
					...(agent.sending ? { sending: true } : {}),
					...(agent.reading.injection.silentSince === undefined
						? {}
						: { silentSince: agent.reading.injection.silentSince }),
					...(agent.reading.contextKey === undefined
						? {}
						: { contextKey: agent.reading.contextKey }),
				})),
			workspaceName: (workspaceId) => {
				const workspace = model().workspace(parseWorkspaceId(workspaceId));
				return workspace && model().workspaceLabel(workspace.id);
			},
			transcript: async (agentId) => {
				return (
					await (
						await services.agents.conversations.of(parseAgentId(agentId))
					).snapshot()
				).transcript;
			},
			queue: (agentId, text, delivered) =>
				services.agents.adapter.queueInjection({
					agentId: parseAgentId(agentId),
					text,
					origin: "group",
					settled: delivered,
				}),
			withdraw: (agentId, injectionId) => {
				services.agents.adapter
					.cancelInjection(parseAgentId(agentId), injectionId)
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
				return { cancel: () => clearInterval(timer) };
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
