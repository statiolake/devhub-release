/**
 * Words written at the very moment the Agent starts a turn by itself, by each
 * vendor's adapter, whichever side comes first: neither lost, nor doubled,
 * nor taken for what the Agent's own turn was about. A turn's end says which
 * messages it answers (`TurnEndEntry.answers`), and while any waits the Agent
 * is not free: the goal's check, the leader's credit and "waiting" are read
 * off that.
 *
 * Nothing in the held queue closes this moment: it writes to an Agent that
 * is free as far as DevHub has read, and the CLI may have begun meanwhile.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Transcript, TurnEndEntry } from "../../../model/conversation.js";
import { assistantLine, echo, init, result } from "./claude/adapter.testKit.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { MAIN, ready } from "./codex/adapter.testKit.js";
import { AcpAdapter } from "./acp/adapter.js";

const WORDS = "the words";

/** One conversation of a vendor's, idle, and what its CLI does. */
interface Race {
	readonly transcript: () => Transcript;
	/** DevHub writes the words. */
	readonly write: () => void;
	readonly ownTurnBegins: () => void;
	readonly ownTurnEnds: () => void;
	/** The CLI comes to the words, in a turn of theirs, and ends it. */
	readonly takesWords: () => void;
	readonly wordsTurnEnds: () => void;
}

function claude(): Race {
	const adapter = new ClaudeAdapter("boot");
	adapter.received(init());
	let uuid = "";
	return {
		transcript: () => adapter.transcript,
		write: () => {
			for (const line of adapter.encode({
				kind: "send",
				text: WORDS,
				images: [],
				origin: "orchestrator",
			})) {
				uuid = (JSON.parse(line) as { uuid: string }).uuid;
				adapter.sent(line);
			}
		},
		ownTurnBegins: () => {
			adapter.received(
				assistantLine("own", [{ type: "text", text: "The build ended." }]),
			);
		},
		ownTurnEnds: () => {
			adapter.received(result({ result: "The build ended." }));
		},
		takesWords: () => {
			adapter.received(echo(WORDS, uuid));
			adapter.received(
				assistantLine("reply", [{ type: "text", text: "Yes." }]),
			);
		},
		wordsTurnEnds: () => {
			adapter.received(result({ result: "Yes." }));
		},
	};
}

const codexTurn = (id: string, status: string) => ({
	id,
	items: [],
	itemsView: "notLoaded",
	status,
	error: null,
	startedAt: null,
	completedAt: null,
	durationMs: null,
});

function codex(): Race {
	const harness = ready();
	let call: { id: number; params: { clientUserMessageId: string } };
	const turn = (method: string, id: string, status: string) =>
		harness.receive({
			method,
			params: { threadId: MAIN, turn: codexTurn(id, status) },
		});
	return {
		transcript: () => harness.transcript,
		write: () => {
			harness.command({
				kind: "send",
				text: WORDS,
				images: [],
				origin: "orchestrator",
			});
			call = harness.lastWrite() as typeof call;
		},
		ownTurnBegins: () => {
			turn("turn/started", "own", "inProgress");
		},
		ownTurnEnds: () => {
			turn("turn/completed", "own", "completed");
		},
		takesWords: () => {
			harness.receive({
				id: call.id,
				result: { turn: codexTurn("theirs", "inProgress") },
			});
			turn("turn/started", "theirs", "inProgress");
			harness.receive({
				method: "item/completed",
				params: {
					threadId: MAIN,
					turnId: "theirs",
					completedAtMs: 0,
					item: {
						type: "userMessage",
						id: "item-1",
						clientId: call.params.clientUserMessageId,
						content: [{ type: "text", text: WORDS, text_elements: [] }],
					},
				},
			});
		},
		wordsTurnEnds: () => {
			turn("turn/completed", "theirs", "completed");
		},
	};
}

interface Crossed {
	readonly dir: "in" | "out";
	readonly line: string;
}

/**
 * An ACP agent has no turn but a prompt's: what it says by itself is an
 * update outside any, and its end is the answer to the prompt that began it.
 */
function acp(kind: "acp" | "opencode"): Race {
	const adapter = new AcpAdapter({
		clientVersion: "0.1.0",
		cwd: "/home/user/project",
		resumeSessionId: undefined,
		kind,
	});
	const captured = readFileSync(
		new URL("./opencode/fixtures/turn.capture.ndjson", import.meta.url),
		"utf8",
	)
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as Crossed);
	const prompted = captured.findIndex(
		({ dir, line }) =>
			dir === "in" && line.includes('"method":"session/prompt"'),
	);
	for (const { dir, line } of captured.slice(0, prompted))
		if (dir === "in") adapter.sent(line);
		else adapter.received(line);
	const { sessionId } = (
		JSON.parse(captured[prompted]!.line) as { params: { sessionId: string } }
	).params;
	let prompt = 0;
	const says = (text: string) =>
		adapter.received(
			JSON.stringify({
				jsonrpc: "2.0",
				method: "session/update",
				params: {
					sessionId,
					update: {
						sessionUpdate: "agent_message_chunk",
						content: { type: "text", text },
					},
				},
			}),
		);
	return {
		transcript: () => adapter.transcript,
		write: () => {
			const [line] = adapter.encode({
				kind: "send",
				text: WORDS,
				images: [],
				origin: "orchestrator",
			});
			prompt = (JSON.parse(line!) as { id: number }).id;
			adapter.sent(line!);
		},
		ownTurnBegins: () => {
			says("The build ended.");
		},
		ownTurnEnds: () => {},
		takesWords: () => {
			says("Yes.");
		},
		wordsTurnEnds: () => {
			adapter.received(
				JSON.stringify({
					jsonrpc: "2.0",
					id: prompt,
					result: { stopReason: "end_turn" },
				}),
			);
		},
	};
}

