/**
 * Agents put together as a group (`grouping.ts`): all or nothing, told with
 * what takes it back, and the words before it are the words of it done.
 */

import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { anAct } from "../questions/questions.testKit.js";
import { describe, expect, it, vi } from "vitest";
import type { AppModel } from "../../model/appModel.js";
import { Refusal } from "../../model/refusal.js";
import type { GroupWire } from "../../ipc/group.js";
import type { BoardNotice } from "../shell/noticeBoard.js";
import { Grouping, type GroupingPorts } from "./grouping.js";
import { fakeOf } from "../../model/fake.testKit.js";

type Member = GroupWire["members"][number];

function world(over: Partial<GroupingPorts> = {}) {
	const noted: BoardNotice[] = [];
	const takeOut = vi.fn(() => true);
	const onceMoved = vi.fn((_run: () => void) => undefined);
	const joinTogether = vi.fn((_w: string, _ids: readonly string[]) => ({
		takeOut,
		onceMoved,
	}));
	const resolve = vi.fn((_key: string) => undefined);
	const putBack = vi.fn(() => Promise.resolve());
	const show = vi.fn((_w: string) => Promise.resolve(putBack));
	const pick = vi.fn((_question: { rows: readonly { word: string }[] }) =>
		Promise.resolve(undefined as string | undefined),
	);
	const roster: { members: Member[]; others: GroupWire["others"][number][] } = {
		members: [],
		others: [
			{ agentId: anAgentId("a"), name: "a" },
			{ agentId: anAgentId("b"), name: "b" },
			{ agentId: anAgentId("t"), name: "t", refusal: "入れません。" },
		],
	};
	const wire = fakeOf<GroupWire>("GroupWire", roster);
	const grouping = new Grouping({
		model: () =>
			fakeOf<AppModel>("AppModel", { workspaceForAgent: () => ({ id: "w" }) }),
		groups: () => ({
			wire: () => wire,
			joinTogether,
		}),
		show,
		questions: fakeOf<GroupingPorts["questions"]>("Questions", {
			act: () => anAct(),
			pick,
		}),
		notices: {
			report: (notice) => {
				noted.push(notice);
				return noted.length;
			},
			resolve,
		},
		...over,
	});
	return {
		grouping,
		roster,
		noted,
		takeOut,
		onceMoved,
		resolve,
		joinTogether,
		putBack,
		show,
		pick,
	};
}

const takenBack = (notice: BoardNotice | undefined) =>
	notice?.actions?.find((one) => one.label === "取り消す")?.run();

describe("two Agents put together", () => {
	it("join, the group is shown, and it is said with what takes it back", async () => {
		const { grouping, noted, joinTogether, show, takeOut, putBack } = world();
		await grouping.group(aWorkspaceId("w"), anAgentId("a"), anAgentId("b"));
		expect(joinTogether).toHaveBeenCalledWith("w", ["b", "a"]);
		expect(show).toHaveBeenCalledWith("w");
		expect(noted[0]).toMatchObject({
			level: "info",
			summary: "b と a をグループにしました。",
		});
		await takenBack(noted[0]);
		expect(takeOut).toHaveBeenCalledOnce();
		expect(putBack).toHaveBeenCalledOnce();
	});

	it("are not taken apart once something was said there: it says how one leaves", async () => {
		const { grouping, noted, takeOut, putBack } = world();
		await grouping.group(aWorkspaceId("w"), anAgentId("a"), anAgentId("b"));
		takeOut.mockReturnValue(false);
		await expect(takenBack(noted[0])).rejects.toThrow(/メンバーの ×/u);
		expect(putBack).not.toHaveBeenCalled();
	});

	it("are offered to be taken back for as long as they can be, the notice standing till then", async () => {
		const { grouping, noted, onceMoved, resolve } = world();
		await grouping.group(aWorkspaceId("w"), anAgentId("a"), anAgentId("b"));
		const key = noted[0]?.key;
		expect(key).toBeDefined();
		expect(resolve).not.toHaveBeenCalled();
		onceMoved.mock.calls[0]?.[0]();
		expect(resolve).toHaveBeenCalledWith(key);
	});

	it("change nothing when one may not join, or the group cannot be shown", async () => {
		const refused = world();
		await expect(
			refused.grouping.group(aWorkspaceId("w"), anAgentId("a"), anAgentId("t")),
		).rejects.toThrow("t: 入れません。");
		expect(refused.joinTogether).not.toHaveBeenCalled();
		const unshown = world({
			show: () => Promise.reject(new Refusal("表示できません。")),
		});
		await expect(
			unshown.grouping.group(aWorkspaceId("w"), anAgentId("a"), anAgentId("b")),
		).rejects.toThrow("表示できません。");
		expect(unshown.takeOut).toHaveBeenCalledOnce();
		expect(unshown.noted).toEqual([]);
	});
});

describe("whom an Agent is put together with, picked", () => {
	it("lists the others of its Workspace, one that may not join with why", async () => {
		const id = "11111111-1111-4111-8111-111111111111";
		const { grouping, roster, pick, joinTogether } = world();
		roster.others.unshift({ agentId: anAgentId(id), name: "writer" });
		pick.mockResolvedValue("b");
		await grouping.choose(anAgentId(id));
		expect(pick.mock.calls[0]?.[0]).toMatchObject({
			question: "writer を誰とグループにしますか？",
			rows: [
				{ word: "a", detail: "グループにする: a と writer" },
				{ word: "b" },
				{ word: "t", unavailable: "t: 入れません。" },
			],
		});
		expect(joinTogether).toHaveBeenCalledWith("w", ["b", id]);
	});
});
