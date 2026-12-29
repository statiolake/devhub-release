/** `injections.json` of a DevHub before the one list, taken into it once (`queuedInjections.ts`). */

import { aConfiguredAgentProfile } from "../../model/configTables/agentProfiles.testKit.js";
import { anAgentId, anAgentProfileId } from "../../model/ids.testKit.js";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addRunningAgent } from "../../model/agents.testKit.js";
import {
	INJECTED_ORIGINS,
	heldFailure,
	pendingId,
} from "../../model/conversation.js";
import { agentId, type AgentId } from "../../model/ids.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { AgentRecords } from "../agent/conversation/agentRecords.js";
import {
	HELD_RECORDS,
	MAYBE_SENT,
} from "../agent/conversation/heldMessages.js";
import { toDomainProfile } from "./domainProfile.js";
import type { BoardNotice } from "./noticeBoard.js";
import { noticesInto } from "./notices.testKit.js";
import { takeQueuedInjections } from "./queuedInjections.js";

const written = vi.hoisted(() => vi.fn());
vi.mock("../electron.js", () => ({
	electron: { clipboard: { writeText: written } },
}));

const GUI = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const TERMINAL = agentId("550e8400-e29b-41d4-a716-4466554400a1");
const GONE = "550e8400-e29b-41d4-a716-4466554400a2";
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
	"base64",
);

let scratch: string;
beforeEach(() => {
	scratch = makeScratchDir("queued-injections");
	written.mockClear();
});
afterEach(() => {
	removeScratchDir(scratch);
});

const queued = (id: string, text: string, more: object = {}) => ({
	id,
	text,
	origin: "injection",
	...more,
});

/** DevHub starts on what `file` says; `before` is held already. */
function start(
	file: unknown,
	before: Readonly<
		Record<string, readonly { id: string; text: string }[]>
	> = {},
) {
	const path = join(scratch, "injections.json");
	if (file !== undefined) writeFileSync(path, JSON.stringify(file));
	const model = scratchModel();
	for (const [id, kind] of [
		[GUI, "claude"],
		[TERMINAL, "custom"],
	] as const)
		addRunningAgent(
			model,
			model.scratchWorkspaceId,
			id,
			toDomainProfile(
				aConfiguredAgentProfile({
					id: anAgentProfileId(kind),
					display_name: kind,
					kind,
					command: kind,
				}),
			),
		);
	const accounted = () => new Set<AgentId>([GUI, TERMINAL]);
	const heldPath = join(scratch, "held-messages.json");
	const { records: held } = AgentRecords.load(
		heldPath,
		HELD_RECORDS,
		accounted,
	);
	for (const [agent, all] of Object.entries(before))
		held.set(
			anAgentId(agent),
			all.map((each) => ({
				id: pendingId(each.id),
				text: each.text,
				images: [],
				state: { kind: "waiting" },
			})),
		);
	const said: BoardNotice[] = [];
	takeQueuedInjections({
		path,
		held,
		accounted,
		model: () => model,
		notices: noticesInto(said),
		agentCalled: (agent) => (agent === GUI ? "Reviewer" : "Shell"),
	});
	const onDisk = AgentRecords.load(heldPath, HELD_RECORDS, accounted).records;
	return { said, onDisk, gone: !existsSync(path) };
}

const file = (injections: Record<string, unknown>) => ({
	version: 1,
	injections,
});

/** Written by that DevHub's own queue: a message of each origin, the first handed out to be sent. */
const AS_WRITTEN = String.raw`{"version":1,"injections":{"550e8400-e29b-41d4-a716-4466554400a0":[{"id":"i0","text":"injection の「言葉」\n2 行目","origin":"injection","sending":true},{"id":"i1","text":"command の「言葉」\n2 行目","origin":"command"},{"id":"i2","text":"review の「言葉」\n2 行目","origin":"review"},{"id":"i3","text":"extension の「言葉」\n2 行目","origin":"extension"},{"id":"i4","text":"orchestrator の「言葉」\n2 行目","origin":"orchestrator"},{"id":"i5","text":"event の「言葉」\n2 行目","origin":"event"},{"id":"i6","text":"fork-summary の「言葉」\n2 行目","origin":"fork-summary"},{"id":"i7","text":"browser-comments の「言葉」\n2 行目","origin":"browser-comments"},{"id":"i8","text":"group の「言葉」\n2 行目","origin":"group"},{"id":"i9","text":"person-words の「言葉」\n2 行目","origin":"person-words","pictures":["/gone/answer-1.png"]},{"id":"i10","text":"goal の「言葉」\n2 行目","origin":"goal"},{"id":"i11","text":"loop の「言葉」\n2 行目","origin":"loop"}]}}`;

