/**
 * `devhub --tell agent send|read|requests|answer|interrupt`: what an Agent is
 * told, and what it asks.
 */

import { DEVHUB_SUBJECT } from "../../../../model/subject.js";
import { anEscalationRecord } from "../../../../model/escalations.testKit.js";
import {
	aToolEntry,
	aRequestChoice,
	anAssistantEntry,
	aQuestion,
	aPendingRequest,
} from "../../../../model/conversation.testKit.js";
import { anAgentId } from "../../../../model/ids.testKit.js";
import { taskId, escalationId } from "../../../../model/orchestrationIds.js";
import { describe, expect, it, vi } from "vitest";
import { COMMANDS } from "../../../../model/commands.js";
import { parseTellArguments, type TellCommand } from "../command.js";
import type { Escalation } from "../../../../model/escalations.js";
import {
	type EntryId,
	type PendingRequest,
	type Question,
	type RequestId,
	requestId,
} from "../../../../model/conversation.js";
import { parsePaneOrigin } from "../../../../model/paneOrigin.js";
import {
	permission,
	tellSources,
	coordinator,
	setup,
	withAgent,
	viaSocket,
	said,
	PAST,
	desktop,
} from "../service.testKit.js";

/** `devhub --tell agent wait --any`, given up after a second. */
const waitsForAny = (
	service: Parameters<typeof viaSocket>[0],
	coordinator: Parameters<typeof viaSocket>[2],
) =>
	viaSocket(service, ["agent", "wait", "--any", "--timeout", "1"], coordinator);

