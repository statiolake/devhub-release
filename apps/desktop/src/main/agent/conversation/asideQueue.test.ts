/** A side question: asked, answered in its two ways, waited for and kept. */

import { HandClock } from "../../../model/clock.testKit.js";
import { ASIDE_TIMEOUT_MS } from "../../../model/aside.js";
import { conversationWith } from "./ports.testKit.js";
import { describe, it, expect } from "vitest";
import { scriptedCli, settle } from "./conversation.testKit.js";
import { FakeHost } from "./fakeHost.testKit.js";
import {
	type AsideFork,
	ASIDE_TIMED_OUT,
	ASIDE_TAKEN_AWAY,
	asideMessage,
} from "./aside.js";
import { AsideQueue } from "./asideQueue.js";
import {
	EMPTY_SESSION,
	EMPTY_TRANSCRIPT,
} from "../../../model/conversation.js";
import type { AsideOutcome } from "../../../model/aside.js";
import { SLEEP_OFF } from "./sleepPlan.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { Refusal } from "../../../model/refusal.js";

describe("a question on the side", () => {
	/** A turn lived through, with forks answered by hand. */
	async function asked(clock?: HandClock) {
		const host = new FakeHost();
		scriptedCli(host);
		const forks: {
			request: AsideFork;
			resolve: (outcome: AsideOutcome) => void;
			reject: (error: unknown) => void;
		}[] = [];
		const conversation = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-a"),
			...(clock && { clock }),
			settings: () => ({ sleep: SLEEP_OFF }),
			asides: {
				fork: (request) =>
					new Promise((resolve, reject) =>
						forks.push({ request, resolve, reject }),
					),
			},
		});
		conversation.start();
		await settle();
		await conversation.submit("Run pwd with Bash", []);
		await settle();
		const asides = () => conversation.reading().transcript.asides;
		return { host, conversation, forks, asides };
	}

	it("is answered by a fork of the session while the turn goes on, and leaves the conversation as it was", async () => {
		const { host, conversation, forks, asides } = await asked();
		const before = conversation.reading().transcript;
		const id = await conversation.aside("which file?");
		await settle();
		expect(asides()).toMatchObject([{ id, question: "which file?" }]);
		expect(asides()[0]!.outcome).toBeUndefined();
		expect(forks[0]!.request.session).toBe(before.session.sessionId);
		expect(forks[0]!.request.message).toContain("which file?");
		forks[0]!.resolve({ kind: "answered", answer: "config.toml" });
		await expect(conversation.asideOutcome(id)).resolves.toEqual({
			kind: "answered",
			answer: "config.toml",
		});
		const after = conversation.reading().transcript;
		expect(after.entries).toEqual(before.entries);
		expect(after.state).toEqual(before.state);
		expect(after.requests).toEqual(before.requests);
		// DevHub's own lines: the CLI was handed neither.
		expect(
			host.inLog.filter((each) => each.line.includes("devhub_aside")),
		).toHaveLength(2);
	});

	it("waits for the one before it, and is given that one's answer", async () => {
		const { conversation, forks } = await asked();
		await conversation.aside("first?");
		await conversation.aside("second?");
		await settle();
		expect(forks).toHaveLength(1);
		forks[0]!.resolve({ kind: "answered", answer: "the first answer" });
		await settle();
		expect(forks).toHaveLength(2);
		expect(forks[1]!.request.message).toContain("the first answer");
	});

	it("says why it was not answered, and the next one is asked all the same", async () => {
		const { conversation, forks, asides } = await asked();
		await conversation.aside("first?");
		await conversation.aside("second?");
		await settle();
		forks[0]!.reject(new Refusal("it cannot", "できません。"));
		await settle();
		expect(asides()[0]!.outcome).toEqual({
			kind: "failed",
			reason: "できません。",
		});
		expect(forks).toHaveLength(2);
		expect(forks[1]!.request.message).not.toContain("first?");
	});

	it("is given up on, in words, when no answer comes", async () => {
		const clock = new HandClock(0);
		const { conversation, asides } = await asked(clock);
		await conversation.aside("which file?");
		await settle();
		clock.advance(ASIDE_TIMEOUT_MS);
		await settle();
		expect(asides()[0]!.outcome).toEqual({
			kind: "failed",
			reason: ASIDE_TIMED_OUT,
		});
	});

	it("is there after a restart of DevHub, one without its answer saying so", async () => {
		const { host, conversation, forks } = await asked();
		const id = await conversation.aside("first?");
		await settle();
		forks[0]!.resolve({ kind: "answered", answer: "yes" });
		await conversation.asideOutcome(id);
		await conversation.aside("second?");
		await settle();
		await conversation.stop();

		const again = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-b"),
		});
		again.start();
		await settle();
		expect(again.reading().transcript.asides).toMatchObject([
			{ question: "first?", outcome: { kind: "answered", answer: "yes" } },
			{ question: "second?", outcome: { kind: "failed" } },
		]);
	});

	it("is taken away with the others, and whoever waits for it is told", async () => {
		const { conversation, forks, asides } = await asked();
		const id = await conversation.aside("which file?");
		const outcome = conversation.asideOutcome(id);
		await settle();
		await conversation.clearAsides();
		await expect(outcome).resolves.toEqual({
			kind: "failed",
			reason: ASIDE_TAKEN_AWAY,
		});
		forks[0]!.resolve({ kind: "answered", answer: "late" });
		await settle();
		expect(asides()).toEqual([]);
	});

	it("is put to a CLI that answers itself with what its session says a question may do", async () => {
		const put: string[] = [];
		const aside = {
			id: "a",
			question: "which file?",
			by: undefined,
			at: 1,
			outcome: undefined,
		};
		for (const tools of ["none", "read"] as const) {
			const queue = new AsideQueue({
				transcript: () => ({
					...EMPTY_TRANSCRIPT,
					session: { ...EMPTY_SESSION, aside: { way: "request", tools } },
					asides: [aside],
				}),
				clock: new HandClock(0),
				unfollowed: () => false,
				request: (_id, message) => {
					put.push(message);
					return Promise.resolve();
				},
				fork: () => Promise.reject(new Error("asks its own CLI")),
				settle: () => Promise.resolve(),
				failed: (error) => {
					throw error;
				},
			});
			queue.add("a");
			await settle();
		}
		expect(put).toEqual(
			(["none", "read"] as const).map((tools) =>
				asideMessage("which file?", [], tools),
			),
		);
	});
});
