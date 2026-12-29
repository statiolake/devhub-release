/**
 * Agents put together as a group (`docs/group-chat.md`, "Making a group of
 * Agents"): one dragged onto another, or onto the group's page, or picked
 * for one from its menu or the command line. All of them come to `group`.
 *
 * What it does is `groupingOf`'s to say (`model/grouping.ts`): the words a
 * drag or a row says are the ones this carries out. It is all or nothing:
 * everyone joins and the group's page is shown, or nothing is changed and
 * why is said. The notice that says it is done takes it back with 「取り消す」
 * as if it had never been: the group and its log, and what was on screen
 * with the keyboard where it was. No Agent is told anything of either: one
 * hears of its group with its first turn there. It stands, on screen and
 * then in the notification history, for as long as it can be taken back:
 * once anything else happens in the group its button is gone from both.
 */

import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { GROUPING_CALLS } from "../../ipc/group.js";
import type { AppModel } from "../../model/appModel.js";
import { groupingOf, type GroupRoster } from "../../model/grouping.js";
import { UNDO_LABEL } from "../../model/noticeWords.js";
import { Refusal } from "../../model/refusal.js";
import type { FamilyAnswers } from "../pageIpc.js";
import type { Questions } from "../questions/questions.js";
import type { Notices } from "../shell/notices.js";
import type { GroupService } from "./groupService.js";

const LEAVES_THE_GROUP =
	"外すには、グループのページでメンバーの × を押してください。";

export interface GroupingPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly groups: () => Pick<GroupService, "wire" | "joinTogether">;
	/** Show the Workspace's group with the keys: what puts back what was on screen. */
	readonly show: (workspaceId: WorkspaceId) => Promise<() => Promise<void>>;
	readonly questions: Pick<Questions, "act" | "pick">;
	readonly notices: Pick<Notices, "report" | "resolve">;
}

export class Grouping {
	readonly #ports: GroupingPorts;

	constructor(ports: GroupingPorts) {
		this.#ports = ports;
	}

	/** What the window asks of it. */
	readonly calls: FamilyAnswers<typeof GROUPING_CALLS> = {
		groupRoster: (workspaceId) => this.#roster(workspaceId),
		groupAgents: (workspaceId, agentId, onto) =>
			this.group(workspaceId, agentId, onto),
		chooseGrouping: (agentId) => this.choose(agentId),
	};

	#roster(workspaceId: WorkspaceId): GroupRoster {
		const { members, others } = this.#ports.groups().wire(workspaceId);
		return { members, others };
	}

	/** Put `agentId` together with `onto`: another Agent, or (undefined) the group of `workspaceId` itself. */
	async group(
		workspaceId: WorkspaceId,
		agentId: AgentId,
		onto: AgentId | undefined,
	): Promise<void> {
		const grouping = groupingOf(this.#roster(workspaceId), agentId, onto);
		if (grouping.kind === "refused") throw new Refusal(grouping.reason);
		const { takeOut, onceMoved } = this.#ports.groups().joinTogether(
			workspaceId,
			grouping.joining.map((one) => one.agentId),
		);
		let putBack: () => Promise<void>;
		try {
			putBack = await this.#ports.show(workspaceId);
		} catch (error: unknown) {
			takeOut();
			throw error;
		}
		const key = `grouping:${workspaceId}`;
		this.#ports.notices.report({
			key,
			kind: "grouping",
			level: "info",
			summary: grouping.done,
			detail: `入ったエージェントには、グループでの最初の番まで何も伝わりません。番は、グループにメッセージを送ると回ります。${LEAVES_THE_GROUP}`,
			actions: [
				{
					label: UNDO_LABEL,
					run: async () => {
						if (!takeOut())
							throw new Refusal(
								`取り消せませんでした: グループには、そのあと別の変化がありました。${LEAVES_THE_GROUP}`,
							);
						await putBack();
					},
				},
			],
		});
		onceMoved(() => {
			this.#ports.notices.resolve(key);
		});
	}

	/** The person picks which Agent of its Workspace `agentId` is put together with. */
	async choose(agentId: AgentId): Promise<void> {
		const act = this.#ports.questions.act();
		const workspace = this.#ports.model().workspaceForAgent(agentId);
		if (workspace === undefined)
			throw new Refusal(
				`the agent ${agentId} is no longer there`,
				"そのエージェントはもう閉じられています。",
			);
		const roster = this.#roster(workspace.id);
		const own = groupingOf(roster, agentId, undefined);
		const isMember = roster.members.some((one) => one.agentId === agentId);
		if (own.kind === "refused" && !isMember) throw new Refusal(own.reason);
		const everyone = [...roster.members, ...roster.others];
		const name = everyone.find((one) => one.agentId === agentId)?.name ?? "";
		const rows = everyone
			.filter((one) => one.agentId !== agentId)
			.map((one) => {
				const grouping = groupingOf(roster, agentId, one.agentId);
				return {
					word: one.agentId,
					label: one.name,
					...(grouping.kind === "refused"
						? { unavailable: grouping.reason }
						: {
								detail:
									grouping.more === undefined
										? grouping.says
										: `${grouping.says}（${grouping.more}）`,
							}),
				};
			});
		if (rows.length === 0)
			throw new Refusal(
				"グループにする相手がいません: このワークスペースのエージェントは 1 つだけです。もう 1 つ始めてから、もう一度選んでください。",
			);
		const onto = await this.#ports.questions.pick({
			act,
			title: "エージェントをグループにする",
			question: `${name} を誰とグループにしますか？`,
			rows,
		});
		if (onto !== undefined) await this.group(workspace.id, agentId, onto);
	}
}
