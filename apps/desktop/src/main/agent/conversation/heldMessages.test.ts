/**
 * The held messages' file: read back as written, and refused out loud when
 * it does not read as held messages.
 */

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pendingId } from "../../../model/conversation.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../../model/testScratch.js";
import { AgentRecords } from "./agentRecords.js";
import {
	HELD_RECORDS,
	MAYBE_SENT,
	heldRecords,
	restoredHeld,
} from "./heldMessages.js";

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

describe("the held messages' file", () => {
	let scratch: string;
	beforeEach(() => {
		scratch = makeScratchDir("held");
	});
	afterEach(() => {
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
		const pending = [
			{
				id: pendingId("held:a"),
				text: "first",
				images: [image],
				failure: undefined,
				editing: true,
			},
			{
				id: pendingId("held:b"),
				text: "second",
				images: [],
				failure: "the host has ended",
				editing: false,
			},
		];
		load().records.set(AGENT, heldRecords(pending, pendingId("held:a")));
		const { records, refused } = load();
		expect(refused).toBeUndefined();
		expect(restoredHeld(records.get(AGENT)!)).toEqual([
			{ ...pending[0], failure: MAYBE_SENT, editing: false },
			pending[1],
		]);
	});

	it("is moved aside, saying so, when a message in it is not one", () => {
		const path = join(scratch, "held-messages.json");
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				held: { [AGENT]: [{ id: "held:a", text: "first", images: "no" }] },
			}),
		);
		const { records, refused } = load();
		expect(refused).toMatch(
			/held message 0 of .*: attached images are not a list/u,
		);
		expect(existsSync(`${path}.corrupt`)).toBe(true);
		expect(records.get(AGENT)).toBeUndefined();
	});
});
