/** A disk that refuses what became of a held message, once its line is written. */

import { hushed } from "../../../model/console.testKit.js";
import { HandClock } from "../../../model/clock.testKit.js";
import { type AgentId, readId } from "../../../model/ids.js";
import { anAgentId } from "../../../model/ids.testKit.js";
import { afterEach, expect, it, vi } from "vitest";
import { pendingId } from "../../../model/conversation.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import {
	answeringCli,
	heldFile,
	openedAgain,
	settle,
} from "./conversation.testKit.js";
import { FakeHost } from "./fakeHost.testKit.js";
import { writesLeft, type HeldKeeping } from "./heldMessages.js";
import { RESAY_MS } from "./heldQueue.js";
import { conversationWith } from "./ports.testKit.js";
import { AgentRecords } from "./agentRecords.js";
import { makeTempDir } from "../../../model/temp.testKit.js";
import { join } from "node:path";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

afterEach(() => {
	vi.restoreAllMocks();
});

const said = (host: FakeHost) =>
	host.inLog.flatMap(({ line }) => {
		const { type, message } = JSON.parse(line) as {
			type: string;
			message?: { content: unknown };
		};
		return type === "user" ? [message!.content] : [];
	});

/** A conversation whose disk refuses once a message is written, until `mended`. */
async function onAFullDisk() {
	hushed("error");
	const file = heldFile();
	const clock = new HandClock(1_800_000_000_000);
	const disk = { full: true };
	const held: HeldKeeping = {
		get kept() {
			return file.kept;
		},
		keep: (records, gone) =>
			disk.full && gone.some((each) => each.written !== undefined)
				? Promise.reject(new Error("the disk is full"))
				: file.keep(records, gone),
	};
	const host = new FakeHost();
	answeringCli(host);
	const conversation = conversationWith({
		host,
		adapter: new ClaudeAdapter("boot-a"),
		held,
		clock,
	});
	conversation.start();
	await settle();
	await conversation.submit("first", []);
	await settle();
	return { host, conversation, file, clock, disk };
}

it("is said and tried again: the conversation goes on, and nothing is written twice", async () => {
	const { host, conversation, file, clock, disk } = await onAFullDisk();
	expect(said(host)).toEqual(["first"]);
	expect(conversation.facts().observation).toMatchObject({
		status: "idle",
		failure: undefined,
	});
	expect(conversation.reading().transcript.pending).toEqual([]);
	expect(vi.mocked(console.error).mock.calls.flat().join(" ")).toContain(
		"the disk is full",
	);
	clock.advance(RESAY_MS);
	await settle();
	expect(file.records).toHaveLength(1);
	disk.full = false;
	clock.advance(RESAY_MS);
	await settle();
	expect(file.records).toEqual([]);
	expect(file.told).toHaveLength(1);
	await conversation.submit("second", []);
	await settle();
	expect(said(host)).toEqual(["first", "second"]);
	await conversation.stop();
});

it("a DevHub opened again before it was kept holds the message, and does not write it by itself", async () => {
	const { host, conversation, file, clock } = await onAFullDisk();
	await conversation.stop();
	clock.advance(RESAY_MS);
	await settle();
	expect(file.records).toMatchObject([
		{ text: "first", state: { kind: "going", writing: true } },
	]);
	const again = await openedAgain(host, heldFile(writesLeft(file.records)));
	expect(said(host)).toEqual(["first"]);
	await again.stop();
});

it("a record that could not be written is not taken for kept: set again, it is written", () => {
	const folder = makeTempDir("records-");
	const path = join(folder, "held.json");
	const kind = {
		key: "held",
		called: "",
		lost: "",
		id: readId<AgentId>,
		written: (id: string) => id,
		decode: (value: unknown) => value,
	};
	const { records } = AgentRecords.load(
		path,
		kind,
		() => new Set([anAgentId("a")]),
	);
	records.set(anAgentId("a"), [pendingId("one")]);
	rmSync(folder, { recursive: true });
	writeFileSync(folder, "no folder any more");
	expect(() => {
		records.set(anAgentId("a"), []);
	}).toThrow();
	expect(records.get(anAgentId("a"))).toEqual(["one"]);
	rmSync(folder);
	mkdirSync(folder);
	records.set(anAgentId("a"), []);
	expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
		held: { a: [] },
	});
});
