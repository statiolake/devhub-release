/**
 * Conversations as earlier DevHubs kept them (`test/fixtures/written`): their
 * own hosts' journals and what they wrote to the CLI, read by today's
 * conversation. Each is shown as the DevHub that wrote it showed it
 * (`….shown.json`): every message, in its order, once, from whom it was.
 */

import { readdirSync, readFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	ImageRef,
	TranscriptEntry,
	Transcript,
} from "../../../model/conversation.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../../model/scratch.testKit.js";
import { LocalRuntime } from "../../runtime/local.js";
import { WRITTEN } from "../../storage/written.testKit.js";
import { AcpAdapter } from "./acp/adapter.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { CodexAdapter } from "./codex/adapter.js";
import { FakeHost } from "./fakeHost.testKit.js";
import { HostLink } from "./hostLink.js";
import { conversationWith } from "./ports.testKit.js";

const cwd = "/home/user/project";
const ADAPTERS = {
	claude: () => new ClaudeAdapter("boot-b"),
	codex: () =>
		new CodexAdapter({
			clientVersion: "0.1.0",
			cwd,
			resumeThreadId: undefined,
			developerInstructions: () => undefined,
		}),
	opencode: () =>
		new AcpAdapter({
			clientVersion: "0.1.0",
			cwd,
			resumeSessionId: undefined,
			kind: "opencode",
		}),
	acp: () =>
		new AcpAdapter({
			clientVersion: "0.1.0",
			cwd,
			resumeSessionId: undefined,
			kind: "acp",
		}),
};

const KEPT = readdirSync(WRITTEN, { recursive: true, encoding: "utf8" })
	.flatMap(
		(file) => /^(.*\/conversation-.*)\.shown\.json$/u.exec(file)?.[1] ?? [],
	)
	.sort();

/** What today's DevHub shows otherwise than the one that wrote it, and why. */
const OTHERWISE: Readonly<
	Record<string, readonly (readonly [was: string, is: string])[]>
> = {
	// A command the CLI asks about is asked about as a command, whichever CLI's.
	"conversation-claude-resumed": [
		['"requests":["tool"]', '"requests":["command"]'],
	],
	// OpenCode hands a session back with no word of who wrote a message: a
	// session's past is the person's unless it says otherwise.
	"conversation-opencode-resumed": [
		["other: Left behind", "person: Left behind"],
	],
	// Work beside a turn ends as a call does, in the same words; work that was
	// stopped did not fail.
	"conversation-claude-tasks": [
		["Explore completed", "Explore succeeded"],
		["general-purpose completed", "general-purpose succeeded"],
		[
			"background failed It was stopped",
			"background interrupted It was stopped",
		],
	],
	// And a picture written into its own address is read out of it.
	"conversation-codex-tasks": [
		["explorer completed", "explorer succeeded"],
		["/root/reader completed", "/root/reader succeeded"],
		["Explorer failed", "Explorer interrupted"],
		["image/png url 118", "image/png data 96"],
	],
	// OpenCode's again; and a message's pictures are its own there too.
	"conversation-opencode-tasks": [
		["other: Seen before", "person: Seen before [image image/png data 96]"],
		["other: Said before", "person: Said before"],
	],
};

/** `kept` as today's DevHub is to show it. */
function toShow(kept: string, text: string): unknown {
	let show = JSON.stringify(JSON.parse(text));
	for (const [was, is] of OTHERWISE[kept.split("/").at(-1) ?? ""] ?? []) {
		expect(show).toContain(was);
		show = show.replaceAll(was, is);
	}
	return JSON.parse(show);
}

const made: string[] = [];
afterEach(() => {
	for (const directory of made.splice(0)) removeScratchDir(directory);
});

const pictureShown = ({ label, mediaType, source }: ImageRef) =>
	` [${label} ${mediaType} ${source.kind} ${String((source.kind === "data" ? source.base64 : source.kind === "url" ? source.url : source.path).length)}]`;

/** One under another's call is set in. */
const entryShown = (entry: TranscriptEntry) =>
	`${"parent" in entry && entry.parent !== null ? "  " : ""}${wordsShown(entry)}`;

function wordsShown(entry: TranscriptEntry): string {
	switch (entry.kind) {
		case "user":
			return `${entry.origin}: ${entry.text}${entry.images.map(pictureShown).join("")}`;
		case "assistant":
			return `agent: ${entry.blocks.map((block) => (block.kind === "text" ? block.markdown : block.kind === "thinking" ? block.text : block.kind)).join("|")}`;
		case "tool": {
			const { spawns, background, output = [] } = entry;
			return [
				`tool: ${entry.tool} ${entry.status}`,
				spawns && ` > ${spawns.label} ${spawns.state}`,
				background &&
					` > background ${background.state} ${String(background.summary)}`,
				...output.map((part) =>
					part.kind === "image" ? pictureShown(part.image) : "",
				),
			].join("");
		}
		case "notice":
			return `notice: ${entry.text}`;
		case "turn-end":
			return `turn: ${entry.outcome}`;
		default:
			return entry.kind;
	}
}

/** What the person is shown of it, as the `.shown.json` beside a journal says it. */
function shown({
	entries,
	requests,
	asides,
	goal,
	loop,
	backgroundTasks,
}: Transcript): unknown {
	return {
		entries: entries.map(entryShown),
		requests: requests.map(({ subject }) => subject.kind),
		asides: asides.map(({ by, question, outcome }) => [
			by ?? "person",
			question,
			outcome?.kind,
			outcome?.kind === "failed" ? outcome.reason : outcome?.answer,
		]),
		...(goal === undefined ? {} : { goal: [goal.objective, goal.status] }),
		...(loop === undefined
			? {}
			: { loop: [loop.instruction, loop.runs, loop.ended] }),
		...(backgroundTasks.length === 0
			? {}
			: {
					background: backgroundTasks.map(({ kind, title, stoppable }) => [
						kind,
						title,
						stoppable === true,
					]),
				}),
	};
}

describe("a conversation an earlier DevHub kept", () => {
	it.each(KEPT)("%s is shown whole, as it was", async (kept) => {
		const file = (what: string) => join(WRITTEN, `${kept}.${what}`);
		const directory = makeScratchDir("written-conversation");
		made.push(directory);
		copyFileSync(file("in.txt"), join(directory, "in.log"));
		const host = new FakeHost();
		host.inLog.push(
			...(await new HostLink(new LocalRuntime(), directory).sentLog()),
		);
		const journal = readFileSync(file("out.ndjson"), "utf8");
		for (const line of journal.slice(0, -1).split("\n")) host.print(line);
		expect(host.bytes.toString("utf8")).toBe(journal);

		const agent = /conversation-([a-z]+)/u.exec(kept)?.[1];
		const conversation = conversationWith({
			host,
			adapter: ADAPTERS[agent as keyof typeof ADAPTERS](),
		});
		conversation.start();
		await vi.waitFor(() => {
			expect(conversation.reading().transcript.restoring).toBe(false);
		});
		const { transcript } = conversation.reading();
		await conversation.stop();
		expect(shown(transcript)).toEqual(
			toShow(kept, readFileSync(file("shown.json"), "utf8")),
		);
	});
});