describe("what an agent is told, asked and answered", () => {
	it("resolves an agent by id prefix or name, and says when it cannot", async () => {
		const { service, conversation } = setup();
		await service.run(
			{ verb: "agent-send", agent: "aaaa", text: "hi" },
			undefined,
		);
		await service.run(
			{ verb: "agent-send", agent: "Claude 1", text: "again" },
			undefined,
		);
		expect(conversation.submitted).toEqual(["hi", "again"]);
		await expect(
			service.run({ verb: "agent-send", agent: "zzzz", text: "x" }, undefined),
		).rejects.toThrow(/というエージェントはいません/);
	});

	it("asks on the side, prints the answer, and says why there is none", async () => {
		const { service, conversation } = setup();
		const ask = (text: string) =>
			service.run({ verb: "agent-ask", agent: "aaaa", text }, undefined);
		expect((await ask(" which file? ")).message).toBe("config.toml");
		expect(conversation.asides.map((each) => each.question)).toEqual([
			"which file?",
		]);
		expect(conversation.submitted).toEqual([]);
		conversation.outcome = { kind: "failed", reason: "分岐できませんでした。" };
		await expect(ask("again")).rejects.toThrow(/分岐できませんでした/u);
		await expect(ask("  ")).rejects.toThrow(/質問/u);
	});

	it("asks an Agent for the leader of it, and for whoever has the grant", async () => {
		const { service, ports, conversation } = setup();
		ports.service.leaderTurns.assign(anAgentId("bbbb2222-0000"));
		const granted = new Set<string>();
		Object.assign(ports, {
			browser: {
				grants: (id: string) => (granted.has(id) ? ["ask_agents"] : []),
			},
		});
		const ask = (by: typeof coordinator | undefined) =>
			service.run({ verb: "agent-ask", agent: "aaaa", text: "why?" }, by);
		// Not one it leads: the leader needs the grant as any Agent does.
		await expect(ask(coordinator)).rejects.toThrow(
			/Coordinator.*「ほかのエージェントに横で聞く」の許可がない.*リーダーが自分のメンバーに聞くときだけ.*マスターに一度こう頼み/u,
		);
		withAgent(ports, "aaaa1111-0000", { managed: true });
		expect((await ask(coordinator)).message).toBe("config.toml");
		const other = parsePaneOrigin("local\tw1\tcccc3333-0000");
		await expect(ask(other)).rejects.toThrow(/許可がない/u);
		expect(conversation.asides).toHaveLength(1);
		granted.add("cccc3333-0000");
		expect((await ask(other)).message).toBe("config.toml");
		// The person needs none.
		expect((await ask(undefined)).message).toBe("config.toml");
	});

	it("says what is sent is held where the Agent cannot take it now, and until when", async () => {
		const { service, conversation } = setup();
		const send = () =>
			service.run({ verb: "agent-send", agent: "aaaa", text: "hi" }, undefined);
		expect((await send()).message).toContain("(番が終わるまで保留)");
		conversation.state = "idle";
		// Sent to an idle agent, it starts the turn.
		const submit = vi.spyOn(conversation, "submit").mockImplementation(() => {
			conversation.state = "running";
			return Promise.resolve("written");
		});
		const answer = await send();
		expect(answer.message).not.toContain("保留");
		expect(answer.data).toMatchObject({ queued: false });
		// No turn runs, and it waits all the same: its CLI is starting.
		submit.mockRestore();
		conversation.state = "connecting";
		const held = await send();
		expect(held.message).toContain("(受け取れるようになりしだい届きます)");
		expect(held.data).toMatchObject({ queued: true });
	});

	it("refuses at once to tell a terminal agent anything, to wait for it or to read it", async () => {
		const { service, ports } = setup();
		const why = /ターミナルのエージェントで、.*DevHub には分かりません/u;
		await expect(
			service.run(
				{ verb: "agent-send", agent: "Shell", text: "ls" },
				undefined,
			),
		).rejects.toThrow(/^Shell には送れません: .*何も送っていません。$/u);
		await expect(
			service.run(
				{
					verb: "agent-wait",
					agent: "Shell",
					until: "any",
					timeoutSeconds: 60,
				},
				undefined,
			),
		).rejects.toThrow(why);
		for (const mode of ["any", "all"] as const)
			await expect(
				service.run(
					{
						verb: "agent-wait-many",
						mode,
						agents: ["Shell"],
						until: "any",
						timeoutSeconds: 60,
					},
					undefined,
				),
			).rejects.toThrow(why);
		expect(ports.queued).toEqual([]);
		await expect(
			service.run({ verb: "agent-read", agent: "Shell" }, undefined),
		).rejects.toThrow(/ターミナルのエージェントです/);
	});

	it("reads a transcript tail and goes on from its cursor", async () => {
		const { service, conversation } = setup();
		const first = await service.run(
			{ verb: "agent-read", agent: "aaaa1111-0000", last: 2 },
			undefined,
		);
		expect(first.message).toBe(
			"On it.\n-- turn completed --\n-- Claude 1: working, turn running (開いている依頼 2 件); cursor e3",
		);
		conversation.log = [
			...conversation.log,
			aToolEntry({
				id: "e4" as EntryId,
				tool: "Bash",
				title: { target: "npm test" },
				status: "succeeded",
			}),
		];
		const next = await service.run(
			{ verb: "agent-read", agent: "aaaa1111-0000", since: "e3" },
			undefined,
		);
		expect(next.message.split("\n")[0]).toBe("[Bash] npm test (succeeded)");
		expect(next.data).toMatchObject({ cursor: "e4", entries: [{ id: "e4" }] });
	});

	it("interrupts", async () => {
		const { service, conversation } = setup();
		await service.run({ verb: "agent-interrupt", agent: "aaaa" }, undefined);
		expect(conversation.interrupted).toBe(1);
	});

	it("sets an Agent's loop, saying when it comes and how to stop it", async () => {
		const { service, conversation } = setup();
		const answer = await service.run(
			{
				verb: "agent-loop",
				agent: "aaaa",
				action: "set",
				text: "look",
				every: 600_000,
			},
			undefined,
		);
		expect(conversation.loops).toEqual([
			{
				request: {
					action: "set",
					instruction: "look",
					every: 600_000,
					times: undefined,
				},
				by: { kind: "person" },
			},
		]);
		expect(answer.message).toContain("10 分ごと");
		expect(answer.message).toContain(
			"devhub --tell agent loop aaaa1111-0000 stop",
		);
	});

	it("takes an Agent's own loop with no Agent named, and asks a person for one", async () => {
		const { service, conversation } = setup();
		const self = parsePaneOrigin("local\tw1\taaaa1111-0000");
		const answer = await service.run(
			{
				verb: "agent-loop",
				action: "set",
				text: "look",
				every: 2_700_000,
				times: 1,
			},
			self,
		);
		expect(conversation.loops[0]?.by).toEqual({ kind: "self" });
		expect(answer.message).toContain("devhub --tell agent loop stop");
		await service.run({ verb: "agent-loop", action: "stop" }, self);
		expect(conversation.loops[1]?.request).toEqual({ action: "stop" });
		await expect(
			service.run({ verb: "agent-loop", action: "stop" }, undefined),
		).rejects.toThrow("どのエージェントの繰り返しか");
	});

	it("lists requests, marking permission prompts as the person's, passed on by the leader", async () => {
		const { service } = setup();
		const answer = await service.run(
			{ verb: "agent-requests", agent: "aaaa" },
			undefined,
		);
		expect(answer.message).toContain("req-1  質問");
		expect(answer.message).toContain("1. Postgres");
		expect(answer.message).toContain("2. SQLite — small");
		expect(answer.message).toContain("req-2  許可の確認: Bash: rm -rf build");
		expect(answer.message).toContain("choices: 1. Allow");
		expect(answer.message).toContain(
			"(マスターが答えるもの: そのエスカレーションに答えがあれば、リーダーが --option <n> で渡します)",
		);
		expect(answer.data).toMatchObject({
			requests: [
				{ id: "req-1", answerable: true },
				{ id: "req-2", answerable: false },
			],
		});
	});

	it("answers a question, crediting the agent that answered", async () => {
		const { service, conversation } = setup();
		await service.run(
			{ verb: "agent-answer", agent: "aaaa", request: "req-1", options: [2] },
			coordinator,
		);
		expect(conversation.answered).toEqual([
			{
				request: "req-1",
				answer: {
					kind: "answers",
					values: { "Which database?": "SQLite" },
					notes: {
						"Which database?":
							"devhub CLI で Coordinator (bbbb2222-0000) が回答",
					},
				},
			},
		]);
	});

	it("never answers a permission prompt for anyone but the leader", async () => {
		const { service, conversation } = setup();
		await expect(
			service.run(
				{ verb: "agent-answer", agent: "aaaa", request: "req-2", options: [1] },
				coordinator,
			),
		).rejects.toThrow(
			/依頼 req-2 は許可の確認です。ツールを実行してよいかはマスターが決めます/,
		);
		expect(conversation.answered).toEqual([]);
	});

	describe("a permission prompt, passed on by the leader", () => {
		const ASKED = {
			agentId: anAgentId("aaaa1111-0000"),
			request: requestId("req-2"),
		};
		const answered = (
			by?: NonNullable<Escalation["answer"]>["by"],
			asked = ASKED,
		): Escalation =>
			anEscalationRecord({
				id: escalationId(7),
				taskId: taskId(1),
				title: "許可の確認: Claude 1",
				origin: "devhub",
				kind: "question",
				condition: {
					subject: DEVHUB_SUBJECT,
					kind: "permission",
					marks: asked,
				},
				question: { markdown: "rm -rf build", at: 0, options: ["Allow"] },
				answer: {
					markdown: "Allow",
					at: 1,
					option: "Allow",
					...(by === undefined ? {} : { by }),
				},
			});
		const leader = (escalations: readonly Escalation[]) => {
			const { service, ports, conversation } = setup();
			ports.service.leaderTurns.assign(anAgentId("bbbb2222-0000"));
			ports.service.escalations.all = () => escalations;
			const run = (
				args: Partial<Extract<TellCommand, { verb: "agent-answer" }>> = {},
			) =>
				service.run(
					{
						verb: "agent-answer",
						agent: "aaaa",
						request: "req-2",
						options: [1],
						...args,
					},
					coordinator,
				);
			return { conversation, run };
		};

		it("refuses it until the person has answered the escalation DevHub raised for that request", async () => {
			const { conversation, run } = leader([
				answered(undefined, { ...ASKED, request: requestId("other") }),
			]);
			await expect(run()).rejects.toThrow(
				/Claude 1 の許可の確認 req-2 にマスターはまだ答えていません/u,
			);
			expect(conversation.answered).toEqual([]);
		});

		it("refuses an answer a leader turn gave for the person: only theirs passes a tool call", async () => {
			const { conversation, run } = leader([
				answered({ agentId: anAgentId("fork-1"), reason: "いつも通り" }),
			]);
			await expect(run()).rejects.toThrow(/マスターはまだ答えていません/u);
			expect(conversation.answered).toEqual([]);
		});

		it("refuses past an answer the person gave to anything but this prompt's own escalation: a leader's proceed answered すすめてよい on the member's task is not an Allow", async () => {
			// The leader's proceed, shown on the task while the member waited
			// on the prompt, answered; the prompt's own escalation, about no
			// task beside it, not.
			const { answer: _answer, ...open } = answered();
			const { conversation, run } = leader([
				anEscalationRecord({
					id: escalationId(5),
					taskId: taskId(1),
					title: "公開してよいか",
					origin: "leader",
					kind: "question",
					question: {
						markdown: "公開する",
						at: 0,
						options: ["すすめてよい", "直してほしい"],
					},
					answer: { markdown: "すすめてよい", at: 1, option: "すすめてよい" },
				}),
				{ ...open, id: escalationId(8) },
			]);
			await expect(run()).rejects.toThrow(
				/Claude 1 の許可の確認 req-2 にマスターはまだ答えていません/u,
			);
			expect(conversation.answered).toEqual([]);
		});

		describe("the person's button is the choice the leader may pass; words are the leader's to read", () => {
			const choices: PendingRequest["choices"] = [
				aRequestChoice({ id: "allow", label: "Allow", tone: "allow" }),
				{ id: "deny", label: "Deny", tone: "deny", takesText: true },
			];
			const prompt = (
				answer: NonNullable<Escalation["answer"]>,
				earlier?: NonNullable<Escalation["answer"]>,
			) => {
				const made = leader([
					...(earlier === undefined
						? []
						: [{ ...answered(), id: escalationId(6), answer: earlier }]),
					{ ...answered(), answer },
				]);
				made.conversation.pending = [{ ...permission, choices }];
				return made;
			};

			it("a button: only that choice", async () => {
				const { conversation, run } = prompt({
					markdown: "Deny",
					option: "Deny",
					at: 2,
				});
				await expect(run({ options: [1] })).rejects.toThrow(
					/マスターは !7 で「Deny」を選びました。「Allow」ではなく、その選択 \(--option 2\) を渡してください/u,
				);
				expect(conversation.answered).toEqual([]);
				await run({ options: [2], text: "消さないで" });
				expect(conversation.answered).toEqual([
					{
						request: "req-2",
						answer: { kind: "choice", choiceId: "deny", text: "消さないで" },
					},
				]);
			});

			it("a button with words: still only that choice", async () => {
				const { conversation, run } = prompt({
					markdown: "build だけなら消してよい",
					option: "Allow",
					at: 2,
				});
				await expect(run({ options: [2] })).rejects.toThrow(
					/マスターは !7 で「Allow」を選びました。.*\(--option 1\)/u,
				);
				await run({ options: [1] });
				expect(conversation.answered).toMatchObject([
					{ answer: { choiceId: "allow" } },
				]);
			});

			it("words alone: the leader reads them and passes the choice they mean", async () => {
				const { conversation, run } = prompt({
					markdown: "やめておいて",
					at: 2,
				});
				await run({ options: [2], text: "人が止めた" });
				expect(conversation.answered).toMatchObject([
					{ answer: { choiceId: "deny" } },
				]);
			});

			it("the latest answer counts: an earlier Allow on an earlier raise does not pass a Deny", async () => {
				const { conversation, run } = prompt(
					{ markdown: "Deny", option: "Deny", at: 5 },
					{ markdown: "Allow", option: "Allow", at: 1 },
				);
				await expect(run({ options: [1] })).rejects.toThrow(
					/マスターは !7 で「Deny」を選びました/u,
				);
				expect(conversation.answered).toEqual([]);
			});
		});

		it("passes on the person's own answer: one choice, by its number", async () => {
			const { conversation, run } = leader([answered()]);
			await expect(run({ options: [1, 1] })).rejects.toThrow(
				/--option <n> を 1 つ付けてください: 1\. Allow/u,
			);
			await expect(run({ options: [2] })).rejects.toThrow(
				/--option 2 は選択肢にありません/u,
			);
			await expect(run({ text: "理由" })).rejects.toThrow(
				/「Allow」には --text を付けられません/u,
			);
			expect(conversation.answered).toEqual([]);
			const done = await run();
			expect(done.message).toContain(
				"Claude 1 の許可の確認に「Allow」で答えました (マスターの !7 への答えのとおり)。",
			);
			expect(conversation.answered).toEqual([
				{
					request: "req-2",
					answer: { kind: "choice", choiceId: "allow", text: undefined },
				},
			]);
		});
	});

	it("refuses an agent answering its own question, and a request that is not open", async () => {
		const { service } = setup();
		await expect(
			service.run(
				{ verb: "agent-answer", agent: "aaaa", request: "req-1", options: [1] },
				parsePaneOrigin("local\tw1\taaaa1111-0000"),
			),
		).rejects.toThrow(/エージェントは自分の問いに答えられません/);
		await expect(
			service.run(
				{ verb: "agent-answer", agent: "aaaa", request: "gone", options: [1] },
				coordinator,
			),
		).rejects.toThrow(/開いている依頼 .* はありません/);
	});
});

