import { loopTurn, nextMoment } from "../../model/waiting.testKit.js";
import { requestId } from "../../model/conversation.js";
import type { AgentId } from "../../model/ids.js";
import { aRequestChoice, aQuestion } from "../../model/conversation.testKit.js";
import { escalationsShown } from "./boardWire.testKit.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { taskId } from "../../model/orchestrationIds.js";
import { stateWhy } from "../../model/taskState.js";
import { tasksIn } from "../../ipc/orchestratorBoard.testKit.js";
import { charterFor } from "./orchestratorCharter.js";
import { describe, expect, it } from "vitest";
import type {
	PermissionAsk,
	QuestionAsk,
} from "../../model/conversationReadings.js";
import { TaskStore } from "./taskStore.js";
import {
	tasksFromJson,
	tasksJson,
} from "../../model/tasksStorage/current/file.js";
import { CONDITION_GONE_NOTE } from "../../model/forMaster.js";
import { escalationState, isPending } from "../../model/escalations.js";
import {
	BROWSER_DECLINE,
	CREDENTIAL_DECLINE,
} from "../../model/escalationKinds.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import { Refusal } from "../../model/refusal.js";
import {
	observeAll,
	followed,
	noticesOf,
	readBack,
	filed,
	ORCH,
	WORKER,
	OTHER,
	world,
	REC,
	BODY,
	type WorldAgent,
	type CredentialAsked,
} from "./orchestratorWorld.testKit.js";

