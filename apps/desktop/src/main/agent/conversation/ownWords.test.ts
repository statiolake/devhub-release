/**
 * What DevHub says to the Agent by itself (`conversation.ts`, "What DevHub
 * says by itself"): a loop's words, a goal's, the ones that go on after a
 * stop. They go behind the held messages, one in each turn, and only while
 * they are due.
 */

import { recordedLines } from "./recorded.testKit.js";
import { HandClock } from "../../../model/clock.testKit.js";
import { aPendingMessage } from "../../../model/conversation.testKit.js";
import { SLEEP_OFF } from "./sleepPlan.js";
import { conversationWith } from "./ports.testKit.js";
import { readFileSync } from "node:fs";
import { describe, expect, it, onTestFinished } from "vitest";
import { newPendingId, type SentOrigin } from "../../../model/conversation.js";
import { AcpAdapter } from "./acp/adapter.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import type { AgentConversation } from "./conversation.js";
import {
	answeringCli,
	endTurn,
	heldFile,
	settle,
} from "./conversation.testKit.js";
import { FakeHost } from "./fakeHost.testKit.js";
import { SLEEP_MARK } from "./conversationHost.js";
import type { GoalJudge } from "./goalKeeper.js";
import type { ProtocolAdapter } from "./protocolAdapter.js";

const MINUTE = 60_000;
const CAPS = () => ({ maxRuns: 100, maxDays: 7 });

const every = (minutes: number, instruction = "look") =>
	({
		action: "set",
		instruction,
		every: minutes * MINUTE,
		times: undefined,
	}) as const;

async function followed(
	host: FakeHost,
	adapter: ProtocolAdapter,
	clock: HandClock,
	judge?: GoalJudge,
): Promise<AgentConversation> {
	const conversation = conversationWith({
		host,
		adapter,
		clock,
		settings: () => ({ sleep: SLEEP_OFF, loop: CAPS() }),
		held: heldFile(),
		judge,
	});
	onTestFinished(() => conversation.stop());
	conversation.start();
	await settle();
	return conversation;
}

/** A Claude that was said "go" to, answered it, and is idle. */
async function claude() {
	const host = new FakeHost();
	const cli = answeringCli(host);
	const clock = new HandClock(Date.parse("2026-01-05T09:00:00Z"));
	const conversation = await followed(host, new ClaudeAdapter("boot"), clock);
	await conversation.submit("go", []);
	await settle();
	return { host, cli, clock, conversation };
}

/** The user messages written to Claude, with whom they were written for. */
const written = (host: FakeHost) =>
	host.inLog.flatMap(({ line }) => {
		const message = JSON.parse(line) as {
			type: string;
			devhub_origin?: SentOrigin;
			message?: { content: string };
		};
		return message.type === "user"
			? [`${String(message.devhub_origin)}: ${message.message!.content}`]
			: [];
	});
const origins = (host: FakeHost) =>
	written(host).map((each) => each.slice(0, each.indexOf(":")));

const devhubs = (text: string) => ({
	id: newPendingId(),
	text,
	images: [],
	state: { kind: "waiting" as const },
	devhub: { origin: "orchestrator" as const },
});

describe("a loop's words that come due during a turn", () => {
	it("go at its end, behind what the person wrote and what DevHub was given to say", async () => {
		const { host, cli, clock, conversation } = await claude();
		await conversation.loop(every(10), { kind: "person" });
		await settle();
		expect(origins(host)).toEqual(["person", "loop"]);

		cli.hold = true;
		await conversation.submit("long", []);
		await settle();
		clock.advance(10 * MINUTE);
		await conversation.given(devhubs("a report came"));
		await conversation.submit("and this", []);
		await settle();
		expect(origins(host)).toEqual(["person", "loop", "person"]);

		endTurn(host);
		await settle();
		expect(written(host).at(-1)).toBe("person: and this");
		endTurn(host);
		await settle();
		expect(written(host).at(-1)).toBe("orchestrator: a report came");
		endTurn(host);
		await settle();
		expect(origins(host)).toEqual([
			"person",
			"loop",
			"person",
			"person",
			"orchestrator",
			"loop",
		]);
		endTurn(host);
		await settle();
		// Once for all the times it missed.
		expect(origins(host).filter((each) => each === "loop")).toHaveLength(2);
	});

	it("are not said once the loop was ended meanwhile", async () => {
		const { host, cli, clock, conversation } = await claude();
		await conversation.loop(every(10), { kind: "person" });
		await settle();
		cli.hold = true;
		await conversation.submit("long", []);
		await settle();
		clock.advance(10 * MINUTE);
		await conversation.loop({ action: "stop" }, { kind: "person" });
		endTurn(host);
		await settle();
		expect(origins(host)).toEqual(["person", "loop", "person"]);
	});

	it("wait for a message that stands, and go once the person has decided about it", async () => {
		const { host, clock, conversation } = await claude();
		await conversation.loop(every(10), { kind: "person" });
		await settle();
		host.refuseWrite = true;
		await conversation.given(
			aPendingMessage({
				id: newPendingId(),
				text: "lost",
				state: { kind: "waiting" },
			}),
		);
		await settle();
		const [stands] = conversation.reading().transcript.pending;
		expect(stands?.state.kind).toBe("stands");
		clock.advance(10 * MINUTE);
		await settle();
		expect(origins(host)).toEqual(["person", "loop"]);
		await conversation.removePending(stands!.id);
		await settle();
		expect(origins(host)).toEqual(["person", "loop", "loop"]);
	});
});