describe("agent read, long entries", () => {
	const LONG = "x".repeat(12_340);

	function withLong() {
		const made = setup();
		made.conversation.pending = [];
		made.conversation.state = "none";
		made.conversation.log = [
			...made.conversation.log,
			anAssistantEntry({
				id: "e4" as EntryId,
				blocks: [{ kind: "text", markdown: LONG }],
			}),
			aToolEntry({
				id: "e5" as EntryId,
				title: { target: "make test" },
				status: "failed",
				output: [
					{
						kind: "command",
						exitCode: 1,
						output: "1 failed",
						stderr: "boom",
						interrupted: false,
					},
				],
			}),
		];
		return made;
	}

	it("says what it clipped, and how to read it whole", async () => {
		const { service } = withLong();
		const answer = await viaSocket(
			service,
			["agent", "read", "aaaa"],
			coordinator,
		);
		const lines = answer.message.split("\n");
		expect(lines).toContain(
			`${"x".repeat(1999)}… (省略。全 12,340 文字: devhub --tell agent read aaaa1111-0000 --entry e4)`,
		);
		expect(lines).toContain(
			"[Bash] make test (failed) (省略。全 57 文字: devhub --tell agent read aaaa1111-0000 --entry e5)",
		);
		expect(lines).toContain("On it.");
		expect(answer.data).toMatchObject({
			entries: expect.arrayContaining([
				{
					id: "e2",
					kind: "assistant",
					text: "On it.",
					truncated: false,
					length: 6,
				},
				{
					id: "e4",
					kind: "assistant",
					text: `${"x".repeat(1999)}…`,
					truncated: true,
					length: 12_340,
				},
			]),
		});
	});

	it("gives every entry whole with --full, and one with --entry", async () => {
		const { service } = withLong();
		const full = await viaSocket(
			service,
			["agent", "read", "aaaa", "--full", "--last", "2"],
			coordinator,
		);
		expect(full.message).toContain(LONG);
		expect(full.message).toContain(
			"[Bash] make test (failed)\n1 failed\n[stderr]\nboom\n[exit 1]",
		);
		expect(full.message).not.toContain("truncated");
		expect(full.data).toMatchObject({
			entries: [
				{ id: "e4", text: LONG, truncated: false, length: 12_340 },
				{ id: "e5", truncated: false },
			],
		});
		const one = await viaSocket(
			service,
			["agent", "read", "aaaa", "--entry", "e4"],
			coordinator,
		);
		expect(one.message).toBe(LONG);
		expect(one.data).toMatchObject({
			entry: { id: "e4", text: LONG, truncated: false, length: 12_340 },
		});
		await expect(
			viaSocket(
				service,
				["agent", "read", "aaaa", "--entry", "nope"],
				coordinator,
			),
		).rejects.toThrow(/項目 "nope" はありません/);
		expect(
			parseTellArguments(["agent", "read", "a", "--entry", "e1", "--full"]),
		).toMatchObject({ kind: "invalid" });
	});

	it("moves no cursor for --entry: what was read stays read, what was not stays news", async () => {
		const { service, conversation } = withLong();
		await viaSocket(service, ["agent", "read", "aaaa"], coordinator);
		// Reading an old entry whole does not make the newer ones unread...
		await viaSocket(
			service,
			["agent", "read", "aaaa", "--entry", "e2"],
			coordinator,
		);
		expect((await waitsForAny(service, coordinator)).data).toMatchObject({
			reached: false,
		});
		// ...and reading one does not mark what came after it as read.
		conversation.log = [...conversation.log, said("e6")];
		await viaSocket(
			service,
			["agent", "read", "aaaa", "--entry", "e6"],
			coordinator,
		);
		expect((await waitsForAny(service, coordinator)).data).toMatchObject({
			reached: true,
			ready: [{ since: "e5", cursor: "e6" }],
		});
	});
});