const ends = (transcript: Transcript) =>
	transcript.entries.filter(
		(each): each is TurnEndEntry => each.kind === "turn-end",
	);
const drawn = (transcript: Transcript) => [
	...transcript.sending.map((each) => each.id),
	...transcript.entries.flatMap((each) =>
		each.kind === "user" && each.text === WORDS ? [each.send] : [],
	),
];

/** What is said to the person of something wrong. */
const notices = (transcript: Transcript) =>
	transcript.entries.filter(
		(each) => each.kind === "notice" && each.level !== "info",
	);

for (const [vendor, race, orders] of [
	["Claude", claude, ["the words", "the Agent"]],
	// One it began first takes the words in: below.
	["Codex", codex, ["the words"]],
	["an ACP agent", () => acp("acp"), ["the words", "the Agent"]],
	["OpenCode", () => acp("opencode"), ["the words", "the Agent"]],
] as const)
	describe(`words written as ${vendor} starts a turn by itself`, () => {
		for (const first of orders)
			it(`are answered by their own turn alone, ${first} first`, () => {
				const one = race();
				const { transcript } = one;
				if (first === "the words") {
					one.write();
					one.ownTurnBegins();
				} else {
					one.ownTurnBegins();
					one.write();
				}
				const [send] = drawn(transcript());
				expect(send).toBeDefined();
				one.ownTurnEnds();
				// Its own turn is over, and answered nothing of DevHub's.
				expect(ends(transcript()).flatMap((each) => each.answers)).toEqual([]);
				expect(drawn(transcript())).toEqual([send]);
				expect(transcript().state).toEqual({ phase: "ready", turn: "running" });

				one.takesWords();
				expect(drawn(transcript())).toEqual([send]);
				one.wordsTurnEnds();
				expect(ends(transcript()).at(-1)?.answers).toEqual([send]);
				expect(drawn(transcript())).toEqual([send]);
				expect(transcript().sending).toEqual([]);
				expect(transcript().dropped).toEqual([]);
				expect(transcript().state).toEqual({ phase: "ready", turn: "none" });
				// Nothing is left that would have the person send them again.
				expect(notices(transcript())).toEqual([]);
			});
	});

describe("words Claude takes into a turn it had begun by itself", () => {
	it("are answered by that turn's end, once", () => {
		const one = claude();
		const { transcript } = one;
		one.write();
		const [send] = drawn(transcript());
		one.ownTurnBegins();
		one.takesWords();
		expect(drawn(transcript())).toEqual([send]);
		one.wordsTurnEnds();
		expect(ends(transcript()).map((each) => each.answers)).toEqual([[send]]);
		expect(drawn(transcript())).toEqual([send]);
		expect(transcript().sending).toEqual([]);
		expect(transcript().dropped).toEqual([]);
		expect(notices(transcript())).toEqual([]);
		expect(transcript().state).toEqual({ phase: "ready", turn: "none" });
	});
});

/**
 * Codex's own turn began before app-server read the call, and DevHub's
 * account of it comes after. Measured on app-server 0.156.1, with a turn begun
 * by a call just before: the words join that turn, and the call is answered
 * with its id; or, in a turn that takes none (a compaction, a review), are
 * refused, also before that turn is said to have begun. What becomes of
 * refused words is in `heldQueue.refused.test.ts`.
 */
describe("words written as Codex had begun a turn by itself", () => {
	function written() {
		const harness = ready();
		harness.command({
			kind: "send",
			text: WORDS,
			images: [],
			origin: "orchestrator",
		});
		const { id, params } = harness.lastWrite() as {
			id: number;
			params: { clientUserMessageId: string };
		};
		harness.receive({
			method: "turn/started",
			params: { threadId: MAIN, turn: codexTurn("own", "inProgress") },
		});
		return { harness, id, send: params.clientUserMessageId };
	}

	for (const handedBack of [true, false])
		it(`are answered by that turn, which took them in${handedBack ? "" : ", also when it does not hand them back"}`, () => {
			const { harness, id, send } = written();
			harness.receive({
				id,
				result: { turn: codexTurn("own", "inProgress") },
			});
			if (handedBack)
				harness.receive({
					method: "item/completed",
					params: {
						threadId: MAIN,
						turnId: "own",
						completedAtMs: 0,
						item: {
							type: "userMessage",
							id: "item-1",
							clientId: send,
							content: [{ type: "text", text: WORDS, text_elements: [] }],
						},
					},
				});
			expect(drawn(harness.transcript)).toEqual([send]);
			harness.receive({
				method: "turn/completed",
				params: { threadId: MAIN, turn: codexTurn("own", "completed") },
			});
			expect(ends(harness.transcript).map((each) => each.answers)).toEqual([
				[send],
			]);
			expect(drawn(harness.transcript)).toEqual([send]);
			expect(harness.transcript.sending).toEqual([]);
			expect(harness.transcript.dropped).toEqual([]);
			expect(harness.transcript.state).toEqual({
				phase: "ready",
				turn: "none",
			});
		});

	it("are named as dropped when it takes none, and its end answers nothing", () => {
		const { harness, id, send } = written();
		harness.receive({ id, error: { code: -32603, message: "busy" } });
		expect(harness.transcript.sending).toEqual([]);
		expect(harness.transcript.dropped).toEqual([
			expect.objectContaining({ send, reason: "refused" }),
		]);
		harness.receive({
			method: "turn/completed",
			params: { threadId: MAIN, turn: codexTurn("own", "completed") },
		});
		expect(ends(harness.transcript).map((each) => each.answers)).toEqual([[]]);
	});
});
