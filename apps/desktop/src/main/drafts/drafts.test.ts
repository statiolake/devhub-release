/**
 * What the person typed and has not sent, kept by main across a restart and
 * for as long as what it is for is there.
 */

import { hushed } from "../../model/console.testKit.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { sessionId, type AgentId, type WorkspaceId } from "../../model/ids.js";
import { escalationId, taskId } from "../../model/orchestrationIds.js";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import {
	pendingId,
	type PendingId,
	entryId,
	requestId,
} from "../../model/conversation.js";
import { keptIds } from "../agent/conversation/agentRecords.js";
import type { DraftFor, CliSession } from "../../model/draft.js";
import { CLOSED_DRAFTS_KEPT, Drafts } from "./drafts.js";

let directory: string;
let path: string;
let agents: Set<string>;
let workspaces: Set<string>;

const to = (agentId: AgentId): DraftFor => ({ kind: "agent", agentId });
let sessions: Map<string, CliSession>;
let startedOn: Map<AgentId, CliSession>;
let places: Map<WorkspaceId, string>;
/** The messages the conversations hold on disk. */
let held: Set<string>;
const owners = () => ({
	agents: () => agents,
	workspaces: () => workspaces,
	sessionOf: (agentId: AgentId) => sessions.get(agentId),
	startedOn: () => startedOn,
	holds: (agentId: AgentId, message: PendingId) =>
		held.has(`${agentId} ${message}`),
	places: () => places,
});

beforeEach(() => {
	directory = makeScratchDir("drafts");
	path = join(directory, "devhub", "unsent.json");
	agents = new Set(["agent-1", "agent-2"]);
	workspaces = new Set(["w-1"]);
	sessions = new Map();
	startedOn = new Map();
	held = new Set();
	places = new Map([[aWorkspaceId("w-1"), "/home/user/alpha"]]);
});

afterEach(() => {
	vi.restoreAllMocks();
	removeScratchDir(directory);
});

/** A DevHub starting: the store read back from the file. */
function started(): Drafts {
	const loaded = Drafts.load(dirname(path), owners());
	expect(loaded.refused).toEqual([]);
	return loaded.drafts;
}

