/**
 * The グループ tab of each Workspace's page: told its group chat whenever that
 * or the Agents moved, and what the person did on it carried out.
 */

import { GROUP_CALLS, type GroupAction } from "../../ipc/group.js";
import type { RegionKind } from "../../ipc/calls.js";
import type { AppModel } from "../../model/appModel.js";
import type { UserIntent } from "../../model/intents.js";
import { agentId as parseAgentId } from "../../model/ids.js";
import { holdingGroupPage } from "../pane/groupPages.js";
import { answerCalls, type PageIpc } from "../pageIpc.js";
import { changed } from "../pageStates.js";
import type { LateServices } from "./lateServices.js";
import type { RegionInstance } from "./regionInstances.js";
import { shellWindow } from "./shellWindow.js";

export interface GroupChatPagesPorts {
	readonly model: () => AppModel;
	readonly services: Pick<LateServices, "groups">;
	readonly dispatch: (intent: UserIntent) => Promise<unknown>;
}

export class GroupChatPages {
	readonly #ports: GroupChatPagesPorts;
	#syncDue = false;

	constructor(ports: GroupChatPagesPorts) {
		this.#ports = ports;
	}

	/** A Workspace's group chat moved: its page host, if it has one, is told. */
	publish(workspaceId: string): void {
		const side = shellWindow().regions.of("pageHost", workspaceId);
		if (side !== undefined) changed(GROUP_CALLS.onGroup, side);
	}

	/**
	 * The groups read the agents once per turn of the event loop, however
	 * many projections it sent, and every group page follows them.
	 */
	syncSoon(): void {
		if (this.#syncDue) return;
		this.#syncDue = true;
		setImmediate(() => {
			this.#syncDue = false;
			const groups = this.#ports.services.groups;
			groups.observe();
			for (const workspaceId of holdingGroupPage(this.#ports.model()))
				this.publish(workspaceId);
		});
	}

	/** Answers `GROUP_CALLS`, each naming the instance of its page. */
	answer(
		ipc: Pick<PageIpc, "handle" | "on">,
		/** The region's instance a request names; an ended one is refused. */
		region: (id: unknown, kind: RegionKind) => RegionInstance,
	): void {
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

	/** What the person did on a グループ tab. */
	async #act(workspaceId: string, action: GroupAction): Promise<void> {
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
				await this.#ports.dispatch({
					type: "select_context",
					context: { kind: "agent", agentId: parseAgentId(action.agentId) },
					reason: "explicit",
				});
				return;
		}
	}
}
