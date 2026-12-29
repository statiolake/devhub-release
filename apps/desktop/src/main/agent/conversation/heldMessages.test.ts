/**
 * The held messages' file: read back as written, and refused out loud when
 * it does not read as held messages.
 */

import { anAgentId } from "../../../model/ids.testKit.js";
import { aPendingMessage } from "../../../model/conversation.testKit.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	pendingId,
	type PendingMessage,
	type WaitingState,
} from "../../../model/conversation.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../../model/scratch.testKit.js";
import { AgentRecords } from "./agentRecords.js";
import { HELD_RECORDS, MAYBE_SENT, survives } from "./heldMessages.js";

const AGENT = anAgentId("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1");

describe("the held messages' file", () => {
	let scratch: string;
	beforeEach(() => {
		scratch = makeScratchDir("held");
	});
	afterEach(() => {
		vi.restoreAllMocks();
		removeScratchDir(scratch);
	});
	const load = () =>
		AgentRecords.load(
			join(scratch, "held-messages.json"),
			HELD_RECORDS,
			() => new Set([AGENT]),
		);

	it("reads back what was kept, images and the one being written included", () => {
		const image = {
			mediaType: "image/png",
			source: { kind: "data", base64: "AAAA" },
			label: "shot.png",
		} as const;
		const pending: readonly PendingMessage[] = [
			{
				id: pendingId("held:a"),
				text: "first",
				images: [image],
				state: { kind: "going", writing: true, from: { kind: "waiting" } },
			},
			aPendingMessage({
				id: pendingId("held:b"),
				text: "second",
				state: { kind: "stands", failure: "the host has ended" },
			}),
		];
		load().records.set(AGENT, pending);
		const { records, refused } = load();
		expect(refused).toBeUndefined();
		expect(records.get(AGENT)).toEqual([
			{ ...pending[0], state: { kind: "stands", failure: MAYBE_SENT } },
			pending[1],
		]);
	});

	it("reads what DevHub kept before it held words of its own, as the person's", () => {
		writeFileSync(
			join(scratch, "held-messages.json"),
			`{"version":1,"held":{"${AGENT}":[{"id":"held:a","text":"first","images":[{"mediaType":"image/png","source":{"kind":"data","base64":"AAAA"},"label":"shot.png"}],"writing":true},{"id":"held:b","text":"second","images":[],"failure":"the host has ended"}]}}\n`,
		);
		const { records, refused } = load();
		expect(refused).toBeUndefined();
		expect(
			records
				.get(AGENT)!
				.map(({ id, text, images, state, devhub }) => [
					id,
					text,
					images.length,
					state,
					devhub,
				]),
		).toEqual([
			[
				"held:a",
				"first",
				1,
				{ kind: "stands", failure: MAYBE_SENT },
				undefined,
			],
			[
				"held:b",
				"second",
				0,
				{ kind: "stands", failure: "the host has ended" },
				undefined,
			],
		]);
	});

	it("is written in the form it has had since it held words of DevHub's, and reads it back the same", () => {
		const at = join(scratch, "held-messages.json");
		const file = `{"version":1,"held":{"${AGENT}":[{"id":"held:a","text":"first","images":[],"writing":true},{"id":"held:b","text":"second","images":[],"failure":"the host has ended"},{"id":"held:c","text":"third","images":[]},{"id":"held:d","text":"fourth","images":[],"failure":"the host has ended","writing":true,"devhub":{"origin":"orchestrator"}},{"id":"held:e","text":"fifth","images":[],"devhub":{"origin":"event"}}]}}`;
		writeFileSync(at, file);
		const stands = (failure: string) => ({ kind: "stands", failure });
		const read = load().records.get(AGENT)!;
		expect(read.map((each) => [each.text, each.state, each.devhub])).toEqual([
			["first", stands(MAYBE_SENT), undefined],
			["second", stands("the host has ended"), undefined],
			["third", { kind: "waiting" }, undefined],
			["fourth", stands(MAYBE_SENT), { origin: "orchestrator" }],
			["fifth", { kind: "waiting" }, { origin: "event" }],
		]);
		const going = (from: WaitingState) =>
			({ kind: "going", writing: true, from }) as const;
		load().records.set(
			AGENT,
			read.map((each) => ({
				...each,
				state:
					each.text === "first"
						? going({ kind: "waiting" })
						: each.text === "fourth"
							? going({ kind: "stands", failure: "the host has ended" })
							: each.state,
			})),
		);
		expect(JSON.parse(readFileSync(at, "utf8"))).toEqual(JSON.parse(file));
	});

	it("says whose DevHub's words are, and keeps nothing of a refused write that is tried again", () => {
		const held = {
			id: pendingId("held:d"),
			text: "from DevHub",
			images: [],
			state: { kind: "again", failure: "the host has ended" },
			devhub: { origin: "orchestrator" },
		} as const;
		load().records.set(AGENT, [held]);
		expect(load().records.get(AGENT)).toEqual([
			{ ...held, state: { kind: "waiting" } },
		]);
	});

	it("is not where words their owner says again, or still under review, are kept", () => {
		const record: PendingMessage = aPendingMessage({
			id: pendingId("held:e"),
			text: "words",
			state: { kind: "waiting" },
		});
		const origin = "orchestrator";
		expect(survives(record)).toBe(true);
		expect(survives({ ...record, devhub: { origin } })).toBe(true);
		expect(survives({ ...record, devhub: { origin, owned: true } })).toBe(
			false,
		);
		expect(
			survives({ ...record, state: { kind: "review" }, devhub: { origin } }),
		).toBe(false);
	});

	it("goes on without a message that is not one, saying so, and the log says which", () => {
		const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
		const path = join(scratch, "held-messages.json");
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				held: { [AGENT]: [{ id: "held:a", text: "first", images: "no" }] },
			}),
		);
		const { records, refused } = load();
		expect(refused?.summary).toContain("のうち 1 件を読めませんでした");
		expect(warned).toHaveBeenCalledExactlyOnceWith(
			expect.stringMatching(
				/held message 0 of .*: attached images are not a list/u,
			),
		);
		expect(existsSync(`${path}.corrupt`)).toBe(true);
		expect(records.get(AGENT)).toEqual([]);
	});
});