describe("a managed agent's permission prompt (docs/orchestrator.md, 「Escalations」)", () => {
	const ASK = {
		request: requestId("r1"),
		what: "コマンド (`/w` で):\n\n```sh\nrm -rf build\n```",
		choices: [
			aRequestChoice({ id: "allow", label: "Allow once", tone: "allow" }),
			aRequestChoice({ id: "always", label: "Always allow", tone: "allow" }),
			{ id: "deny", label: "Deny", tone: "deny", takesText: true },
		],
	} as const satisfies PermissionAsk;
	const setup = (
		answerPermission: OrchestratorServicePorts["answerPermission"] = () =>
			Promise.resolve(true),
	) => {
		/** What the CLI was given. */
		const passed: unknown[] = [];
		const run = world({
			ports: {
				answerPermission: (...given) => {
					passed.push(given);
					return answerPermission(...given);
				},
			},
		});
		const task = run.service.tasks.newTask({ title: "ビルドを掃除" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		const ask = (
			value: PermissionAsk | undefined,
			status: AgentStatus = "waiting",
		) => {
			const agent = run.agents.find((one) => one.id === WORKER) as {
				permission?: unknown;
			};
			if (value === undefined) delete agent.permission;
			else agent.permission = value;
			run.status(WORKER, status);
		};
		// What the board shows of it: DevHub's open escalation on the prompt.
		const raised = () =>
			escalationsShown(run.service).filter(
				(one) =>
					one.state === "open" &&
					one.subject?.startsWith("permission ") === true,
			);
		return { run, task, ask, raised, passed };
	};

	it("is one escalation on the board per prompt (DevHub's, observed), with the CLI's choices; the loop skips the task meanwhile", async () => {
		const { run, task, ask, raised } = setup();
		ask(ASK);
		run.later(61_000);
		await loopTurn();
		run.service.observe();
		expect(raised()).toHaveLength(1);
		expect(raised()[0]).toMatchObject({
			origin: "devhub",
			taskId: task.id,
			agentId: WORKER,
			kind: "question",
			subject: `permission agent=${WORKER} request=r1`,
			question: { options: ["Allow once", "Always allow", "Deny"] },
			recommendation: { option: "Deny" },
		});
		expect(raised()[0]!.question.markdown).toContain("rm -rf build");
		expect(filed(run.service, task.id)).toBe("answer");
		expect(run.sent.join("\n")).not.toContain(
			`%${String(task.id)}「${task.title}」`,
		);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		// Leaders never answer it, nor take it back.
		await expect(
			run.service.answers.answerFor(raised()[0]!.id, "Allow once", {
				agentId: ORCH,
				reason: "r",
			}),
		).rejects.toThrow(/答えるのはマスターだけです/u);
		expect(() =>
			run.service.escalations.withdraw(raised()[0]!.id, undefined, {
				who: "leader",
			}),
		).toThrow(/は DevHub が見たことから上げたもの/u);
	});

	it("is 回答待ち on the board even with words queued behind the prompt: the member waits on the person, it is not working (F21)", async () => {
		const { run, task, ask, raised } = setup();
		await nextMoment();
		const agent = run.agents.find((one) => one.id === WORKER) as {
			sending?: boolean;
		};
		agent.sending = true;
		ask(ASK);
		await nextMoment();
		expect(raised()).toHaveLength(1);
		expect(filed(run.service, task.id)).toBe("answer");
		expect(
			tasksIn(run.service.board.wire(), "answer").map((one) => one.id),
		).toContain(task.id);
	});

	it("(control) a member waiting on something else goes to the leader as before", async () => {
		const { run, task, ask, raised } = setup();
		await nextMoment();
		ask(undefined);
		await nextMoment();
		run.later(61_000);
		await loopTurn();
		run.service.observe();
		await nextMoment();
		expect(raised()).toEqual([]);
		expect(run.sent.join("\n")).toContain(
			`%${String(task.id)}「${task.title}」`,
		);
	});

	it("a button goes to the CLI at once, in every mode: no leader turn; the main leader is told, with nothing to do; not asked again while the prompt still shows", async () => {
		const { run, task, ask, raised, passed } = setup();
		ask(ASK);
		run.service.modes.setMode("off");
		const id = raised()[0]!.id;
		await run.service.answers.give(id, "Always allow", "Always allow");
		expect(passed).toEqual([
			[WORKER, "r1", { kind: "choice", choiceId: "always", text: undefined }],
		]);
		expect(
			escalationsShown(run.service).find((one) => one.id === id),
		).toMatchObject({ state: "answered", answer: { option: "Always allow" } });
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
		expect(run.of("person.answered")).toEqual([]);
		const told = run.sent.filter((one) => one.includes(`!${String(id)}`));
		expect(told).toHaveLength(1);
		expect(told[0]).toContain("渡す必要はありません");
		// The roster still shows it until the CLI's own record says otherwise.
		await loopTurn();
		run.later(61_000);
		expect(raised()).toEqual([]);
		// The next prompt is asked as ever.
		ask({ ...ASK, request: requestId("r2") });
		run.service.observe();
		expect(raised()).toHaveLength(1);
	});

	it("words beside a button go with a choice that takes them, else to a leader turn, which is told the choice was given", async () => {
		const { run, task, ask, raised, passed } = setup();
		ask(ASK);
		await run.service.answers.give(raised()[0]!.id, "build は残して", "Deny");
		expect(passed).toEqual([
			[
				WORKER,
				"r1",
				{ kind: "choice", choiceId: "deny", text: "build は残して" },
			],
		]);
		expect(run.store.task(task.id)?.escalationAnswers).toBeUndefined();
		ask({ ...ASK, request: requestId("r2") });
		run.service.observe();
		const id = raised()[0]!.id;
		await run.service.answers.give(id, "次は聞かなくてよい", "Allow once");
		expect(passed[1]).toEqual([
			WORKER,
			"r2",
			{ kind: "choice", choiceId: "allow", text: undefined },
		]);
		expect(run.store.task(task.id)?.escalationAnswers).toMatchObject([
			{ escalation: id, passed: "Allow once" },
		]);
		expect(run.sent.join("\n")).toContain("もう「Allow once」を CLI に渡して");
	});

	it("answered in words alone: the leader's to read, nothing goes to the CLI", async () => {
		const { run, task, ask, raised, passed } = setup();
		ask(ASK);
		const id = raised()[0]!.id;
		await run.service.answers.give(id, "build は消さないで");
		expect(raised()).toEqual([]);
		expect(passed).toEqual([]);
		expect(run.store.task(task.id)?.escalationAnswers).toMatchObject([
			{ escalation: id },
		]);
		expect(run.of("person.answered")).toHaveLength(1);
	});

	it("an answer that does not reach the CLI is asked for again, saying why", async () => {
		const { run, ask, raised } = setup(() =>
			Promise.reject(new Refusal("no conversation", "会話を読めません。")),
		);
		ask(ASK);
		const id = raised()[0]!.id;
		await run.service.answers.give(id, "Allow once", "Allow once");
		await loopTurn();
		run.service.observe();
		expect(raised()).toHaveLength(1);
		expect(raised()[0]!.id).not.toBe(id);
		expect(raised()[0]!.question.markdown).toContain(
			"前の答え「Allow once」は、エージェントに渡せませんでした: 会話を読めません。",
		);
		expect(run.logs.join("\n")).toContain("asked again");
	});

	it("is withdrawn when its agent is gone: the prompt it stood for reads gone with it (principle 1, level)", async () => {
		const { run, ask, raised } = setup();
		ask(ASK);
		const id = raised()[0]!.id;
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		run.service.observe();
		expect(raised()).toEqual([]);
		expect(run.service.escalations.byId(id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
	});

	it("is withdrawn once its prompt reads gone: answered in the conversation, the member running on or stopped", async () => {
		const { run, ask, raised } = setup();
		ask(ASK);
		const id = raised()[0]!.id;
		// Answered in the conversation: the prompt is gone, the agent works on.
		ask(undefined, "working");
		run.service.observe();
		expect(raised()).toEqual([]);
		expect(
			escalationsShown(run.service).find((one) => one.id === id)?.state,
		).toBe("withdrawn");
		// The turn interrupted while a later prompt waited: the prompt is
		// gone, and what stood for it with it.
		ask({ ...ASK, request: requestId("r3") });
		run.service.observe();
		expect(raised()).toHaveLength(1);
		const later = raised()[0]!.id;
		ask(undefined, "idle");
		run.service.observe();
		expect(raised()).toEqual([]);
		expect(run.service.escalations.byId(later)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
	});

	it("leaves an agent on no task alone", () => {
		const run = world();
		const agent = run.agents.find((one) => one.id === OTHER) as {
			permission?: unknown;
		};
		agent.permission = ASK;
		run.status(OTHER, "waiting");
		expect(
			escalationsShown(run.service).filter(
				(one) => one.subject?.startsWith("permission ") === true,
			),
		).toEqual([]);
	});

	it("takes the task's slot before the leader's report: the member stopped on it, the prompt is shown on the task and the report stays a draft; across a restart (not cleared before the sessions are read) neither moves", async () => {
		const { run, task, ask, raised } = setup();
		const report = run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "進めてよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		// The member runs: the leader's report is its task's draft.
		run.service.observe();
		expect(escalationState(run.service.escalations.byId(report.id)!)).toBe(
			"draft",
		);
		// The member stops on the prompt: the prompt is raised first, on
		// the task; the report waits for the slot (its raiser stopped).
		ask(ASK);
		run.service.observe();
		expect(raised().map((one) => one.taskId)).toEqual([task.id]);
		const prompt = raised()[0]!.id;
		expect(escalationState(run.service.escalations.byId(report.id)!)).toBe(
			"draft",
		);
		const next = run.service.escalations.nextEscalationId();
		// Read back by a restart: the agent outlived DevHub, but its prompt
		// does not show before the open agents' sessions are read. The
		// prompt's escalation stands meanwhile, and once the prompt shows
		// nothing is raised again (it stands for its condition).
		let read = false;
		const again = world({
			store: readBack(run),
			start: run.clock.now(),
			worker: { status: "waiting" },
			sessionsRead: () => read,
		});
		again.service.observe();
		const shownOn = (service: typeof run.service) =>
			escalationsShown(service)
				.filter((one) => one.taskId === task.id && one.state === "open")
				.map((one) => one.id);
		expect(shownOn(again.service)).toEqual([prompt]);
		read = true;
		const worker = again.agents.find((one) => one.id === WORKER) as {
			permission?: PermissionAsk;
			notRead?: true;
		};
		// The sessions are read before the member's own conversation is.
		worker.notRead = true;
		again.service.observe();
		expect(shownOn(again.service)).toEqual([prompt]);
		delete worker.notRead;
		worker.permission = ASK;
		again.service.observe();
		expect(shownOn(again.service)).toEqual([prompt]);
		expect(again.service.escalations.nextEscalationId()).toBe(next);
		expect(escalationState(again.service.escalations.byId(report.id)!)).toBe(
			"draft",
		);
		// Read, and the prompt gone with the member stopped: what stood for
		// it goes (principle 1), and the slot is free for the report.
		delete worker.permission;
		again.service.observe();
		expect(again.service.escalations.byId(prompt)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
		expect(shownOn(again.service)).not.toContain(prompt);
		await loopTurn();
	});
});

/** The CLI does not take the decline: the question is left to its own route. */
const undeclinable = {
	ports: {
		declineQuestion: () => Promise.reject(new Error("no such request")),
	},
};

describe("a member's question (docs/orchestrator.md, 「Escalations」)", () => {
	const ASK: QuestionAsk = {
		request: requestId("q1"),
		questions: [
			aQuestion({
				id: "方式",
				header: "方式",
				options: [
					{ label: "一括", description: "一度に", preview: undefined },
					{ label: "段階", description: "少しずつ", preview: undefined },
				],
				allowsOther: true,
			}),
		],
	};
	const setup = () => {
		const run = world(undeclinable);
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		const ask = (
			value: QuestionAsk | undefined,
			status: AgentStatus = "waiting",
		) => {
			const agent = run.agents.find((one) => one.id === WORKER) as {
				question?: unknown;
			};
			if (value === undefined) delete agent.question;
			else agent.question = value;
			run.status(WORKER, status);
		};
		const lines = () =>
			run.sent.filter((one) => one.includes("[member.question]"));
		// On the board: DevHub's open escalation on it.
		const board = () =>
			escalationsShown(run.service).filter(
				(one) =>
					one.state === "open" && one.subject?.startsWith("question ") === true,
			);
		return { run, task, ask, lines, board };
	};

	// It waited there, shown at work, with
	// nobody at its window.
	it("is declined at once with the escalation to raise instead, where DevHub can decline it: never to the leader, nothing on the board", async () => {
		const declined: { agentId: AgentId; request: string; words: string }[] = [];
		const run = world({
			ports: {
				declineQuestion: async (agentId, request, words) => {
					declined.push({ agentId, request, words });
					delete (
						run.agents.find((one) => one.id === agentId) as {
							question?: unknown;
						}
					).question;
					return true;
				},
			},
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		const agent = run.agents.find((one) => one.id === WORKER) as {
			question?: unknown;
		};
		agent.question = ASK;
		run.status(WORKER, "waiting");
		run.service.observe();
		await loopTurn();
		expect(declined).toEqual([
			{
				agentId: WORKER,
				request: "q1",
				words: expect.stringContaining(
					`escalation new --task ${String(task.id)} --title`,
				) as unknown as string,
			},
		]);
		run.later(61_000);
		run.service.observe();
		expect(run.sent.join("\n")).not.toContain("[member.question]");
		expect(
			escalationsShown(run.service).filter(
				(one) => one.subject?.startsWith("question ") === true,
			),
		).toEqual([]);
	});

	it("goes to the leader where DevHub could not decline it, tried once: never left with nobody told", async () => {
		let tried = 0;
		const run = world({
			ports: {
				declineQuestion: () => {
					tried += 1;
					return Promise.reject(new Error("the CLI is gone"));
				},
			},
		});
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		(
			run.agents.find((one) => one.id === WORKER) as { question?: unknown }
		).question = ASK;
		run.status(WORKER, "waiting");
		await loopTurn();
		run.later(61_000);
		run.later(61_000);
		expect(tried).toBe(1);
		expect(
			run.sent.filter((one) => one.includes("[member.question]")),
		).toHaveLength(1);
	});

	it("goes to the leader with its options and how to answer; the loop leaves the task alone", async () => {
		const { run, task, ask, lines, board } = setup();
		await nextMoment();
		ask(ASK);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(lines()).toHaveLength(1);
		expect(lines()[0]).toContain("1. 一括");
		expect(lines()[0]).toContain(`devhub --tell agent answer ${WORKER} q1`);
		// Forwarding it is the charter's (5), not restated in the line.
		expect(lines()[0]).not.toContain("agent forward");
		expect(charterFor("fork", "devhub")).toContain(
			"devhub --tell agent forward <agent> <request>",
		);
		expect(board()).toEqual([]);
		expect(run.to.filter((one) => one.agent === WORKER)).toEqual([]);
		// Never a permission prompt.
		expect(
			escalationsShown(run.service).filter(
				(one) =>
					one.state === "open" &&
					one.subject?.startsWith("permission ") === true,
			),
		).toEqual([]);
		expect(task.id).toBeGreaterThan(0);
	});

	it("is sent to the leader once; that turn ending without an answer, it goes onto the board (the master's rung), never sent again", async () => {
		const { run, ask, lines, board } = setup();
		await nextMoment();
		ask(ASK);
		await nextMoment();
		expect(lines()).toHaveLength(1);
		run.status(ORCH, "working");
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		expect(lines()).toHaveLength(1);
		expect(board()).toHaveLength(1);
		expect(board()[0]).toMatchObject({
			origin: "devhub",
			kind: "question",
			agentId: WORKER,
			question: { options: ["一括", "段階"] },
		});
		// Why it came to the board is DevHub's routing: logged, not said.
		expect(board()[0]!.question.markdown).not.toContain("答えがなかった");
		expect(board()[0]!.question.markdown).toContain("の質問です");
		expect(run.logs.join("\n")).toContain(
			"the leader's turn did not answer it: forwarded to the board",
		);
		run.status(ORCH, "working");
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(lines()).toHaveLength(1);
		expect(board()).toHaveLength(1);
	});

	it("counts its send to the leader on its task: a restart of DevHub gives no second, it stays on the board", async () => {
		const { run, ask, lines } = setup();
		await nextMoment();
		ask(ASK);
		await nextMoment();
		expect(lines()).toHaveLength(1);
		// The leader's turn on it ends: counted, before the restart (one the
		// restart cuts short is not, and goes again).
		run.status(ORCH, "working");
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		// DevHub restarts, the member still asking: the rung is the task's.
		const again = world({
			...undeclinable,
			store: run.store,
			worker: { status: "waiting", question: ASK },
		});
		await nextMoment();
		again.later(61_000);
		await nextMoment();
		expect(
			again.to.filter(
				(one) => one.agent === ORCH && one.text.includes("[member.question]"),
			),
		).toEqual([]);
		expect(
			escalationsShown(again.service).filter(
				(one) =>
					one.state === "open" && one.subject?.startsWith("question ") === true,
			),
		).toHaveLength(1);
		// Forwarded once its turn was over, before the restart; the restart
		// forwards nothing again.
		expect(run.logs.join("\n")).toContain("forwarded to the board");
		expect(again.logs.join("\n")).not.toContain("forwarded to the board");
	});

	it("on the board, it stands while the question does: one number, which no pass, restart, age nor re-check changes", async () => {
		const { run, ask, board } = setup();
		await nextMoment();
		const listed = [...run.agents];
		run.agents.splice(
			0,
			run.agents.length,
			...listed.filter((one) => one.id !== ORCH),
		);
		ask(ASK);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		const ids = board().map((one) => one.id);
		expect(ids).toHaveLength(1);
		for (const _ of [1, 2, 3]) {
			run.later(10 * 60_000);
			await nextMoment();
		}
		expect(board().map((one) => one.id)).toEqual(ids);
		const again = world({
			...undeclinable,
			store: readBack(run),
			start: run.clock.now(),
			worker: { status: "waiting", question: ASK },
		});
		await nextMoment();
		again.agents.splice(
			0,
			again.agents.length,
			...again.agents.filter((one) => one.id !== ORCH),
		);
		again.later(61_000);
		await nextMoment();
		const open = () =>
			escalationsShown(again.service)
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("question ") === true,
				)
				.map((one) => one.id);
		expect(open()).toEqual(ids);
		// It stands for the question, read every pass: hours on and the
		// person's re-check leave it under its number.
		again.later(3 * 60 * 60_000);
		await nextMoment();
		again.later(61_000);
		await nextMoment();
		expect(again.service.escalations.recheck().withdrawn).toEqual([]);
		expect(open()).toEqual(ids);
	});

	it("restarted in the leader's turn on it: that turn is not counted, so it goes again, then the board once that turn is over", async () => {
		const { run, ask, lines } = setup();
		await nextMoment();
		ask(ASK);
		await nextMoment();
		expect(lines()).toHaveLength(1);
		run.status(ORCH, "working");
		await nextMoment();
		// DevHub restarts while the leader is in its turn on the question:
		// that turn went with the old DevHub before it ended, uncounted.
		const again = world({
			...undeclinable,
			store: run.store,
			worker: { status: "waiting", question: ASK },
		});
		await nextMoment();
		// Said again as it starts (`to` keeps what the start sent).
		const told = () =>
			again.to
				.filter((one) => one.agent === ORCH)
				.map((one) => one.text)
				.filter((one) => one.includes("[member.question]"));
		expect(told()).toHaveLength(1);
		const board = () =>
			escalationsShown(again.service).filter(
				(one) =>
					one.state === "open" && one.subject?.startsWith("question ") === true,
			);
		expect(board()).toEqual([]);
		// Its turn over unanswered: the board, never a second send.
		again.status(ORCH, "working");
		await nextMoment();
		again.status(ORCH, "idle");
		await nextMoment();
		again.later(61_000);
		await nextMoment();
		expect(told()).toHaveLength(1);
		expect(board()).toHaveLength(1);
	});

	it("asked by a managed agent on no task, it is DevHub's escalation about the agent, on a tracking task of its own, raised once; withdrawn once the question reads gone (principle 1), and its tracking task with it", async () => {
		const run = world({ managed: true, ...undeclinable });
		const agent = run.agents.find((one) => one.id === WORKER) as {
			question?: unknown;
		};
		agent.question = ASK;
		run.status(WORKER, "waiting");
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		const said = run.logs.filter((one) => one.includes("question_untasked"));
		expect(said).toHaveLength(1);
		const raised = () =>
			escalationsShown(run.service).filter(
				(one) =>
					one.state === "open" &&
					one.subject?.startsWith("question_untasked ") === true,
			);
		const [row] = raised();
		expect(row).toMatchObject({ origin: "devhub", agentId: WORKER });
		expect(run.store.task(row!.taskId)).toMatchObject({
			tracking: true,
			title: expect.stringContaining("がタスクなしで質問して待っている を追跡"),
		});
		expect(run.sent.filter((one) => one.includes("[member.question]"))).toEqual(
			[],
		);
		// The same question: the same escalation. The question gone: what
		// stood for it goes.
		run.later(61_000);
		await nextMoment();
		expect(raised()).toEqual([row]);
		delete agent.question;
		run.later(61_000);
		await nextMoment();
		expect(raised()).toEqual([]);
		expect(run.service.escalations.byId(row!.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
		// Its tracking task went with it.
		await nextMoment();
		expect(run.service.taskFinished(row!.taskId)).toBe(true);
	});

	it("asked by a managed agent on no task, keeps its number across a restart: not cleared before the sessions are read", async () => {
		const run = world({ managed: true, ...undeclinable });
		const agent = run.agents.find((one) => one.id === WORKER) as {
			question?: unknown;
		};
		agent.question = ASK;
		run.status(WORKER, "waiting");
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		const raised = (on: ReturnType<typeof world>) =>
			escalationsShown(on.service)
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("question_untasked ") === true,
				)
				.map((one) => one.id);
		const [id] = raised(run);
		expect(id).toBeDefined();
		let read = false;
		const again = world({
			...undeclinable,
			store: readBack(run),
			start: run.clock.now(),
			managed: true,
			worker: { status: "waiting" },
			sessionsRead: () => read,
		});
		await nextMoment();
		again.later(61_000);
		await nextMoment();
		expect(raised(again)).toEqual([id]);
		read = true;
		(
			again.agents.find((one) => one.id === WORKER) as {
				question?: unknown;
			}
		).question = ASK;
		again.later(61_000);
		await nextMoment();
		expect(raised(again)).toEqual([id]);
		expect(
			again.logs.filter((one) => one.includes("question_untasked")),
		).toEqual([]);
		// Read, and the question gone: what stood for it goes, under its
		// number.
		delete (
			again.agents.find((one) => one.id === WORKER) as {
				question?: unknown;
			}
		).question;
		again.later(61_000);
		await nextMoment();
		expect(raised(again)).toEqual([]);
		expect(again.service.escalations.byId(id!)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
	});

	it("waits for a leader assigned and not listed yet (a restart, a new leader): none goes onto the board meanwhile", async () => {
		const { run, ask, lines } = setup();
		await nextMoment();
		ask(ASK);
		await nextMoment();
		expect(lines()).toHaveLength(1);
		// DevHub restarts in its turn on it, the leader not up yet.
		const again = world({
			...undeclinable,
			store: run.store,
			leaderUnlisted: true,
			worker: { status: "waiting", question: ASK },
		});
		await nextMoment();
		again.later(61_000);
		await nextMoment();
		again.later(61_000);
		await nextMoment();
		const board = () =>
			escalationsShown(again.service).filter(
				(one) =>
					one.state === "open" && one.subject?.startsWith("question ") === true,
			);
		expect(board()).toEqual([]);
		// Up: the question goes to it.
		again.agents.unshift({
			id: ORCH,
			name: "orchestrator",
			workspaceId: aWorkspaceId("w"),
			status: "idle",
			close: "idle",
			presentation: "gui",
		});
		again.later(1_000);
		await nextMoment();
		const told = again.sent.filter((one) => one.includes("[member.question]"));
		expect(told).toHaveLength(1);
		// As the first time: the turn the restart cut short is not counted.
		expect(told[0]).not.toContain("2 回目");
		expect(board()).toEqual([]);
	});

	it("waits for a new leader assigned while it is not listed yet: not the board's", async () => {
		const { run, ask, lines, board } = setup();
		await nextMoment();
		run.service.leaderTurns.assign(anAgentId("orch-new"));
		await nextMoment();
		ask(ASK);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(lines()).toEqual([]);
		expect(board()).toEqual([]);
		run.agents.unshift({
			id: anAgentId("orch-new"),
			name: "orchestrator",
			workspaceId: aWorkspaceId("w"),
			status: "idle",
			close: "idle",
			presentation: "gui",
		});
		run.later(1_000);
		await nextMoment();
		expect(lines()).toHaveLength(1);
		expect(board()).toEqual([]);
	});

	it("goes onto the board at once with no leader running to take it, saying so", async () => {
		const { run, ask, lines, board } = setup();
		await nextMoment();
		const listed = [...run.agents];
		run.agents.splice(
			0,
			run.agents.length,
			...listed.filter((one) => one.id !== ORCH),
		);
		ask(ASK);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(lines()).toEqual([]);
		expect(board()).toHaveLength(1);
		expect(board()[0]!.question.markdown).not.toContain("リーダー");
		expect(run.logs.join("\n")).toContain(
			"no leader running: forwarded to the board",
		);
	});

	it("goes to a leader turn about its task before anything else for the task: an event for the member waits for that turn", async () => {
		const { run, ask, lines } = setup();
		await nextMoment();
		ask(ASK);
		await nextMoment();
		expect(lines()).toHaveLength(1);
		expect(lines()[0]).toContain("%1");
		// The member's event (nothing moved since its turn) stands.
		run.later(61_000);
		await nextMoment();
		const told = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("作業が止まっています"),
			);
		// The leader's turn on the question is the task's leader work: the
		// event does not go into the member's open question meanwhile.
		expect(told()).toEqual([]);
		// Answered in the conversation, the leader's turn over: it goes.
		ask(undefined, "idle");
		await nextMoment();
		run.status(ORCH, "working");
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(told()).toHaveLength(1);
	});

	it("stays the router's until its turn on it ends: not while it idles before the turn; a router gone ends it, and the board has it", async () => {
		const { run, ask, lines, board } = setup();
		await nextMoment();
		const listed = [...run.agents];
		const router = (shown: boolean) => {
			run.agents.splice(
				0,
				run.agents.length,
				...listed.filter((one) => shown || one.id !== ORCH),
			);
		};
		ask(ASK);
		await nextMoment();
		expect(lines()).toHaveLength(1);
		// Idle, its turn on the question not begun: still its own.
		run.later(1_000);
		await nextMoment();
		run.later(1_000);
		await nextMoment();
		expect(lines()).toHaveLength(1);
		// The router gone (stopped) during the turn: the turn is over, the
		// question undecided, and no leader runs to take it: the board's.
		router(false);
		run.later(1_000);
		await nextMoment();
		expect(board()).toHaveLength(1);
		router(true);
		run.later(1_000);
		await nextMoment();
		expect(lines()).toHaveLength(1);
	});

	it("answered by the leader (gone from the member), it is never sent again", async () => {
		const { run, ask, lines, board } = setup();
		await nextMoment();
		ask(ASK);
		await nextMoment();
		ask(undefined, "working");
		await nextMoment();
		run.status(ORCH, "working");
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		expect(lines()).toHaveLength(1);
		expect(board()).toEqual([]);
	});

	it.each(["no leader running", "the leader's turns ran out"])(
		"answered on the board while its CLI still shows it (%s): not raised again, nor given to the leader as a question again; the answer is the leader's to give the CLI",
		async (how) => {
			const { run, ask, lines, board } = setup();
			await nextMoment();
			if (how === "no leader running") {
				const listed = [...run.agents];
				run.agents.splice(
					0,
					run.agents.length,
					...listed.filter((one) => one.id !== ORCH),
				);
				ask(ASK);
				await nextMoment();
				run.later(61_000);
				await nextMoment();
			} else {
				ask(ASK);
				await nextMoment();
				for (const _ of [1, 2]) {
					run.status(ORCH, "working");
					await nextMoment();
					run.status(ORCH, "idle");
					await nextMoment();
				}
				run.later(61_000);
				await nextMoment();
			}
			const [asked] = board();
			expect(asked).toBeDefined();
			const sent = lines().length;
			await run.service.answers.give(asked!.id, "段階", "段階");
			await nextMoment();
			// The CLI has not taken the answer yet: its question still reads.
			run.later(61_000);
			await nextMoment();
			run.later(61_000);
			await nextMoment();
			expect(board()).toEqual([]);
			expect(lines()).toHaveLength(sent);
			// Not into the CLI: a leader turn about the task takes the answer
			// (agent answer).
			expect(run.service.escalations.byId(asked!.id)?.answer?.option).toBe(
				"段階",
			);
			// Taken: gone, and its notice with it.
			ask(undefined, "working");
			await nextMoment();
			run.later(1_000);
			await nextMoment();
			expect(
				noticesOf(run, taskId(1)).filter((one) => one.kind === "question"),
			).toEqual([]);
		},
	);

	it("forwarded by the leader, the master's answer on the board goes to a leader turn about the task (which answers the CLI), never into the CLI", async () => {
		const { run, ask, board } = setup();
		ask(ASK);
		const forwarded = run.service.cliAsks.forwardQuestion(
			WORKER,
			"q1",
			"方針はマスター",
		);
		expect(forwarded.question.options).toEqual(["一括", "段階"]);
		await expect(
			run.service.answers.answerFor(forwarded.id, "段階", {
				agentId: ORCH,
				reason: "r",
			}),
		).rejects.toThrow(/答えるのはマスターだけです/u);
		await run.service.answers.give(forwarded.id, "段階", "段階");
		expect(board()).toEqual([]);
		expect(run.service.escalations.byId(forwarded.id)?.answer?.option).toBe(
			"段階",
		);
		expect(
			run.store
				.task(forwarded.taskId!)
				?.escalationAnswers?.map((one) => one.escalation),
		).toEqual([forwarded.id]);
		// Words: the same way.
		run.routerDone();
		ask({ ...ASK, request: requestId("q2") });
		const again = run.service.cliAsks.forwardQuestion(WORKER, "q2", undefined);
		await run.service.answers.give(again.id, "半分ずつ");
		expect(run.service.escalations.byId(again.id)?.answer?.markdown).toBe(
			"半分ずつ",
		);
	});

	it("is not forwarded by the leader while a trouble stands on its task: refused, saying so (a trouble is stronger than an escalation; never both)", () => {
		const { run, task, ask, board } = setup();
		ask(ASK);
		const trouble = run.service.troubles.fileTrouble({
			taskId: task.id,
			blocking: true,
			title: "壊れた",
			markdown: "壊れた",
			origin: "leader",
		});
		expect(() =>
			run.service.cliAsks.forwardQuestion(WORKER, "q1", undefined),
		).toThrow(
			`%${String(task.id)} には開いている困りごと (trouble ${String(trouble.id)})があります`,
		);
		expect(board()).toEqual([]);
	});

	it("forwarded, keeps its number across a restart: not cleared before the sessions are read", () => {
		const { run, ask } = setup();
		ask(ASK);
		const forwarded = run.service.cliAsks.forwardQuestion(
			WORKER,
			"q1",
			undefined,
		);
		let read = false;
		const again = world({
			...undeclinable,
			store: readBack(run),
			start: run.clock.now(),
			worker: { status: "waiting" },
			sessionsRead: () => read,
		});
		const questions = () =>
			escalationsShown(again.service)
				.filter(
					(one) =>
						one.state === "open" &&
						one.subject?.startsWith("question ") === true,
				)
				.map((one) => one.id);
		again.service.observe();
		expect(questions()).toEqual([forwarded.id]);
		read = true;
		const worker = again.agents.find((one) => one.id === WORKER) as {
			question?: QuestionAsk;
		};
		worker.question = ASK;
		again.service.observe();
		expect(questions()).toEqual([forwarded.id]);
		expect(again.service.escalations.nextEscalationId()).toBe(forwarded.id + 1);
		// Read, and the question gone with the member stopped: what stood
		// for it goes.
		delete worker.question;
		again.service.observe();
		expect(questions()).toEqual([]);
		expect(again.service.escalations.byId(forwarded.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
	});

	it("on the board, withdrawn once the question reads gone, the member stopped or running (principle 1); a question still asked stands while the member is stopped", () => {
		const { run, ask, board } = setup();
		ask(ASK);
		const forwarded = run.service.cliAsks.forwardQuestion(
			WORKER,
			"q1",
			undefined,
		);
		expect(board()).toHaveLength(1);
		run.service.observe();
		expect(board().map((one) => one.id)).toEqual([forwarded.id]);
		ask(undefined, "idle");
		run.service.observe();
		expect(board()).toEqual([]);
		expect(run.service.escalations.byId(forwarded.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
	});
});

describe("a member's question while off (queued, said so, given once on)", () => {
	const ASK: QuestionAsk = {
		request: requestId("q1"),
		questions: [aQuestion({ id: "方式", header: "方式", allowsOther: true })],
	};
	const setup = (run = world(undeclinable)) => {
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		return { run, task };
	};
	const ask = (run: ReturnType<typeof world>, value: QuestionAsk = ASK) => {
		const agent = run.agents.find((one) => one.id === WORKER) as {
			question?: unknown;
		};
		agent.question = value;
		run.status(WORKER, "waiting");
	};
	const lines = (run: ReturnType<typeof world>) =>
		run.sent.filter((one) => one.includes("[member.question]"));
	const wire = (run: ReturnType<typeof world>, id: number) =>
		run.service.board.taskWires().find((one) => one.id === id)!;

	it("waits queued in off, said on the board as 待機 (オフ) with the question held — never 回答待ち with no one to answer", async () => {
		const { run, task } = setup();
		await nextMoment();
		run.service.modes.setMode("off");
		await nextMoment();
		ask(run);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(lines(run)).toEqual([]);
		expect(run.service.states.all().get(task.id)).toEqual({
			kind: "waiting",
			on: { kind: "off" },
		});
		expect(wire(run, task.id)).toMatchObject({
			state: { kind: "waiting", on: { kind: "off" } },
			questionQueued: true,
		});
		expect(stateWhy(wire(run, task.id))).toBe("オフ · 保留中の質問あり");
		expect(
			escalationsShown(run.service).filter(
				(one) => one.subject?.startsWith("question ") === true,
			),
		).toEqual([]);
	});

	it("is given to the leader once the mode is on again, and is queued no more", async () => {
		const { run, task } = setup();
		await nextMoment();
		run.service.modes.setMode("off");
		await nextMoment();
		ask(run);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		run.service.modes.setMode("full");
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(lines(run)).toHaveLength(1);
		expect(wire(run, task.id).questionQueued).toBeUndefined();
	});

	it("beside the person's own escalation on the board: 回答待ち (the person is asked), the question queued all the same", async () => {
		const { run, task } = setup();
		await nextMoment();
		run.service.modes.setMode("off");
		await nextMoment();
		// Raised with the member stopped: shown at once, to the screener,
		// which off pauses; on for a pass, it is on the board.
		run.status(WORKER, "idle");
		await nextMoment();
		const own = run.service.escalations.raise({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "進める?",
			markdown: BODY,
		});
		await nextMoment();
		expect(escalationState(run.service.escalations.byId(own.id)!)).toBe(
			"screening",
		);
		run.service.modes.setMode("full");
		await nextMoment();
		run.service.observe();
		await nextMoment();
		expect(escalationState(run.service.escalations.byId(own.id)!)).toBe("open");
		run.service.modes.setMode("off");
		await nextMoment();
		ask(run);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(lines(run)).toEqual([]);
		expect(run.service.states.all().get(task.id)).toEqual({ kind: "answer" });
		expect(wire(run, task.id).questionQueued).toBe(true);
	});

	it("given once before off: given no more in off, and queued", async () => {
		const { run, task } = setup();
		await nextMoment();
		ask(run);
		await nextMoment();
		expect(lines(run)).toHaveLength(1);
		run.service.modes.setMode("off");
		await nextMoment();
		run.status(ORCH, "working");
		await nextMoment();
		run.status(ORCH, "idle");
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(lines(run)).toHaveLength(1);
		expect(wire(run, task.id).questionQueued).toBe(true);
	});

	it("pinned: the mode does not hold it, so it goes to the leader at once and is not queued", async () => {
		const { run, task } = setup();
		await nextMoment();
		run.service.modes.setMode("off");
		await nextMoment();
		run.service.tasks.setPinned(task.id, true);
		ask(run);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(lines(run)).toHaveLength(1);
		expect(wire(run, task.id).questionQueued).toBeUndefined();
	});

	it("across a restart in off, on the store read back from its JSON: still queued, given once on", async () => {
		const { run, task } = setup();
		await nextMoment();
		run.service.modes.setMode("off");
		await nextMoment();
		ask(run);
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		const again = world({
			...undeclinable,
			store: TaskStore.inMemory(
				tasksFromJson(JSON.parse(JSON.stringify(tasksJson(run.store.file)))),
			),
			worker: { status: "waiting", question: ASK },
			start: run.clock.now(),
			mode: "off",
		});
		await nextMoment();
		observeAll(again, [followed(WORKER)]);
		again.later(61_000);
		await nextMoment();
		expect(lines(again)).toEqual([]);
		expect(wire(again, task.id).questionQueued).toBe(true);
		again.service.modes.setMode("full");
		await nextMoment();
		again.later(61_000);
		await nextMoment();
		expect(lines(again)).toHaveLength(1);
	});

	it("a permission prompt in off is not queued: it is the person's, on the board as 回答待ち", async () => {
		const { run, task } = setup();
		await nextMoment();
		run.service.modes.setMode("off");
		await nextMoment();
		const agent = run.agents.find((one) => one.id === WORKER) as {
			permission?: unknown;
		};
		agent.permission = {
			request: requestId("p1"),
			what: "コマンド: rm -rf build",
			choices: [
				aRequestChoice({ id: "allow", label: "Allow once", tone: "allow" }),
			],
		} satisfies PermissionAsk;
		run.status(WORKER, "waiting");
		await nextMoment();
		run.later(61_000);
		await nextMoment();
		expect(run.service.states.all().get(task.id)).toEqual({ kind: "answer" });
		expect(wire(run, task.id).questionQueued).toBeUndefined();
	});
});

describe("a member asks the person to operate the browser (docs/orchestrator.md, 「Handing the browser to the person」)", () => {
	const URL = "https://console.example.test/login";
	type Asking = { browserAsk?: WorldAgent["browserAsk"] };
	/** `id` runs `devhub --tell browser ask`: in its turn, waiting on the person. */
	const ask = (
		run: ReturnType<typeof world>,
		id: AgentId,
		text: string,
		since: number,
	) => {
		(run.agents.find((one) => one.id === id) as Asking).browserAsk = {
			text,
			since,
			url: URL,
			title: "Console",
		};
		run.status(id, "working");
	};
	/** The ask is over in the browser (handed back, declined there). */
	const over = (run: ReturnType<typeof world>, id: string) => {
		delete (run.agents.find((one) => one.id === id) as Asking).browserAsk;
	};
	const handovers = (run: ReturnType<typeof world>) =>
		run.service.escalations
			.all()
			.filter((one) => one.kind === "browser_handover" && isPending(one));
	const setup = () => {
		const declined: { agentId: AgentId; since: number; words: string }[] = [];
		const run = world({
			ports: {
				declineBrowserAsk: (agentId, since, words) => {
					declined.push({ agentId, since, words });
					over(run, agentId);
					return true;
				},
			},
		});
		const task = run.service.tasks.newTask({ title: "ステージングを確かめる" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		return { run, task, declined };
	};

	it("raises one browser_handover on the member's task, naming the agent, the page and its words, with a link to the browser", () => {
		const { run, task } = setup();
		const since = run.clock.now();
		ask(run, WORKER, "SSO でサインインしてください", since);
		run.later(1_000);
		const raised = handovers(run);
		expect(raised).toHaveLength(1);
		expect(raised[0]).toMatchObject({
			taskId: task.id,
			origin: "devhub",
			agentId: WORKER,
			question: { options: [BROWSER_DECLINE] },
			links: [`devhub:agent/${WORKER}`],
			linkLabels: { [`devhub:agent/${WORKER}`]: "ブラウザを開く" },
		});
		expect(escalationState(raised[0]!)).toBe("open");
		const body = raised[0]!.question.markdown;
		expect(body).toContain(URL);
		expect(body).toContain("SSO でサインインしてください");
		expect(body).toContain(`%${String(task.id)}`);
		// Read again, the same ask: still the one escalation.
		run.later(61_000);
		expect(handovers(run).map((one) => one.id)).toEqual([raised[0]!.id]);
	});

	it("stands through its member's running turn, its age and the re-check, one number while the ask stands", () => {
		const { run } = setup();
		ask(run, WORKER, "CAPTCHA を解いてください", run.clock.now());
		run.later(1_000);
		const [raised] = handovers(run);
		expect(raised).toBeDefined();
		// The member's turn is the wait itself: running does not withdraw it.
		run.status(WORKER, "working");
		run.later(61_000);
		expect(handovers(run).map((one) => one.id)).toEqual([raised!.id]);
		// It stands for the ask: neither hours nor the re-check take it.
		run.later(3 * 60 * 60_000);
		run.later(61_000);
		expect(run.service.escalations.recheck().withdrawn).toEqual([]);
		expect(run.store.escalation(raised!.id)?.withdrawn).toBeUndefined();
		expect(handovers(run).map((one) => one.id)).toEqual([raised!.id]);
	});

	it("closes when the person hands the browser back, telling no one; the agent resumes from the browser", () => {
		const { run, task, declined } = setup();
		ask(run, WORKER, "2FA のコードを入れてください", run.clock.now());
		run.later(1_000);
		const [raised] = handovers(run);
		over(run, WORKER);
		run.later(1_000);
		expect(handovers(run)).toEqual([]);
		expect(run.store.escalation(raised!.id)?.withdrawn).toBeDefined();
		expect(declined).toEqual([]);
		// Nothing is said to the member or the leader about it.
		expect(
			run.to.filter((one) => one.text.includes(`!${String(raised!.id)}`)),
		).toEqual([]);
		expect(noticesOf(run, task.id).map((one) => one.kind)).toEqual([]);
	});

	it("declines the ask with the person's words on 「できない」, and only that ask", async () => {
		const { run, declined } = setup();
		const since = run.clock.now();
		ask(run, WORKER, "サインインしてください", since);
		run.later(1_000);
		const [raised] = handovers(run);
		await run.service.answers.give(
			raised!.id,
			"アカウントがないのでできない",
			BROWSER_DECLINE,
		);
		expect(declined).toEqual([
			{ agentId: WORKER, since, words: "アカウントがないのでできない" },
		]);
		expect(handovers(run)).toEqual([]);
		// The button alone carries no words of its own.
		const next = run.clock.now() + 5_000;
		run.later(5_000);
		ask(run, WORKER, "もう一度サインインしてください", next);
		run.later(1_000);
		const [again] = handovers(run);
		expect(again!.id).not.toBe(raised!.id);
		await run.service.answers.give(again!.id, BROWSER_DECLINE, BROWSER_DECLINE);
		expect(declined[1]).toEqual({ agentId: WORKER, since: next, words: "" });
		// Pressed alone, DevHub's rule is all of it: no leader is told;
		// with words, the answer goes.
		expect(run.logs.join("\n")).toContain(
			`!${String(again!.id)}: 「${BROWSER_DECLINE}」 alone, with no words: DevHub's rule is all of it, no leader is told`,
		);
		expect(run.logs.join("\n")).not.toContain(
			`!${String(raised!.id)}: 「${BROWSER_DECLINE}」 alone`,
		);
	});

	it("closes when the ask is withdrawn: the member interrupted, or stopped and gone", () => {
		const { run, declined } = setup();
		ask(run, WORKER, "サインインしてください", run.clock.now());
		run.later(1_000);
		const [first] = handovers(run);
		// Interrupted (the person's instruction): the browser withdraws the
		// ask with the command (\`BrowserDriver.ask\`), the turn ends.
		over(run, WORKER);
		run.status(WORKER, "idle");
		run.later(1_000);
		expect(handovers(run)).toEqual([]);
		expect(run.store.escalation(first!.id)?.withdrawn).toBeDefined();
		// Asked again, then the agent stopped and gone from the roster.
		ask(run, WORKER, "もう一度", run.clock.now());
		run.later(1_000);
		const [second] = handovers(run);
		expect(second!.id).not.toBe(first!.id);
		run.agents.splice(
			run.agents.findIndex((one) => one.id === WORKER),
			1,
		);
		run.later(1_000);
		expect(handovers(run)).toEqual([]);
		expect(run.store.escalation(second!.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
		expect(declined).toEqual([]);
	});

	it("leaves an agent on no task as it was: its browser shows its ask, nothing is raised", () => {
		const run = world({ managed: true, ...undeclinable });
		ask(run, WORKER, "サインインしてください", run.clock.now());
		run.later(61_000);
		expect(
			run.service.escalations
				.all()
				.filter((one) => one.kind === "browser_handover"),
		).toEqual([]);
	});
});

describe("DevHub's question about a secret, for a task's member (docs/orchestrator.md, 「A question about a secret」)", () => {
	type Asked = CredentialAsked;
	const FILL: Asked = {
		id: "q3",
		title: "ログイン情報の入力",
		what: "fill the login into https://console.example.test",
		since: 1_000,
	};
	/** The questions standing for `id` now, as DevHub's register has them. */
	const standing = (
		run: ReturnType<typeof world>,
		id: AgentId,
		asked: readonly Asked[],
	) => {
		(
			run.agents.find((one) => one.id === id) as {
				credentialQuestions?: readonly Asked[];
			}
		).credentialQuestions = asked;
		run.status(id, "working");
	};
	const raisedOf = (run: ReturnType<typeof world>) =>
		run.service.escalations
			.all()
			.filter((one) => one.kind === "credential_question" && isPending(one));
	const setup = () => {
		const refused: unknown[] = [];
		const run = world({
			ports: {
				declineCredentialQuestion: (asked) => {
					refused.push(asked);
					standing(run, asked.agentId, []);
					return true;
				},
			},
		});
		const task = run.service.tasks.newTask({ title: "ステージングを確かめる" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		return { run, task, refused };
	};

	it("raises one on the task while the member's turn waits: who asks, what for, the way to the card, and 「断る」 alone", () => {
		const { run, task } = setup();
		standing(run, WORKER, [FILL]);
		run.later(1_000);
		const [raised, ...more] = raisedOf(run);
		expect(more).toEqual([]);
		expect(raised).toMatchObject({
			taskId: task.id,
			origin: "devhub",
			agentId: WORKER,
			question: { options: [CREDENTIAL_DECLINE] },
			links: [`devhub:agent/${WORKER}`],
			linkLabels: { [`devhub:agent/${WORKER}`]: "カードを開く" },
		});
		expect(escalationState(raised!)).toBe("open");
		expect(raised!.question.markdown).toContain(FILL.title);
		expect(raised!.question.markdown).toContain(`\`\`\`\n${FILL.what}\n`);
		run.later(61_000);
		expect(raisedOf(run).map((one) => one.id)).toEqual([raised!.id]);
	});

	it("refuses that question on 「断る」, and takes no words, which would be kept", async () => {
		const { run, refused } = setup();
		standing(run, WORKER, [FILL]);
		run.later(1_000);
		const [raised] = raisedOf(run);
		await expect(
			run.service.answers.give(raised!.id, "typed-for-tests-only"),
		).rejects.toThrow(/ここには文章を書けません/u);
		expect(refused).toEqual([]);
		expect(raisedOf(run)).toHaveLength(1);
		await run.service.answers.give(
			raised!.id,
			CREDENTIAL_DECLINE,
			CREDENTIAL_DECLINE,
		);
		expect(refused).toEqual([
			{ agentId: WORKER, question: FILL.id, since: FILL.since },
		]);
		expect(raisedOf(run)).toEqual([]);
	});

	it("closes, answered by nobody, once the card is answered or the question went; one of the same number asked later is another", () => {
		const { run, refused } = setup();
		standing(run, WORKER, [FILL]);
		run.later(1_000);
		const [first] = raisedOf(run);
		standing(run, WORKER, [{ ...FILL, since: 90_000 }]);
		run.later(1_000);
		const [second] = raisedOf(run);
		expect(second!.id).not.toBe(first!.id);
		expect(run.store.escalation(first!.id)?.withdrawn?.note).toBe(
			CONDITION_GONE_NOTE,
		);
		expect(run.store.escalation(first!.id)?.answer).toBeUndefined();
		standing(run, WORKER, []);
		run.later(1_000);
		expect(raisedOf(run)).toEqual([]);
		expect(refused).toEqual([]);
	});

	it("raises nothing for an agent on no task: its card is where it is asked", () => {
		const run = world({ managed: true, ...undeclinable });
		standing(run, WORKER, [FILL]);
		run.later(61_000);
		expect(raisedOf(run)).toEqual([]);
	});
});
