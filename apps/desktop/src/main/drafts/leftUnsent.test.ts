/** What was written to a task that has ended is told to the person, once. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppErrorWire } from "../../ipc/failure.js";
import type { SentImage } from "../../model/conversation.js";
import { escalationId, taskId } from "../../model/orchestrationIds.js";
import { Refusal } from "../../model/refusal.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { Drafts } from "./drafts.js";
import { sayLeftUnsent, type LeftUnsentPorts } from "./leftUnsent.js";

let directory: string;
beforeEach(() => {
	directory = makeScratchDir("left-unsent");
});
afterEach(() => {
	removeScratchDir(directory);
});

const none = { has: () => false };
const image: SentImage = {
	mediaType: "image/png",
	source: { kind: "data", base64: "iVBORw==" },
	label: "image.png",
};

function world() {
	const { drafts } = Drafts.load(directory, {
		agents: () => none,
		workspaces: () => none,
		sessionOf: () => undefined,
		startedOn: () => new Map(),
		holds: () => false,
		places: () => new Map(),
	});
	const said: Pick<AppErrorWire, "summary" | "detail">[] = [];
	const keepPictures = vi.fn<LeftUnsentPorts["keepPictures"]>(() => [
		"/data/devhub/unsent/task-9-1.png",
	]);
	return {
		drafts,
		said,
		keepPictures,
		/** The board is told, with these tasks on it. */
		board: (tasks: readonly number[] | undefined) => {
			sayLeftUnsent({
				drafts,
				tasks: () => tasks?.map((id) => ({ id: taskId(id) })),
				keepPictures,
				say: ({ summary, detail }) => {
					said.push({ summary, detail });
				},
			});
		},
	};
}

describe("what was written to a task", () => {
	it("is told with its words once the task is not on the board, and is no draft from then", () => {
		const { drafts, said, board } = world();
		drafts.set(
			{ kind: "escalation", escalation: escalationId(4), task: taskId(9) },
			"書きかけの答え",
		);
		drafts.set({ kind: "instruction", task: taskId(9) }, "先にこれ");
		drafts.set({ kind: "instruction", task: taskId(3) }, "まだある");
		drafts.set({ kind: "newRequest" }, "新しい依頼");
		board(undefined);
		board([3, 9]);
		expect(said).toEqual([]);
		board([3]);
		board([3]);
		expect(said).toEqual([
			{
				summary: "書きかけの回答は送られていません。",
				detail:
					"%9 が終わったため、!4 には回答できません。\n書いてあった内容: 書きかけの答え",
			},
			{
				summary: "書きかけの指示は送られていません。",
				detail:
					"%9 が終わったため、送る相手がいません。\n書いてあった内容: 先にこれ",
			},
		]);
		expect(drafts.board().map(({ words }) => words)).toEqual([
			"まだある",
			"新しい依頼",
		]);
	});

	it("is told with where its pictures are kept and for how long, or why they are not", () => {
		const { drafts, said, keepPictures, board } = world();
		drafts.addPicture(
			{ kind: "instruction", task: taskId(9) },
			{ id: "p-1", image },
		);
		drafts.addPicture(
			{ kind: "instruction", task: taskId(3) },
			{ id: "p-2", image },
		);
		board([3]);
		expect(keepPictures).toHaveBeenCalledExactlyOnceWith(9, [
			{
				name: "image.png",
				bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
			},
		]);
		expect(said[0]?.detail).toBe(
			"%9 が終わったため、送る相手がいません。\n添付していた画像 1 枚は、次の場所に 30 日間残します: /data/devhub/unsent/task-9-1.png",
		);
		keepPictures.mockImplementation(() => {
			throw new Refusal("画像は 1 枚 10 MB までです。");
		});
		board([]);
		expect(said[1]?.detail).toContain(
			"画像 1 枚は残せませんでした: 画像は 1 枚 10 MB までです。",
		);
	});
});