describe("a loop's words for an Agent asleep", () => {
	async function asleep() {
		const one = await claude();
		await one.conversation.loop(every(10), { kind: "person" });
		await settle();
		await one.host.sleep([SLEEP_MARK]);
		await settle();
		return one;
	}

	it("wake its CLI, and are written once it is up", async () => {
		const { host, clock } = await asleep();
		expect(host.restarts).toHaveLength(0);
		clock.advance(10 * MINUTE);
		await settle();
		expect(host.restarts).toHaveLength(1);
		expect(origins(host)).toEqual(["person", "loop", "loop"]);
	});

	it("leave it asleep when the loop is over", async () => {
		const { host, clock, conversation } = await asleep();
		await conversation.loop({ action: "stop" }, { kind: "person" });
		clock.advance(10 * MINUTE);
		await settle();
		expect(host.restarts).toHaveLength(0);
		expect(origins(host)).toEqual(["person", "loop"]);
	});

	it("say why they were left out when it could not be woken, and come at the next time", async () => {
		const { host, clock, conversation } = await asleep();
		host.refuseRestart = true;
		clock.advance(10 * MINUTE);
		await settle();
		expect(origins(host)).toEqual(["person", "loop"]);
		expect(JSON.stringify(conversation.reading().transcript.loop)).toContain(
			"エージェント",
		);
		clock.advance(10 * MINUTE);
		await settle();
		expect(origins(host)).toEqual(["person", "loop", "loop"]);
	});
});

interface Call {
	readonly id?: number;
	readonly method?: string;
	readonly params?: { readonly prompt?: readonly { readonly text?: string }[] };
}

/** An ACP agent answering as OpenCode did, each prompt's turn ended by the test. */
function acpAgent(host: FakeHost) {
	const captured = recordedLines(
		readFileSync(
			new URL("./opencode/fixtures/turn.capture.ndjson", import.meta.url),
			"utf8",
		),
	);
	const answers = new Map<string, object>();
	for (const { side, line } of captured) {
		const call = JSON.parse(line) as Call;
		if (side !== "sent" || call.method === undefined || call.id === undefined)
			continue;
		const answer = captured.find(
			(each) =>
				each.side === "received" &&
				(JSON.parse(each.line) as Call).id === call.id &&
				(JSON.parse(each.line) as Call).method === undefined,
		);
		if (answer !== undefined)
			answers.set(call.method, JSON.parse(answer.line) as object);
	}
	const prompts: string[] = [];
	let running: number | undefined;
	host.onWrite = (line) => {
		const call = JSON.parse(line) as Call;
		if (call.method === "session/prompt") {
			running = call.id;
			prompts.push(
				(call.params?.prompt ?? []).map((each) => each.text ?? "").join("\n"),
			);
			return;
		}
		const answer = answers.get(call.method ?? "");
		if (call.id !== undefined && answer !== undefined)
			host.print(JSON.stringify({ ...answer, id: call.id }));
	};
	return {
		prompts,
		end: async () => {
			host.print(
				JSON.stringify({
					jsonrpc: "2.0",
					id: running,
					result: { stopReason: "end_turn" },
				}),
			);
			await settle();
		},
	};
}

describe("a loop beside a goal DevHub keeps", () => {
	it("goes at the turn's end while the goal goes on, which is judged by the turn it led to", async () => {
		const host = new FakeHost();
		const agent = acpAgent(host);
		const clock = new HandClock(Date.parse("2026-01-05T09:00:00Z"));
		let asked = 0;
		const conversation = await followed(
			host,
			new AcpAdapter({
				clientVersion: "0.1.0",
				cwd: "/home/user/project",
				resumeSessionId: undefined,
				kind: "acp",
			}),
			clock,
			{
				ready: () => Promise.resolve(),
				ask: () => {
					asked += 1;
					return Promise.resolve("NOT_YET: one is left");
				},
			},
		);
		await conversation.command({
			kind: "goal",
			request: { action: "set", objective: "work", tokenBudget: undefined },
		});
		await settle();
		expect(agent.prompts).toHaveLength(1);
		expect(agent.prompts[0]).toContain("work");

		await conversation.loop(every(10, "look at the build"), { kind: "person" });
		await settle();
		// Due at once, and the goal's turn is running.
		expect(agent.prompts).toHaveLength(1);
		await agent.end();
		expect(agent.prompts).toHaveLength(2);
		expect(agent.prompts[1]).toContain("look at the build");
		expect(asked).toBe(0);

		await agent.end();
		expect(asked).toBe(1);
		expect(agent.prompts).toHaveLength(3);
		expect(agent.prompts[2]).toContain("one is left");
		expect(conversation.reading().transcript.goal?.status).toBe("active");
	});
});
