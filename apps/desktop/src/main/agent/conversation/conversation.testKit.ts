import { Place } from "../../../model/place.js";
import { recordedLines } from "./recorded.testKit.js";
import { loopTurn, untilIs } from "../../../model/waiting.testKit.js";
import type { Transcript } from "../../../model/conversation.js";
/**
 * What the tests of a conversation hold it with: the CLIs that answer on a
 * fake host (`fakeHost.testKit.ts`), and a clock.
 */

import { conversationWith } from "./ports.testKit.js";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_ERROR_SUMMARY } from "../../../model/failureCatalogue.js";
import {
	claudeAnswer,
	claudeEcho,
	claudeInit,
	claudeResult,
	claudeSays,
	type WrittenToClaude,
} from "./claudeCli.testKit.js";
import { FakeHost } from "./fakeHost.testKit.js";
import { expect } from "vitest";
import {
	type ConversationEvent,
	requestId,
	type PendingMessage,
} from "../../../model/conversation.js";
import type { AgentConversation } from "./conversation.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { ProtocolMismatch } from "./protocolAdapter.js";
import type { HeldKeeping, LetGoMessage } from "./heldMessages.js";
import { errorWire } from "../../../model/failure.js";

const FIXTURE = recordedLines(
	readFileSync(
		join(
			dirname(fileURLToPath(import.meta.url)),
			"fixtures",
			"claude-permission-turn.ndjson",
		),
		"utf8",
	),
);

/** What a lost link's reading says after its reason, while the round follows it again. */
export const TRIES_AGAIN =
	"DevHub は毎回試し直し、できるようになれば止まったところから続けます。";
/** What the person is told of a read of the host's files that failed. */
export const NOT_READ =
	"エージェントの CLI の記録を読めませんでした。エージェントのマシンにつながるか確かめてください。";
/** A failure DevHub did not expect: its own words to whoever asked, one sentence to the person. */
export const ownFailure = (message: string) => ({
	message,
	shown: APP_ERROR_SUMMARY.unexpected_failure,
});

/** Prints the fixture's CLI lines up to the next line DevHub is to write, and checks that line when it comes. */
export function scriptedCli(host: FakeHost): {
	readonly remaining: () => number;
} {
	let next = 0;
	let uuid: string | undefined;
	const printUntilDevHub = () => {
		while (next < FIXTURE.length && FIXTURE[next]!.side === "received") {
			const line = FIXTURE[next]!.line;
			const message = JSON.parse(line);
			host.print(
				message.isReplay === true ? JSON.stringify({ ...message, uuid }) : line,
			);
			next += 1;
		}
	};
	host.onWrite = (line) => {
		const expected = FIXTURE[next];
		if (expected?.side !== "sent")
			throw new Error(`the CLI did not expect a line, got ${line}`);
		const message = JSON.parse(line);
		const recorded = JSON.parse(expected.line);
		if (message.type === "user") {
			expect(message.uuid).toEqual(expect.any(String));
			uuid = message.uuid;
			recorded.uuid = uuid;
		}
		expect(message).toEqual(recorded);
		next += 1;
		printUntilDevHub();
	};
	return { remaining: () => FIXTURE.length - next };
}

export async function settle(): Promise<void> {
	for (let turn = 0; turn < 100; turn += 1) await loopTurn();
}

export function recording(): {
	readonly events: { revision: number; event: ConversationEvent }[];
	readonly publish: (revision: number, event: ConversationEvent) => void;
} {
	const events: { revision: number; event: ConversationEvent }[] = [];
	return {
		events,
		publish: (revision, event) => events.push({ revision, event }),
	};
}

/** The permission fixture, lived through: greeted, asked, allowed. */
export async function liveTurn(): Promise<{
	host: FakeHost;
	conversation: AgentConversation;
	events: ReturnType<typeof recording>["events"];
}> {
	const host = new FakeHost();
	const cli = scriptedCli(host);
	const { events, publish } = recording();
	const conversation = conversationWith({
		host,
		adapter: new ClaudeAdapter("boot-a"),
		publish,
	});
	conversation.start();
	await settle();
	await conversation.submit("Run pwd with Bash", []);
	await settle();
	expect(
		conversation.reading().transcript.requests.map((each) => each.id),
	).toEqual(["perm-1"]);
	await conversation.command({
		kind: "answer",
		request: requestId("perm-1"),
		answer: { kind: "choice", choiceId: "allow", text: undefined },
	});
	await settle();
	expect(cli.remaining()).toBe(0);
	return { host, conversation, events };
}

/**
 * A Claude new enough to resume at a message, answering each message with
 * one line of its own; `hold` keeps it from ending the turn.
 */