describe("keeping drafts", () => {
	it("starts with none when there is no file", () => {
		expect(started().get(to(anAgentId("agent-1")))).toBe("");
		expect(existsSync(path)).toBe(false);
	});

	it("gives back after a restart what it was last told, per Agent", () => {
		const drafts = started();
		drafts.set(to(anAgentId("agent-1")), "fix the");
		drafts.set(to(anAgentId("agent-1")), "fix the build");
		drafts.set(to(anAgentId("agent-2")), "look at\n\nthe tests");
		const again = started();
		expect(again.get(to(anAgentId("agent-1")))).toBe("fix the build");
		expect(again.get(to(anAgentId("agent-2")))).toBe("look at\n\nthe tests");
	});

	it("says which Agents something is written to, but for a request's answer", () => {
		const drafts = started();
		drafts.set(to(anAgentId("agent-1")), "fix the build");
		drafts.set(
			{
				kind: "answer",
				agentId: anAgentId("agent-2"),
				request: requestId("r"),
				question: "q",
			},
			"yes",
		);
		expect([...drafts.agentsWritten()]).toEqual(["agent-1"]);
		drafts.sending(
			to(anAgentId("agent-1")),
			pendingId("held:1"),
			"fix the build",
			[],
			{
				words: "",
			},
		);
		expect(drafts.agentsWritten().size).toBe(1);
		const changed = vi.fn();
		drafts.onChanged(changed);
		drafts.kept(to(anAgentId("agent-1")), pendingId("held:1"));
		expect(changed).toHaveBeenCalledTimes(1);
		expect(drafts.agentsWritten().size).toBe(0);
	});

	it("takes what comes late only while the draft it began from is still the draft", () => {
		const drafts = started();
		expect(drafts.set(to(anAgentId("agent-1")), "fix")).toBe(true);
		expect(drafts.set(to(anAgentId("agent-1")), "fix the", "fix")).toBe(true);
		// Its answer was lost: the same words again.
		expect(drafts.set(to(anAgentId("agent-1")), "fix the", "fix")).toBe(true);
		drafts.set(to(anAgentId("agent-1")), "on the desktop");
		expect(
			drafts.set(to(anAgentId("agent-1")), "fix the build", "fix the"),
		).toBe(false);
		expect(drafts.set(to(anAgentId("agent-1")), "", "fix the")).toBe(false);
		expect(started().get(to(anAgentId("agent-1")))).toBe("on the desktop");
	});

	it("reads what a field began from without the words of a message on its way", () => {
		const drafts = started();
		drafts.set(to(anAgentId("agent-1")), "fix the build");
		drafts.sending(
			to(anAgentId("agent-1")),
			pendingId("held:1"),
			"fix the build",
			[],
			{
				words: "fix the build",
			},
		);
		expect(drafts.set(to(anAgentId("agent-1")), "", "fix the build")).toBe(
			true,
		);
		expect(drafts.set(to(anAgentId("agent-1")), "and then", "")).toBe(true);
		drafts.kept(to(anAgentId("agent-1")), pendingId("held:1"));
		expect(started().get(to(anAgentId("agent-1")))).toBe("and then");
	});

	it("keeps what a field began with after what it was not told of yet", async () => {
		const drafts = started();
		drafts.set(to(anAgentId("agent-1")), "fix the build");
		const first = drafts.begin(to(anAgentId("agent-1")), "f1", "and");
		expect(started().get(to(anAgentId("agent-1")))).toBe(
			"fix the build\n\nand",
		);
		const second = drafts.begin(to(anAgentId("agent-1")), "f1", "and the docs");
		expect(started().get(to(anAgentId("agent-1")))).toBe(
			"fix the build\n\nand the docs",
		);
		expect(await first).toBe("fix the build");
		expect(await second).toBe("fix the build");
		// Its page went before it was answered: the next field goes on from both.
		expect(await drafts.begin(to(anAgentId("agent-1")), "f2", "too")).toBe(
			"fix the build\n\nand the docs",
		);
		expect(started().get(to(anAgentId("agent-1")))).toBe(
			"fix the build\n\nand the docs\n\ntoo",
		);
		// Sent, or taken away again: what was there stays.
		expect(await drafts.begin(to(anAgentId("agent-1")), "f2", "")).toBe(
			"fix the build\n\nand the docs",
		);
		expect(started().get(to(anAgentId("agent-1")))).toBe(
			"fix the build\n\nand the docs",
		);
	});

	it.each(["kept", "notKept"] as const)(
		"keeps what a field began with while a message is on its way, and once it is %s",
		async (end) => {
			const drafts = started();
			drafts.set(to(anAgentId("agent-1")), "one");
			drafts.sending(to(anAgentId("agent-1")), pendingId("held:1"), "one", [], {
				words: "",
			});
			drafts.set(to(anAgentId("agent-1")), "two");
			const answer = drafts.begin(to(anAgentId("agent-1")), "f1", "three");
			expect(started().get(to(anAgentId("agent-1")))).toBe(
				"one\n\ntwo\n\nthree",
			);
			drafts[end](to(anAgentId("agent-1")), pendingId("held:1"));
			const had = end === "kept" ? "two" : "one\n\ntwo";
			expect(await answer).toBe(had);
			expect(drafts.get(to(anAgentId("agent-1")))).toBe(`${had}\n\nthree`);
			expect(started().get(to(anAgentId("agent-1")))).toBe(`${had}\n\nthree`);
		},
	);

	it("keeps no draft once it is emptied, as when it is sent", () => {
		const drafts = started();
		drafts.set(to(anAgentId("agent-1")), "fix the build");
		drafts.set(to(anAgentId("agent-1")), "");
		expect(started().get(to(anAgentId("agent-1")))).toBe("");
		expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
			version: 1,
			words: {},
		});
	});

	it("drops the draft of an Agent that was closed", () => {
		const drafts = started();
		drafts.set(to(anAgentId("agent-1")), "one");
		drafts.set(to(anAgentId("agent-2")), "two");
		agents.delete("agent-1");
		drafts.follow();
		expect(drafts.get(to(anAgentId("agent-1")))).toBe("");
		const again = started();
		expect(again.get(to(anAgentId("agent-1")))).toBe("");
		expect(again.get(to(anAgentId("agent-2")))).toBe("two");
	});

	it("drops, at load, the draft of an Agent that went away while DevHub was not running", () => {
		started().set(to(anAgentId("agent-1")), "one");
		agents.delete("agent-1");
		expect(started().get(to(anAgentId("agent-1")))).toBe("");
		expect(JSON.parse(readFileSync(path, "utf8")).words).toEqual({});
	});

	it("does not keep a report that arrives after its Agent went away", () => {
		const drafts = started();
		agents.delete("agent-1");
		drafts.set(to(anAgentId("agent-1")), "too late");
		expect(drafts.get(to(anAgentId("agent-1")))).toBe("");
		expect(existsSync(path)).toBe(false);
	});

	it("keeps the words of a message on its way, ahead of the fields', until the conversation has it", async () => {
		const drafts = started();
		const [first, second] = [pendingId("held:1"), pendingId("held:2")];
		drafts.set(to(anAgentId("agent-1")), "typed");
		const left = { words: "typed" };
		drafts.sending(to(anAgentId("agent-1")), first, "one", [], left);
		drafts.sending(to(anAgentId("agent-1")), second, "two", [], left);
		expect(started().get(to(anAgentId("agent-1")))).toBe("one\n\ntwo\n\ntyped");
		// What the fields hold is all there is to say of them meanwhile.
		expect(drafts.get(to(anAgentId("agent-1")))).toBe("typed");
		drafts.kept(to(anAgentId("agent-1")), first);
		expect(started().get(to(anAgentId("agent-1")))).toBe("two\n\ntyped");
		drafts.set(to(anAgentId("agent-1")), "typed on");
		const page = drafts.forPage(to(anAgentId("agent-1")));
		drafts.notKept(to(anAgentId("agent-1")), second);
		expect(await page).toBe("two\n\ntyped on");
		expect(started().get(to(anAgentId("agent-1")))).toBe("two\n\ntyped on");
		// The page puts them back too, and says so: nothing is there twice.
		drafts.set(to(anAgentId("agent-1")), "two\n\ntyped on");
		expect(started().get(to(anAgentId("agent-1")))).toBe("two\n\ntyped on");
	});

	it("is where DevHub was killed the message or the draft, never both and never neither, in every order", () => {
		const message = pendingId("held:1");
		const holds = () => held.add(`agent-1 ${message}`);
		const draft = () => started().get(to(anAgentId("agent-1")));
		for (const [saved, words, rest] of [
			// The last pause was at the whole of it, or before its end, or never.
			["fix the build", "fix the build", ""],
			["fix the", "fix the build", ""],
			["", "fix the build", ""],
			// A waiting message is being changed: it stays.
			["other\n\nfix", "fix it", "other"],
		] as const) {
			held.clear();
			const drafts = started();
			drafts.set(to(anAgentId("agent-1")), saved);
			drafts.sending(to(anAgentId("agent-1")), message, words, [], {
				words: rest,
			});
			const both = rest === "" ? words : `${words}\n\n${rest}`;
			// Before the conversation has it, before and after the page's own word.
			const file = readFileSync(path, "utf8");
			expect(draft()).toBe(both);
			writeFileSync(path, file);
			drafts.set(to(anAgentId("agent-1")), rest);
			expect(draft()).toBe(both);
			writeFileSync(path, file);
			// Once it has, before main says so of the draft, and after.
			holds();
			expect(draft()).toBe(rest);
			writeFileSync(path, file);
			drafts.kept(to(anAgentId("agent-1")), message);
			expect(draft()).toBe(rest);
			drafts.set(to(anAgentId("agent-1")), "");
		}
	});

	it("keeps what there was when a message leaves a field that was not told it", async () => {
		const drafts = started();
		drafts.set(to(anAgentId("agent-1")), "look at the tests");
		const left = { words: "", field: "f1" };
		drafts.sending(
			to(anAgentId("agent-1")),
			pendingId("held:1"),
			"and go",
			[],
			left,
		);
		held.add("agent-1 held:1");
		expect(started().get(to(anAgentId("agent-1")))).toBe("look at the tests");
		drafts.kept(to(anAgentId("agent-1")), pendingId("held:1"));
		expect(await drafts.begin(to(anAgentId("agent-1")), "f1", "on")).toBe(
			"look at the tests",
		);
	});

	it("takes nothing of what was written on the desktop with a phone's message, and goes on with what is typed there after it", () => {
		const drafts = started();
		const phone = (id: string, words: string, from: string) => {
			drafts.sending(to(anAgentId("agent-1")), pendingId(id), words, [], {
				words: "",
				from,
			});
			drafts.kept(to(anAgentId("agent-1")), pendingId(id));
		};
		drafts.set(to(anAgentId("agent-1")), "one");
		phone("held:1", "one", "one");
		// Typed there before it heard that its message was taken.
		expect(drafts.set(to(anAgentId("agent-1")), "two", "one")).toBe(true);
		drafts.set(to(anAgentId("agent-1")), "on the desktop");
		expect(drafts.set(to(anAgentId("agent-1")), "three", "one")).toBe(false);
		phone("held:2", "two", "two");
		expect(drafts.get(to(anAgentId("agent-1")))).toBe("on the desktop");
		// Said again, its answer lost: it is no draft again.
		phone("held:2", "two", "two");
		expect(started().get(to(anAgentId("agent-1")))).toBe("on the desktop");
	});

	it("keeps an Agent's that this run never had, where the last state saved did not read", () => {
		started().set(to(anAgentId("agent-1")), "one");
		agents = new Set(["agent-3"]);
		const { drafts } = Drafts.load(dirname(path), {
			...owners(),
			agents: keptIds(() => agents, false),
		});
		drafts.set(to(anAgentId("agent-3")), "three");
		// One this run had and closed is gone.
		agents = new Set();
		drafts.follow();
		agents = new Set(["agent-1", "agent-3"]);
		expect(started().get(to(anAgentId("agent-1")))).toBe("one");
		expect(started().get(to(anAgentId("agent-3")))).toBe("");
	});

	it("moves a file it cannot read aside, starts empty, and says so", () => {
		started().set(to(anAgentId("agent-1")), "one");
		writeFileSync(path, "{ not json");
		const loaded = Drafts.load(dirname(path), owners());
		expect(loaded.drafts.get(to(anAgentId("agent-1")))).toBe("");
		expect(loaded.refused).toEqual([
			expect.objectContaining({
				detail: expect.stringContaining(`${path}.corrupt`) as string,
			}),
		]);
		expect(readFileSync(`${path}.corrupt`, "utf8")).toBe("{ not json");
		expect(existsSync(path)).toBe(false);
	});

	it("goes on without a draft that is not text, and the log says which one is not", () => {
		const warned = hushed("warn");
		started().set(to(anAgentId("agent-1")), "one");
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				words: { '{"kind":"agent","agentId":"agent-1"}': 3 },
			}),
		);
		const loaded = Drafts.load(dirname(path), owners());
		expect(loaded.refused).toEqual([
			expect.objectContaining({
				summary: expect.stringContaining(
					"のうち 1 件を読めませんでした",
				) as string,
			}),
		]);
		expect(warned).toHaveBeenCalledExactlyOnceWith(
			expect.stringMatching(/the draft of .*agent-1.* is not text/u),
		);
	});

	it("keeps each thing's words apart, and the board's whatever becomes of an Agent or a Workspace", () => {
		const all: readonly DraftFor[] = [
			to(anAgentId("agent-1")),
			{ kind: "aside", agentId: anAgentId("agent-1") },
			{
				kind: "subagent",
				agentId: anAgentId("agent-1"),
				call: entryId("call-1"),
			},
			{
				kind: "answer",
				agentId: anAgentId("agent-1"),
				request: requestId("r-1"),
				question: "q",
			},
			{
				kind: "reason",
				agentId: anAgentId("agent-1"),
				request: requestId("r-1"),
			},
			{ kind: "group", workspaceId: aWorkspaceId("w-1") },
			{ kind: "escalation", escalation: escalationId(4), task: taskId(2) },
			{ kind: "instruction", task: taskId(2) },
			{ kind: "newRequest" },
			{ kind: "leaderMemory", digest: "d" },
		];
		const drafts = started();
		for (const [index, of] of all.entries()) drafts.set(of, String(index));
		const again = started();
		expect(all.map((of) => again.get(of))).toEqual(
			all.map((_, index) => String(index)),
		);
		agents = new Set();
		workspaces = new Set();
		again.follow();
		expect(started().board()).toEqual(
			all.slice(6).map((of, index) => ({
				of,
				words: String(index + 6),
				pictures: [],
			})),
		);
		expect(all.slice(0, 6).map((of) => started().get(of))).toEqual(
			all.slice(0, 6).map(() => ""),
		);
	});

	it("says which escalations have an unsent answer, over a restart", () => {
		const drafts = started();
		const answer = (escalation: number): DraftFor => ({
			kind: "escalation",
			escalation: escalationId(escalation),
			task: taskId(2),
		});
		drafts.set(answer(4), "まだ");
		drafts.set({ kind: "instruction", task: taskId(9) }, "これも");
		expect([...drafts.answering()]).toEqual([4]);
		expect([...started().answering()]).toEqual([4]);
		drafts.set(answer(4), "");
		expect([...drafts.answering()]).toEqual([]);
	});

	it("takes blanks left in a field for no draft", () => {
		const drafts = started();
		const answer = {
			kind: "escalation",
			escalation: escalationId(4),
			task: taskId(2),
		} as const;
		drafts.set(answer, "\n");
		drafts.set(to(anAgentId("agent-1")), " ");
		expect([...drafts.answering()]).toEqual([]);
		expect([...drafts.agentsWritten()]).toEqual([]);
	});

	describe("a draft of the board's", () => {
		const its = { kind: "instruction", task: taskId(9) } as const;
		const any = () => true;

		it("is over once its words were given, and nothing ends it while they are", async () => {
			const drafts = started();
			drafts.set(its, "先にこれ");
			await drafts.carried(any, () => {
				expect(drafts.endOf(any)).toEqual([]);
			});
			expect(drafts.get(its)).toBe("");
			expect(drafts.endOf(any)).toEqual([]);
		});

		it("stands when they could not be given, and when others were written meanwhile", async () => {
			const drafts = started();
			drafts.set(its, "先にこれ");
			await expect(
				drafts.carried(any, () => Promise.reject(new Error("no"))),
			).rejects.toThrow("no");
			expect(drafts.get(its)).toBe("先にこれ");
			await drafts.carried(any, () => {
				drafts.set(its, "次はこれ");
			});
			expect(drafts.endOf(any)).toEqual([
				{ of: its, words: "次はこれ", pictures: [] },
			]);
			expect(started().get(its)).toBe("");
		});
	});

	describe("what is written for a request", () => {
		const its = {
			agentId: anAgentId("agent-1"),
			request: requestId("r-1"),
		} as const;
		const colour = { kind: "answer", ...its, question: "colour" } as const;
		const size = { kind: "answer", ...its, question: "size" } as const;
		const reason = { kind: "reason", ...its } as const;

		it("ends once the request is open no more, and takes no late word of it", async () => {
			const drafts = started();
			for (const of of [colour, size, reason]) drafts.set(of, "blue");
			drafts.set({ ...reason, request: requestId("r-2") }, "why");
			drafts.set({ ...reason, agentId: anAgentId("agent-2") }, "theirs");
			drafts.asks(anAgentId("agent-1"), [requestId("r-1"), requestId("r-2")]);
			expect(drafts.get(colour)).toBe("blue");
			drafts.asks(anAgentId("agent-1"), [requestId("r-2")]);
			for (const of of [colour, size, reason]) expect(drafts.get(of)).toBe("");
			expect(drafts.set(colour, "blue, late", "blue")).toBe(true);
			expect(await drafts.begin(colour, "f1", "later")).toBe("");
			const again = started();
			expect(again.get(colour)).toBe("");
			expect(again.get({ ...reason, request: requestId("r-2") })).toBe("why");
			expect(again.get({ ...reason, agentId: anAgentId("agent-2") })).toBe(
				"theirs",
			);
		});

		it("is kept while its conversation is not read, or is being read again", () => {
			const drafts = started();
			drafts.asks(anAgentId("agent-1"), [requestId("r-1")]);
			drafts.set(colour, "blue");
			drafts.asks(anAgentId("agent-1"), undefined);
			drafts.set(colour, "blue now");
			drafts.follow();
			expect(started().get(colour)).toBe("blue now");
		});

		it("is text, joined as any other's, when its field was typed into before it was told", async () => {
			const drafts = started();
			drafts.set(colour, "blue");
			expect(await drafts.begin(colour, "f1", "or green")).toBe("blue");
			expect(started().get(colour)).toBe("blue\n\nor green");
		});

		it("is read from the form it was in as one record of all its fields, every word of it", () => {
			mkdirSync(dirname(path), { recursive: true });
			const old = (part: string) =>
				JSON.stringify({ kind: "request", ...its, part });
			writeFileSync(
				path,
				JSON.stringify({
					version: 1,
					words: {
						[JSON.stringify(to(anAgentId("agent-1")))]: "the composer's",
						[old("answers")]: [
							JSON.stringify({ colour: "blue\n\nsky", size: "big" }),
							JSON.stringify({ colour: "or green" }),
						].join("\n\n"),
						[old("choice")]: [
							JSON.stringify({ choice: null, text: "use make" }),
							"no form's",
						].join("\n\n"),
					},
				}),
			);
			const drafts = started();
			expect(drafts.get(to(anAgentId("agent-1")))).toBe("the composer's");
			expect(drafts.get(colour)).toBe("blue\n\nsky\n\nor green");
			expect(drafts.get(size)).toBe("big");
			expect(drafts.get(reason)).toBe("use make\n\nno form's");
			drafts.set(size, "small");
			expect(readFileSync(path, "utf8")).not.toContain("part");
			expect(started().get(size)).toBe("small");
		});

		it("keeps words that only look like a list, as the reason they were typed for", () => {
			mkdirSync(dirname(path), { recursive: true });
			const old = JSON.stringify({ kind: "request", ...its, part: "answers" });
			writeFileSync(
				path,
				JSON.stringify({ version: 1, words: { [old]: '["blue"]' } }),
			);
			expect(started().get(reason)).toBe('["blue"]');
		});
	});

	it("moves the words of the files that had them before, once", () => {
		const folder = dirname(path);
		mkdirSync(folder, { recursive: true });
		const before = (file: string, drafts: Record<string, string>) =>
			writeFileSync(join(folder, file), JSON.stringify({ version: 1, drafts }));
		before("drafts.json", { "agent-1": "to one", gone: "to nobody" });
		before("group-drafts.json", { "w-1": "to all" });
		const group = { kind: "group", workspaceId: aWorkspaceId("w-1") } as const;
		expect(started().get(to(anAgentId("agent-1")))).toBe("to one");
		expect(readdirSync(folder)).toEqual(["unsent.json"]);
		const again = started();
		expect(again.get(to(anAgentId("agent-1")))).toBe("to one");
		expect(again.get(group)).toBe("to all");
		expect(readFileSync(path, "utf8")).not.toContain("to nobody");
	});
});