describe("what a DevHub before had queued", () => {
	it("is read as that DevHub wrote it, whoever's words they are, none left out", () => {
		const { said, onDisk, gone } = start(JSON.parse(AS_WRITTEN));
		const held = onDisk.get(GUI)!;
		expect(
			held.map((each) => [each.id, each.devhub?.origin, each.text]),
		).toEqual(
			INJECTED_ORIGINS.map((origin, n) => [
				`i${String(n)}`,
				origin,
				`${origin} の「言葉」\n2 行目`,
			]),
		);
		expect(
			held.flatMap((each) =>
				heldFailure(each) === undefined ? [] : [each.id],
			),
		).toEqual(["i0", "i9"]);
		expect(heldFailure(held[0]!)).toBe(MAYBE_SENT);
		expect(said).toEqual([]);
		expect(gone).toBe(true);
	});

	it("is held behind the person's messages, in its order, and the file is gone", () => {
		const picture = join(scratch, "answer-a.png");
		writeFileSync(picture, PNG);
		const { said, onDisk, gone } = start(
			file({
				[GUI]: [
					queued("1", "being sent", { sending: true }),
					queued("2", "next", { origin: "extension", pictures: [picture] }),
				],
				[GONE]: [queued("3", "to nobody")],
			}),
			{ [GUI]: [{ id: "held:p", text: "mine" }] },
		);
		expect(
			onDisk
				.get(GUI)!
				.map((each) => [
					each.text,
					each.devhub?.origin,
					heldFailure(each),
					each.images.map((image) => image.label),
				]),
		).toEqual([
			["mine", undefined, undefined, []],
			["being sent", "injection", MAYBE_SENT, []],
			["next", "extension", undefined, ["answer-a.png"]],
		]);
		expect(onDisk.ids()).toEqual([GUI]);
		expect(said).toEqual([]);
		expect(gone).toBe(true);
	});

	it("is taken once, also when DevHub ended in the middle of taking it", () => {
		const { onDisk } = start(
			file({ [GUI]: [queued("1", "first"), queued("2", "second")] }),
			{ [GUI]: [{ id: "1", text: "first" }] },
		);
		expect(onDisk.get(GUI)!.map((each) => each.text)).toEqual([
			"first",
			"second",
		]);
	});

	it("waits for the person where its picture is gone, with the words", () => {
		const { onDisk } = start(
			file({
				[GUI]: [
					queued("1", "see this", { pictures: [join(scratch, "no.png")] }),
				],
			}),
		);
		expect(onDisk.get(GUI)).toEqual([
			expect.objectContaining({
				text: "see this",
				images: [],
				state: {
					kind: "stands",
					failure: expect.stringMatching(
						/画像がありません.*no\.png/u,
					) as string,
				},
			}),
		]);
	});

	it("for an Agent nothing is sent to is given back, to copy", async () => {
		const { said, onDisk } = start(
			file({ [TERMINAL]: [queued("1", "commit"), queued("2", "and push")] }),
		);
		expect(said).toHaveLength(1);
		expect(said[0]).toMatchObject({
			level: "info",
			summary: "「Shell」に送る予定だった内容を取り除きました。",
		});
		await said[0]?.actions?.[0]?.run();
		expect(written).toHaveBeenCalledExactlyOnceWith("commit\n\nand push");
		expect(onDisk.ids()).toEqual([]);
	});

	it("is moved aside, saying so, when it does not read, and is nothing when there is no file", () => {
		expect(start(undefined).said).toEqual([]);
		const { said } = start(file({ [GUI]: [{ id: 1 }] }));
		expect(said).toHaveLength(1);
		expect(existsSync(join(scratch, "injections.json.corrupt"))).toBe(true);
	});
});