export function answeringCli(
	host: FakeHost,
	version = "2.1.282",
): { hold: boolean; usage?: unknown; replay?: boolean } {
	const cli: { hold: boolean; usage?: unknown; replay?: boolean } = {
		hold: false,
	};
	let said = 0;
	let started = false;
	host.onWrite = (line) => {
		const message = JSON.parse(line) as WrittenToClaude;
		if (message.type === "control_request") {
			host.print(claudeAnswer(message));
			return;
		}
		if (message.type !== "user") return;
		said += 1;
		if (!started || cli.replay) {
			started = true;
			host.print(claudeInit(version));
		}
		const { content } = message.message!;
		host.print(
			cli.replay
				? claudeEcho(content.trim(), message.uuid, true)
				: claudeEcho(content, `u${said}`),
		);
		host.print(
			claudeSays(said, [{ type: "text", text: `answer ${said}` }], cli.usage),
		);
		if (!cli.hold) host.print(claudeResult());
	};
	host.onRestart = () => {
		started = false;
	};
	return cli;
}

/**
 * A Claude adapter that throws, as an adapter that does not step past a line
 * would, for the line `BRITTLE_LINE`: the conversation's own handling of a
 * throw, which Claude's adapter no longer makes for anything the CLI prints.
 */
export class BrittleAdapter extends ClaudeAdapter {
	override received(line: string) {
		if (line === BRITTLE_LINE)
			throw new ProtocolMismatch(
				Place.of("assistant.message.content"),
				"an array",
				undefined,
			);
		return super.received(line);
	}
}

export const BRITTLE_LINE =
	'{"type":"assistant","message":{"id":"m","content":"not an array"}}';

export async function turns(
	texts: readonly string[],
	version?: string,
	adapter: ClaudeAdapter = new ClaudeAdapter("boot-a"),
	held?: HeldKeeping,
): Promise<{
	host: FakeHost;
	conversation: AgentConversation;
	cli: ReturnType<typeof answeringCli>;
}> {
	const host = new FakeHost();
	const cli = answeringCli(host, version);
	const conversation = conversationWith({ host, adapter, held });
	conversation.start();
	await settle();
	for (const text of texts) {
		await conversation.submit(text, []);
		await settle();
	}
	return { host, conversation, cli };
}

export const ids = (conversation: AgentConversation) =>
	conversation.reading().transcript.entries.map((each) => each.id);

export const endTurn = (host: FakeHost) => host.print(claudeResult());

/**
 * Where a test keeps held messages: as main's file would, with each keep
 * seen beside how many lines the host had been written by then.
 */
export function heldFile(kept: readonly PendingMessage[] = []): HeldKeeping & {
	records: readonly PendingMessage[];
	readonly keeps: { records: readonly PendingMessage[]; written: number }[];
	host?: FakeHost;
	refuse?: boolean;
	/** The messages the conversation said it wrote, in order. */
	readonly told: string[];
} {
	const file = {
		told: [] as string[],
		records: kept,
		keeps: [] as { records: readonly PendingMessage[]; written: number }[],
		host: undefined as FakeHost | undefined,
		refuse: false,
		get kept() {
			return file.records;
		},
		keep: async (
			records: readonly PendingMessage[],
			gone: readonly LetGoMessage[],
		) => {
			await Promise.resolve();
			if (file.refuse) throw new Error("the disk is full");
			file.records = records;
			for (const { id, written } of gone)
				if (written !== undefined) file.told.push(id);
			file.keeps.push({ records, written: file.host?.inLog.length ?? 0 });
		},
	};
	return file;
}

/** A DevHub opened again on `host`, holding what `held` kept. */
export async function openedAgain(
	host: FakeHost,
	held: HeldKeeping,
): Promise<AgentConversation> {
	const again = conversationWith({
		host,
		adapter: new ClaudeAdapter("boot-b"),
		held,
	});
	again.start();
	await settle();
	return again;
}

/**
 * What a refusal is drawn as: its own code and the sentence it was written
 * in, never the app shell's catch-all, which is for what DevHub did not
 * expect.
 */
export async function drawnAs(settled: Promise<unknown>) {
	return errorWire(
		await settled.then(
			() => {
				throw new Error("it did not fail");
			},
			(failure: unknown) => failure,
		),
	);
}

/** The transcript, once it is as asked. */
export const until = (
	conversation: AgentConversation,
	done: (transcript: Transcript) => boolean,
): Promise<Transcript> =>
	untilIs(
		"the conversation gets there",
		() => conversation.reading().transcript,
		done,
	);

export const idle = (transcript: Transcript) =>
	transcript.state.phase === "ready" && transcript.state.turn === "none";

export const turnsEnded = (count: number) => (transcript: Transcript) =>
	idle(transcript) &&
	transcript.entries.filter((entry) => entry.kind === "turn-end").length ===
		count;

/** The words of every message the person's side has said, in order. */
export const wordsSaid = (transcript: Transcript): readonly string[] =>
	transcript.entries.flatMap((each) =>
		each.kind === "user" ? [each.text] : [],
	);

/** The words of the messages that wait to be written, in order. */
export const wordsWaiting = (transcript: Transcript): readonly string[] =>
	transcript.pending.map((each) => each.text);