describe("what is written in what is closed", () => {
	const session: CliSession = {
		cli: "claude",
		session: sessionId("s-1"),
	};
	const composer: DraftFor = { kind: "agent", agentId: anAgentId("agent-1") };
	const aside: DraftFor = { kind: "aside", agentId: anAgentId("agent-1") };
	const close = (drafts: Drafts) => {
		agents.delete("agent-1");
		startedOn.delete(anAgentId("agent-1"));
		drafts.follow();
	};
	const reopen = (drafts: Drafts) => {
		agents.add("agent-3");
		startedOn.set(anAgentId("agent-3"), session);
		drafts.follow();
	};

	it("comes back, field by field, with the Agent that goes on with its conversation", () => {
		sessions.set("agent-1", session);
		const drafts = started();
		drafts.follow();
		drafts.set(composer, "fix the build");
		drafts.set(aside, "what is a build");
		close(drafts);
		expect(drafts.get(composer)).toBe("");
		const again = started();
		again.follow();
		reopen(again);
		expect(again.get(to(anAgentId("agent-3")))).toBe("fix the build");
		expect(again.get({ kind: "aside", agentId: anAgentId("agent-3") })).toBe(
			"what is a build",
		);
	});

	it("takes the field's last word, said as its page goes", () => {
		const drafts = started();
		drafts.follow();
		drafts.closing(anAgentId("agent-1"), session);
		drafts.set(composer, "fix the");
		close(drafts);
		drafts.set(composer, "fix the build");
		reopen(drafts);
		expect(drafts.get(to(anAgentId("agent-3")))).toBe("fix the build");
	});

	it("comes to an Agent put on the conversation, ahead of what is written to it", () => {
		sessions.set("agent-1", session);
		const drafts = started();
		drafts.follow();
		drafts.set(composer, "fix the build");
		close(drafts);
		drafts.set(to(anAgentId("agent-2")), "and then");
		expect(drafts.reopened(anAgentId("agent-2"), session).words).toBe(
			"fix the build",
		);
		expect(drafts.get(to(anAgentId("agent-2")))).toBe(
			"fix the build\n\nand then",
		);
		expect(drafts.reopened(anAgentId("agent-2"), session)).toEqual({
			words: "",
			pictures: [],
		});
	});

	it("ends with a conversation its CLI has no more", () => {
		sessions.set("agent-1", session);
		const drafts = started();
		drafts.follow();
		drafts.set(composer, "fix the build");
		close(drafts);
		drafts.conversationGone(session);
		reopen(drafts);
		expect(drafts.get(to(anAgentId("agent-3")))).toBe("");
	});

	it("ends with an Agent that had no conversation to go on with", () => {
		const drafts = started();
		drafts.follow();
		drafts.set(composer, "fix the build");
		close(drafts);
		expect(readFileSync(path, "utf8")).not.toContain("fix the build");
	});

	it("of a Workspace's group comes back with its folder", () => {
		const drafts = started();
		drafts.follow();
		drafts.set(
			{ kind: "group", workspaceId: aWorkspaceId("w-1") },
			"both of you",
		);
		workspaces.delete("w-1");
		places.delete(aWorkspaceId("w-1"));
		drafts.follow();
		workspaces.add("w-2");
		places.set(aWorkspaceId("w-2"), "/home/user/alpha");
		drafts.follow();
		expect(
			drafts.get({ kind: "group", workspaceId: aWorkspaceId("w-2") }),
		).toBe("both of you");
	});

	it("is bounded: what was closed first goes first", () => {
		const drafts = started();
		for (let at = 0; at <= CLOSED_DRAFTS_KEPT; at += 1)
			drafts.set(
				{
					kind: "closed",
					cli: "claude",
					session: sessionId(`s-${String(at)}`),
					part: { kind: "agent" },
				},
				"words",
			);
		drafts.follow();
		expect(
			drafts.reopened(anAgentId("agent-2"), {
				cli: "claude",
				session: sessionId("s-0"),
			}).words,
		).toBe("");
		expect(drafts.reopened(anAgentId("agent-2"), session).words).toBe("words");
	});
});