describe("no command line answers a permission prompt", () => {
	/** Every verb with a way into another agent, aimed at Claude 1's permission prompt. */
	const LINES: readonly (readonly string[])[] = [
		["agent", "answer", "aaaa", "req-2", "--option", "1"],
		["agent", "answer", "aaaa", "req-2", "--text", "allow"],
		["agent", "answer", "aaaa", "req-2", "--allow"],
		["agent", "answer", "aaaa", "req-2", "--deny"],
		["agent", "send", "aaaa", "--text", "yes, allow it"],
		["agent", "interrupt", "aaaa"],
		["agent", "read", "aaaa"],
		["agent", "requests", "aaaa"],
		["agent", "loop", "aaaa", "--text", "yes, allow it"],
		["agent", "show", "aaaa"],
		["agent", "wait", "aaaa", "--timeout", "1"],
		["agent", "wait", "--any", "--timeout", "1"],
		["agent", "wait", "--any", "aaaa", "--until", "waiting", "--timeout", "1"],
		["agent", "wait", "--all", "--timeout", "1"],
		["agent", "stop", "aaaa"],
		["agent", "restart", "aaaa"],
		["session", "list", "--workspace", "w1"],
		["agent", "resume", "c1aa-0001", "--workspace", "w1"],
		["agent", "list"],
		["command", "list"],
		["run", "next_agent"],
		["focus", "aaaa"],
		["notify", "allow req-2"],
	];

	it("through answer, run, or any of the orchestration commands", async () => {
		const { service, ports, conversation } = setup();
		ports.past.set("claude", PAST["claude"]!);
		for (const line of LINES) {
			try {
				await viaSocket(service, line, coordinator);
			} catch {
				// A refusal is what some of these are for.
			}
		}
		expect(conversation.answered).toEqual([]);
		expect(conversation.pending.map((request) => request.id)).toContain(
			"req-2",
		);
		// What the CLI refuses before anything is sent.
		expect(
			parseTellArguments(["agent", "answer", "a", "r", "--allow"]),
		).toEqual({
			kind: "invalid",
			message:
				"--allow と --deny はオプションではありません。許可の確認には選択肢の番号 (--option <n>、agent requests の番号) で答え、答えるのはマスターの答えを渡すリーダーだけです。",
		});
	});

	it("refuses every kind of request that is not a question, the person not having answered it", async () => {
		const { service, conversation } = setup();
		const subjects: PendingRequest["subject"][] = [
			permission.subject,
			{
				kind: "command",
				command: "rm -rf /",
				cwd: undefined,
				reason: undefined,
			},
			{ kind: "file-change", files: [], reason: undefined },
		] as PendingRequest["subject"][];
		for (const [index, subject] of subjects.entries()) {
			const id = `perm-${String(index)}` as RequestId;
			conversation.pending = [{ ...permission, id, subject }];
			await expect(
				viaSocket(
					service,
					["agent", "answer", "aaaa", id, "--option", "1"],
					coordinator,
				),
			).rejects.toThrow(
				/は許可の確認です。ツールを実行してよいかはマスターが決めます/,
			);
		}
		expect(conversation.answered).toEqual([]);
	});

	it("has two calls that answer anything: a question's, and a permission prompt's behind the person's own answer", () => {
		const calls = [...tellSources()].flatMap(([file, source]) =>
			[...source.matchAll(/\.answer\(/gu)].map((one) => ({
				file,
				at: one.index,
			})),
		);
		expect(calls.map((one) => one.file)).toEqual([
			"verbs/agentTalk.ts",
			"verbs/agentTalk.ts",
		]);
		const source = tellSources().get("verbs/agentTalk.ts")!;
		const permission = source.indexOf("async function answerPermission(");
		expect(permission).toBeGreaterThan(0);
		const [question, prompt] = calls.map((one) => one.at) as [number, number];
		// The question's, behind the questions-only check, outside the
		// permission path.
		const guard = source.indexOf('request.subject.kind !== "question"');
		expect(guard).toBeGreaterThan(0);
		expect(guard).toBeLessThan(question);
		expect(question < permission || question > prompt).toBe(true);
		// The permission prompt's: only the leader's, only past the person's
		// own answer to the escalation raised for it (`promptAnswered`, whose
		// rule `escalationRules.test.ts` pins).
		const body = source.slice(permission, prompt);
		expect(body).toContain('call.who() !== "leader"');
		expect(body).toContain("const answered = promptAnswered(");
		expect(body).toContain("agentId: agent.id,\n\t\trequest: request.id,");
		expect(body).toMatch(/if \(answered === undefined\)\s+throw new Refusal/u);
	});

	it("has no command-line command that answers a request", () => {
		expect(
			COMMANDS.filter((command) =>
				/answer|approv|allow|permission|deny|accept|grant/iu.test(
					`${command.id} ${command.title}`,
				),
			).map((command) => command.id),
		).toEqual([]);
	});
});

describe("callers DevHub did not start", () => {
	it("answer neither a permission prompt nor a question: nothing there shows that it is the person", async () => {
		const { service, conversation } = setup();
		for (const request of ["req-1", "req-2"])
			await expect(
				viaSocket(
					service,
					["agent", "answer", "aaaa", request, "--option", "1"],
					desktop,
				),
				request,
			).rejects.toThrow(
				/何も変えていません.*会話に出ている質問で行ってください/u,
			);
		expect(conversation.answered).toEqual([]);
	});
});

describe("a request of several questions, answered in one call", () => {
	const option = (label: string) => ({
		label,
		description: "",
		preview: undefined,
	});

	const ask = (
		id: string,
		header: string,
		labels: readonly string[],
		more: Partial<Question> = {},
	): Question =>
		aQuestion({
			id,
			header,
			text: `${header}?`,
			options: labels.map(option),
			allowsOther: true,
			...more,
		});

	const four: Question[] = [
		ask("q-db", "Database", ["Postgres", "SQLite"]),
		ask("q-lang", "Language", ["TypeScript", "Go", "Rust"], {
			multiSelect: true,
		}),
		ask("q-ci", "CI", ["GitHub Actions", "None"], { allowsOther: false }),
		ask("q-name", "Name", []),
	];

	const asking = (questions: readonly Question[]): PendingRequest =>
		aPendingRequest({
			id: "req-9" as RequestId,
			subject: { kind: "question", questions },
		});

	const answerLine = (...words: string[]) => [
		"agent",
		"answer",
		"aaaa",
		"req-9",
		...words,
	];

	it("answers two questions, each with its own --q", async () => {
		const { service, conversation } = setup();
		conversation.pending = [asking(four.slice(0, 2))];
		await viaSocket(
			service,
			answerLine(
				"--q",
				"1",
				"--option",
				"2",
				"--q",
				"Language",
				"--option",
				"1",
				"--option",
				"3",
			),
			coordinator,
		);
		expect(conversation.answered).toEqual([
			{
				request: "req-9",
				answer: {
					kind: "answers",
					values: { "q-db": "SQLite", "q-lang": ["TypeScript", "Rust"] },
					notes: {
						"q-db": "devhub CLI で Coordinator (bbbb2222-0000) が回答",
						"q-lang": "devhub CLI で Coordinator (bbbb2222-0000) が回答",
					},
				},
			},
		]);
	});

	it("answers four, with a multi-select plus Other and words for the one with no options", async () => {
		const { service, conversation } = setup();
		conversation.pending = [asking(four)];
		await viaSocket(
			service,
			answerLine(
				"--q",
				"q-db",
				"--text",
				"MySQL, as it is today",
				"--q",
				"2",
				"--option",
				"2",
				"--text",
				"Zig",
				"--q",
				"ci",
				"--option",
				"1",
				"--q",
				"4",
				"--text",
				"widget",
			),
			coordinator,
		);
		expect(conversation.answered[0]!.answer).toMatchObject({
			values: {
				"q-db": "MySQL, as it is today",
				"q-lang": ["Go", "Zig"],
				"q-ci": "GitHub Actions",
				"q-name": "widget",
			},
		});
	});

	it("leaves a question no --q names unanswered, and says so", async () => {
		const { service, conversation } = setup();
		conversation.pending = [asking(four)];
		const said = await viaSocket(
			service,
			answerLine("--q", "1", "--option", "1", "--q", "2", "--option", "1"),
			coordinator,
		);
		expect(said.message).toContain(
			'質問 3 ("CI"), 質問 4 ("Name") には答えていません。',
		);
		const { answer } = conversation.answered[0]!;
		expect(answer.kind === "answers" && Object.keys(answer.values)).toEqual([
			"q-db",
			"q-lang",
		]);
	});

	it("names the question that cannot take words, and the one of a single answer, and sends nothing", async () => {
		const { service, conversation } = setup();
		conversation.pending = [asking(four)];
		await expect(
			viaSocket(
				service,
				answerLine(
					"--q",
					"1",
					"--option",
					"1",
					"--q",
					"2",
					"--option",
					"1",
					"--q",
					"3",
					"--text",
					"Jenkins",
					"--q",
					"4",
					"--text",
					"w",
				),
				coordinator,
			),
		).rejects.toThrow(
			'質問 3 ("CI") は選択肢から選ぶもので、自由な文は使えません。',
		);
		await expect(
			viaSocket(
				service,
				answerLine(
					"--q",
					"1",
					"--option",
					"1",
					"--option",
					"2",
					"--q",
					"2",
					"--option",
					"1",
					"--q",
					"3",
					"--option",
					"1",
					"--q",
					"4",
					"--text",
					"w",
				),
				coordinator,
			),
		).rejects.toThrow('質問 1 ("Database") の答えは 1 つです');
		await expect(
			viaSocket(service, answerLine("--q", "7", "--option", "1"), coordinator),
		).rejects.toThrow(/--q 7 はこの依頼の質問ではありません/u);
		expect(conversation.answered).toEqual([]);
		expect(
			parseTellArguments(
				answerLine("--option", "1", "--q", "1", "--option", "1"),
			),
		).toEqual({
			kind: "invalid",
			message:
				"--q を使うときは、--option と --text をそれぞれの質問の --q の後に置いてください。",
		});
		expect(parseTellArguments(answerLine("--q", "1"))).toEqual({
			kind: "invalid",
			message: "--q 1 の後に --option <n> か --text <t> を付けてください。",
		});
	});

	it("lists each question with what --q takes, its options and whether it takes several", async () => {
		const { service, conversation } = setup();
		conversation.pending = [asking(four.slice(0, 3)), permission];
		const listed = await viaSocket(
			service,
			["agent", "requests", "aaaa"],
			coordinator,
		);
		expect(listed.message).toBe(
			[
				"req-9  質問 (3 件、1 回でまとめて答える。--q のない質問は未回答として伝わる)",
				"  --q 1  Database: Database?  [答えは 1 つ、または --text]",
				"    1. Postgres",
				"    2. SQLite",
				"  --q 2  Language: Language?  [multiSelect: --option を複数、または --text]",
				"    1. TypeScript",
				"    2. Go",
				"    3. Rust",
				"  --q 3  CI: CI?  [答えは 1 つ]",
				"    1. GitHub Actions",
				"    2. None",
				"  answer: agent answer <a> req-9 --q 1 --option <n> --q 2 --option <n> --q 3 --option <n>",
				"",
				"req-2  許可の確認: Bash: rm -rf build",
				"  choices: 1. Allow",
				"  (マスターが答えるもの: そのエスカレーションに答えがあれば、リーダーが --option <n> で渡します)",
			].join("\n"),
		);
		const data = listed.data as {
			requests: {
				questions?: { index: number; id: string; multiSelect: boolean }[];
			}[];
		};
		expect(
			data.requests[0]!.questions!.map((one) => [
				one.index,
				one.id,
				one.multiSelect,
			]),
		).toEqual([
			[1, "q-db", false],
			[2, "q-lang", true],
			[3, "q-ci", false],
		]);
	});

	it("still answers the single-question form, and never a permission prompt", async () => {
		const { service, conversation } = setup();
		await viaSocket(
			service,
			["agent", "answer", "aaaa", "req-1", "--option", "1"],
			coordinator,
		);
		expect(conversation.answered).toHaveLength(1);
		await expect(
			viaSocket(
				service,
				["agent", "answer", "aaaa", "req-2", "--q", "1", "--option", "1"],
				coordinator,
			),
		).rejects.toThrow(
			/は許可の確認です。ツールを実行してよいかはマスターが決めます/u,
		);
		expect(conversation.answered).toHaveLength(1);
	});
});
