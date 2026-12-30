/**
 * The グループ tab of each Workspace's page: told its group chat whenever that
 * or the Agents moved, and what the person did on it carried out.
 */

import { onceSoon } from "./onceSoon.js";
import type { WorkspaceId } from "../../model/ids.js";
import { GROUP_CALLS, type GroupAction } from "../../ipc/group.js";
import type { AppModel } from "../../model/appModel.js";
import { goTo } from "../../model/intents.js";
import { holdingGroupPage } from "../pane/groupPages.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import { changed } from "../pageStates.js";
import type { LateServices } from "./lateServices.js";
import type { RegionInstances } from "./regionInstances.js";
import { shellWindow } from "./shellWindow.js";
import type { Operations } from "./operations.js";

export interface GroupChatPagesPorts {
	readonly model: () => AppModel;
	readonly services: Pick<LateServices, "groups">;
	readonly dispatch: Operations["dispatch"];
}

export class GroupChatPages {
	readonly #ports: GroupChatPagesPorts;

	constructor(ports: GroupChatPagesPorts) {
		this.#ports = ports;
	}

	publish(workspaceId: WorkspaceId): void {
		const side = shellWindow().regions.of("pageHost", workspaceId);
		if (side !== undefined) changed(GROUP_CALLS.onGroup, side);
	}

	readonly syncSoon = onceSoon(() => {
		const groups = this.#ports.services.groups;
		groups.observe();
		for (const workspaceId of holdingGroupPage(this.#ports.model()))
			this.publish(workspaceId);
	});

	answer(ipc: PageAnswers, region: RegionInstances["get"]): void {
		answerCalls(
			ipc,
			GROUP_CALLS,
			{
				onGroup: ({ workspaceId }) =>
					this.#ports.services.groups.wire(workspaceId),
				groupAct: ({ workspaceId }, action) => this.#act(workspaceId, action),
			},
			region,
		);
	}

	async #act(workspaceId: WorkspaceId, action: GroupAction): Promise<void> {
		const { groups } = this.#ports.services;
		switch (action.kind) {
			case "send":
				groups.send(workspaceId, action.text);
				return;
			case "join":
				groups.join(workspaceId, action.agentId);
				return;
			case "leave":
				groups.leave(workspaceId, action.agentId);
				return;
			case "rename":
				groups.rename(workspaceId, action.agentId, action.handle);
				return;
			case "skip":
				groups.skip(workspaceId);
				return;
			case "continue":
				groups.continueHeld(workspaceId, action.by);
				return;
			case "stop":
				groups.stopHeld(workspaceId);
				return;
			case "budget":
				groups.setBudget(workspaceId, action.budget);
				return;
			case "read":
				groups.read(workspaceId);
				return;
			case "open-agent":
				await this.#ports.dispatch(
					goTo({ kind: "agent", agentId: action.agentId }),
				);
				return;
		}
	}
}
