import { escalationsShown } from "./boardWire.testKit.js";
import { tasksJson } from "../../model/tasksStorage/current/file.js";
import { knownItem, pullState, checksOf } from "../../model/github.testKit.js";
import { type KnownItem, parseGitHubItemUrl } from "../../model/github.js";
import {
	taskId,
	type TaskId,
	type EscalationId,
} from "../../model/orchestrationIds.js";
import { readTasksFile } from "../../model/tasksStorage/read.js";
import { sourceWith } from "./githubSource.testKit.js";
import type { Escalations } from "./escalations.js";
import { describe, expect, it } from "vitest";
import type { OrchestratorConfig } from "../../model/configTables/orchestrator.js";
import { TaskStore } from "./taskStore.js";
import { taskRef } from "../../model/plan.js";
import { UNREAD_CARDS } from "../../model/wait.js";
import { escalationState } from "../../model/escalations.js";
import { YES_REPLY, escalationAnswers } from "../../model/escalationKinds.js";
import { troubleOpen } from "../../model/troubles.js";
import { HANDOVER_MS } from "./handover.js";
import { answerFrom, url as githubUrl } from "./githubFake.testKit.js";
import {
	THEIRS,
	assignmentWorkflows,
	noticesOf,
	forMemberOf,
	memberKeys,
	commentOn,
	readBack,
	ORCH,
	WORKER,
	ISSUE_URL,
	tick,
	withPulls,
	world,
	issue,
	issueAt,
	REC,
	BODY,
	REVIEW_BODY,
	H,
} from "./orchestratorWorld.testKit.js";

/** What the member is given as the person's answer to escalation `id`. */
const answersTo = (run: ReturnType<typeof world>, id: number) =>
	[
		...run.to.filter((sent) => sent.agent === WORKER).map((sent) => sent.text),
		...run.store
			.tasks()
			.flatMap((task) => task.instruction ?? [])
			.map((said) => said.text),
	].filter(
		(text) => text.includes(`!${String(id)}「`) && text.includes("への答え"),
	);

describe("observed Project workflows", () => {
	it("uses PR state only after its URL is linked to the workflow task", () => {
		const url = "https://github.com/acme/app/pull/5";
		const run = world({
			items: [
				issue({ related: [url] }),
				knownItem(url, {
					assignedToMe: false,
					state: "draft",
					pull: pullState({ checks: "pending", awaiting: 0 }),
				}),
			],
			workflows: {
				"acme/7": [
					{
						name: "implement",
						work: "active",
						when: [{ fact: "pull.exists", equals: false }],
					},
					{
						name: "draft",
						work: "active",
						when: [{ fact: "pull.state", equals: "draft" }],
					},
				],
			},
		});
		const task = run.service.tasks.newTask({ title: "Work", issue: ISSUE_URL });
		const workflow = () =>
			run.service.board.taskWire(run.store.task(task.id)!).workflow;
		run.service.observe();
		expect(workflow()).toMatchObject({
			reading: { kind: "matched", state: { name: "implement" } },
		});
		withPulls(run, run.store.task(task.id)!, [url]);
		expect(workflow()).toMatchObject({
			reading: { kind: "matched", state: { name: "draft" } },
		});
	});

	it("reads a step through: no pull request is each pull fact's absence, and details not read leave the task 未読 with why, never an undecided step", () => {
		const url = "https://github.com/acme/app/pull/5";
		// Paused steps: no member is asked for, so no leader turn about
		// the task (確認中, which outranks 未読) stands in the way.
		const workflows = {
			"acme/7": [
				{
					name: "approved",
					work: "paused" as const,
					when: [{ fact: "pull.review" as const, equals: "approved" }],
				},
				{
					name: "unreviewed",
					work: "paused" as const,
					when: [
						{ fact: "pull.review" as const, equals: "approved", not: true },
					],
				},
			],
		};
		const run = world({
			items: [
				issue({ related: [url] }),
				knownItem(url, { assignedToMe: false }),
			],
			workflows,
		});
		const task = run.service.tasks.newTask({ title: "Work", issue: ISSUE_URL });
		const wire = () => run.service.board.taskWire(run.store.task(task.id)!);
		run.service.observe();
		// No pull request linked: pull.review is none, so a step is read.
		expect(wire().workflow).toMatchObject({
			reading: {
				kind: "matched",
				state: {
					name: "unreviewed",
				},
			},
		});
		// Linked, its details not read: a card not read — 未読, being read.
		withPulls(run, run.store.task(task.id)!, [url]);
		expect(wire().workflow).toMatchObject({
			reading: { kind: "notRead" },
			unread: { kind: "github" },
		});
		expect(wire().state.kind).toBe("unread");
	});

	/** A workflow whose "publish" state needs the proceed of "deliverable", with a PR. */
	const approvalWorld = (
		head = "abc1234",
		ports: Pick<
			NonNullable<Parameters<typeof world>[0]>,
			"readCard" | "branchHeads"
		> = {},
	) => {
		const url = "https://github.com/acme/app/pull/5";
		const pull = (sha: string) =>
			pullState({
				checks: "passing",
				awaiting: 0,
				head: sha,
			});
		const items = (lane: string, sha: string): KnownItem[] => [
			issue({ boards: [{ ref: "acme/7", lane }], related: [url] }),
			knownItem(url, { assignedToMe: true, pull: pull(sha) }),
		];
		const run = world({
			...ports,
			items: items("Preparation", head),
			workflows: {
				"acme/7": [
					{
						name: "prepare",
						work: "active",
						primary_entry_point: true,
						entry: { lane: "Preparation" },
						when: [{ fact: "issue.lane", equals: "Preparation" }],
					},
					{
						name: "publish",
						work: "active",
						approval: "deliverable",
						entry: { lane: "Publishing" },
						when: [{ fact: "issue.lane", equals: "Publishing" }],
					},
					{
						name: "blocked",
						work: "active",
						when: [{ fact: "issue.lane", equals: "Blocked" }],
					},
				],
			},
			changeWorkflowPlacement: async () => {
				run.invariant.items = items("Publishing", head);
			},
		});
		const task = withPulls(
			run,
			run.service.tasks.newTask({
				title: "Work",
				issue: ISSUE_URL,
			}),
			[url],
		);
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.observe();
		const ask = (step = "deliverable") => run.raiseInTurn(asking(step));
		const asking = (step?: string): Parameters<Escalations["raise"]>[0] => ({
			origin: "member",
			// Naming a step makes it the step's approval; none, a question.
			kind: step === undefined ? ("question" as const) : ("approval" as const),
			...(step === undefined ? {} : { step }),
			taskId: task.id,
			title: "公開に進んでよいか",
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		// The leader's screening turn ends on its verdict.
		const release = (id: EscalationId) => {
			const released = run.service.escalations.screen(id, {
				by: "leader-1",
				reason: "成果物の公開",
			});
			run.routerDone();
			return released;
		};
		const moveHead = (sha: string, lane = "Preparation") => {
			head = sha;
			run.invariant.items = items(lane, sha);
			run.service.observe();
		};
		const workflow = () =>
			run.service.board.taskWire(run.store.task(task.id)!).workflow;
		return { run, task, ask, asking, release, moveHead, url, workflow };
	};

	it("a state with approval = <step> is entered only with the person's すすめてよい on a proceed for that step", async () => {
		const { run, task, ask, asking, workflow } = approvalWorld();
		await expect(
			run.service.moves.enterWorkflow(task.id, "publish"),
		).rejects.toThrow(/工程 "deliverable" のマスターの許しが要ります/u);
		// Its step is a state's approval, never a state's name: one that is
		// not is refused, naming the steps it has (once,
		// asked as a plain question, the screener sent it back for --step
		// again, round in a circle).
		expect(() => run.raiseDraft(asking("prepare"))).toThrow(
			/--step prepare は %1 のワークフローの工程 \(deliverable\) ではありません/u,
		);
		// Straight to the board, unscreened (`screenedKind`).
		const report = await ask();
		const released = run.service.escalations.byId(report.id)!;
		expect(released).not.toHaveProperty("screening");
		expect(released).toMatchObject({
			kind: "approval",
			step: "deliverable",
			question: { options: ["すすめてよい", "直してほしい"] },
		});
		// Its buttons are its kind's (the CLI takes no --option with --step),
		// and the approving one is the answer that goes on.
		//
		expect(escalationAnswers(released)).toEqual({
			default: "すすめてよい",
			alternatives: ["直してほしい"],
		});
		// On the board: only the person answers it.
		await expect(
			run.service.answers.answerFor(report.id, "すすめてよい", {
				agentId: ORCH,
				reason: "x",
			}),
		).rejects.toThrow(/はマスターのボードにあり、答えるのはマスターだけです/u);
		await run.service.answers.give(report.id, "すすめてよい", "すすめてよい");
		expect(run.store.task(task.id)?.approvals).toMatchObject({
			deliverable: { escalation: report.id },
		});
		// Nothing of a plain yes is a leader's to read: the member goes on.
		expect(
			run.sent.some((text) => text.startsWith(`!${String(report.id)} `)),
		).toBe(false);
		expect(answersTo(run, report.id)).toHaveLength(1);
		await expect(
			run.service.moves.enterWorkflow(task.id, "publish"),
		).resolves.toBe("publish");
		expect(workflow()).toMatchObject({
			reading: { kind: "matched", state: { name: "publish" } },
		});
	});

	it("an escalation with no --step is a plain question, even with one step in the workflow: no button of its own, and 「すすめてよい」 in words records nothing", async () => {
		const { run, task, asking, release } = approvalWorld();
		const report = await run.raiseInTurn(asking());
		const shown = release(report.id);
		expect(shown.step).toBeUndefined();
		expect(shown.kind).toBe("question");
		expect(shown.question.options ?? []).toEqual([]);
		await run.service.answers.give(report.id, "すすめてよい");
		expect(run.store.task(task.id)?.approvals?.["deliverable"]).toBeUndefined();
		await expect(
			run.service.moves.enterWorkflow(task.id, "publish"),
		).rejects.toThrow(/工程 "deliverable" のマスターの許しが要ります/u);
	});

	it("すすめてよい pressed with words written: the step is recorded, and the leader gets the option with the words as its supplement", async () => {
		const { run, task, ask } = approvalWorld();
		const report = await ask();
		await run.service.answers.give(
			report.id,
			"ただし公開は午後にする",
			"すすめてよい",
		);
		expect(run.store.task(task.id)?.approvals).toMatchObject({
			deliverable: { escalation: report.id },
		});
		await tick();
		const line = run.sent.find((text) =>
			text.startsWith(`!${String(report.id)} `),
		)!;
		expect(line).toContain("選択肢「すすめてよい」");
		expect(line).toContain("補足「ただし公開は午後にする」");
	});

	it("the person's answer takes effect at once, GitHub not asked: answered, and its member at work on it", async () => {
		let asked = 0;
		const { run, task, ask } = approvalWorld("abc1234", {
			// GitHub answers nothing: an answer never waits for it.
			readCard: () => {
				asked += 1;
				return new Promise<unknown>(() => undefined);
			},
		});
		const report = await ask();
		const shown = () => {
			const one = run.service.board.taskWire(run.store.task(task.id)!);
			return {
				state: one.state.kind,
				escalation: one.escalations.find((each) => each.id === report.id)
					?.state,
			};
		};
		expect(shown()).toEqual({ state: "answer", escalation: "open" });
		const before = asked;
		const answering = run.service.answers.give(
			report.id,
			"すすめてよい",
			"すすめてよい",
		);
		// Before anything is awaited: recorded, and shown answered.
		expect(asked).toBe(before);
		expect(run.store.task(task.id)?.approvals).toMatchObject({
			deliverable: { escalation: report.id },
		});
		expect(shown()).toEqual({ state: "processing", escalation: "answered" });
		await answering;
		// A second press is refused, and changes nothing.
		await expect(
			run.service.answers.give(report.id, "直してほしい", "直してほしい"),
		).rejects.toThrow(/答えられるのは開いているエスカレーションだけです/u);
		expect(run.service.escalations.byId(report.id)!.answer?.option).toBe(
			"すすめてよい",
		);
		expect(answersTo(run, report.id)).toHaveLength(1);
	});

	it("すすめてよい is given to what stands now: new commits and another title since it was asked take nothing from it", async () => {
		const { run, task, ask, moveHead } = approvalWorld();
		const report = await ask();
		moveHead("def5678");
		run.store.edit(task.id, { title: "Work, reworded" }, run.clock.now);
		await run.service.answers.give(report.id, "すすめてよい", "すすめてよい");
		expect(run.store.task(task.id)?.approvals).toMatchObject({
			deliverable: { escalation: report.id },
		});
		expect(answersTo(run, report.id)).toHaveLength(1);
	});

	it("an approval waiting for the person says its pull request was updated since it was shown, by somebody else's push alone, and is answered all the same", async () => {
		// The member pushed "def5678" in the turn it asked in: its worktree's
		// HEAD, read as the turn ended; GitHub is read a while later.
		const { run, task, asking, moveHead, url } = approvalWorld("abc1234", {
			branchHeads: () => Promise.resolve({ HEAD: "def5678" }),
		});
		const made = await run.inTurn(() =>
			run.raiseDraft({ ...asking("deliverable"), agentId: WORKER }),
		);
		await new Promise<void>((done) => setImmediate(done));
		expect(escalationState(run.service.escalations.byId(made.id)!)).toBe(
			"open",
		);
		const moved = () =>
			run.service.board
				.taskWire(run.store.task(task.id)!)
				.escalations.find((one) => one.id === made.id)?.pullMoved;
		expect(moved()).toBeUndefined();
		moveHead("def5678");
		expect(moved()).toBeUndefined();
		moveHead("9999999");
		expect(moved()).toBe(url);
		await run.service.answers.give(made.id, "すすめてよい", "すすめてよい");
		expect(run.store.task(task.id)?.approvals).toMatchObject({
			deliverable: { escalation: made.id },
		});
		expect(moved()).toBeUndefined();
	});

	it("a question is shown at once whatever git does: until the member's HEAD is read, and when that fails, it says nothing of its pull request", async () => {
		for (const git of ["never answers", "fails", "answers late"] as const) {
			let answer: ((heads: Record<string, string>) => void) | undefined;
			const { run, task, ask, moveHead, url } = approvalWorld("abc1234", {
				branchHeads: () =>
					git === "fails"
						? Promise.reject(new Error("ssh: connect: timed out"))
						: new Promise((resolve) => {
								answer = resolve;
							}),
			});
			// `ask` throws on a question still a draft once its raiser stopped.
			const made = await ask();
			const moved = () =>
				run.service.board
					.taskWire(run.store.task(task.id)!)
					.escalations.find((one) => one.id === made.id)?.pullMoved;
			const tick = () => new Promise<void>((done) => setImmediate(done));
			expect({ git, state: escalationState(made) }).toEqual({
				git,
				state: "open",
			});
			moveHead("9999999");
			await tick();
			expect({ git, moved: moved() }).toEqual({ git, moved: undefined });
			if (git !== "answers late") continue;
			answer!({ HEAD: "def5678" });
			await tick();
			expect({ git, moved: moved() }).toEqual({ git, moved: url });
		}
	});

	it("no approval closes a task: すすめてよい, the move it lets, and every other answer leave it open; only 完了 on its done does", async () => {
		const { run, task, ask, moveHead } = approvalWorld();
		await tick();
		const report = await ask();
		await run.service.answers.give(report.id, "すすめてよい", "すすめてよい");
		await tick();
		moveHead("abc1234", "Publishing");
		await tick();
		run.later(61_000);
		await tick();
		await new Promise((resolve) => setImmediate(resolve));
		expect(run.store.task(task.id)?.done).toBeUndefined();
		// A yes to anything else: open still. (Shown once the member's turns on
		// the answer and on what follows it, and any leader's, are over.)
		await tick();
		const other = run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "トークン",
			markdown: BODY,
		});
		const isDraft = () =>
			escalationState(run.service.escalations.byId(other.id)!) === "draft";
		for (let turn = 0; turn < 3 && isDraft(); turn += 1) {
			await tick();
			run.status(WORKER, "working");
			await tick();
			run.status(WORKER, "idle");
			run.routerDone();
			await tick();
		}
		expect(escalationState(run.service.escalations.byId(other.id)!)).toBe(
			"open",
		);
		await run.service.answers.give(other.id, YES_REPLY, YES_REPLY);
		await tick();
		run.later(61_000);
		await tick();
		await new Promise((resolve) => setImmediate(resolve));
		expect(run.store.task(task.id)?.done).toBeUndefined();
	});

	it("never withdraws a member's escalation when its task's workflow state moves: only the re-check, its member running and its pull request over take one off", async () => {
		const { run, ask, moveHead } = approvalWorld();
		const report = await ask();
		expect(report).not.toHaveProperty("workflowState");
		moveHead("abc1234", "Blocked");
		const still = run.service.escalations.byId(report.id)!;
		// A step's approval is on the board as it is raised (`screenedKind`):
		// still there.
		expect(escalationState(still)).toBe("open");
		expect(still.withdrawn).toBeUndefined();
	});

	it.each([
		["merged", "PR acme/app#5 はマージ済みなので取り下げ"],
		["closed", "PR acme/app#5 はクローズ済みなので取り下げ"],
	] as const)(
		"withdraws an approval once its pull request is %s, whoever did it: its past says so, and its raiser is told once",
		async (state, note) => {
			const { run, ask } = approvalWorld();
			const report = await ask();
			const told = () =>
				run.to.filter(
					(one) =>
						one.agent === WORKER &&
						one.text.includes(`!${String(report.id)}「公開に進んでよいか」`),
				);
			run.later(61_000);
			expect(escalationState(run.service.escalations.byId(report.id)!)).toBe(
				"open",
			);
			run.invariant.items = run.invariant.items!.map((one) =>
				one.kind === "pull" ? { ...one, state } : one,
			);
			run.service.observe();
			await tick();
			run.later(1_000);
			await tick();
			expect(run.store.escalation(report.id)?.withdrawn?.note).toBe(note);
			expect(run.store.escalation(report.id)?.answer).toBeUndefined();
			run.later(61_000);
			await tick();
			expect(told()).toHaveLength(1);
			expect(told()[0]!.text).toContain(note.replace(/なので.*$/u, ""));
		},
	);

	it("keeps an approval asked on a pull request merged before: it is about what comes after", async () => {
		const { run, ask } = approvalWorld();
		run.invariant.items = run.invariant.items!.map((one) =>
			one.kind === "pull" ? { ...one, state: "merged" as const } : one,
		);
		run.service.observe();
		const report = await ask();
		run.later(61_000);
		run.later(61_000);
		expect(escalationState(run.service.escalations.byId(report.id)!)).toBe(
			"open",
		);
	});

	it("a proceed for a step its approval keeps the Issue out of (unmatched) is not withdrawn by that very state: no correction to its member, no workflow_unmatched to the leader while it is open, the notice once it is closed", async () => {
		const { run, task, asking, moveHead, workflow } = approvalWorld("abc1234", {
			readCard: async () => undefined,
		});
		const corrections = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER &&
					one.text.includes("Issue がどの工程にも当てはまりません"),
			).length;
		const notices = () =>
			run.sent.filter((one) => one.includes("workflow_unmatched")).length;
		const before = notices();
		// The member's turn: it moves the Issue to the step that needs the
		// approval, finds it cannot enter it, and asks for the approval.
		const report = await run.inTurn(() => {
			moveHead("abc1234", "Publishing");
			return run.raiseDraft({ ...asking("deliverable"), agentId: WORKER });
		});
		expect(workflow()).toMatchObject({ reading: { kind: "unmatched" } });
		await new Promise<void>((done) => setImmediate(done));
		run.later(1_000);
		await new Promise<void>((done) => setImmediate(done));
		// Passes, the agents' rounds, the member stopped: the loop must not
		// turn the state the proceed is about against the proceed.
		// A member takes what DevHub writes it and runs a turn on it, as a
		// real one does: that run is what would withdraw the proceed.
		let taken = run.to.filter((one) => one.agent === WORKER).length;
		const memberTakes = () => {
			const now = run.to.filter((one) => one.agent === WORKER).length;
			if (now === taken) return;
			taken = now;
			run.status(WORKER, "working");
			run.status(WORKER, "idle");
		};
		for (let round = 0; round < 5; round += 1) {
			run.later(61_000);
			await new Promise<void>((done) => setImmediate(done));
			run.routerDone();
			memberTakes();
			await new Promise<void>((done) => setImmediate(done));
		}
		const still = run.service.escalations.byId(report.id)!;
		expect(still.withdrawn).toBeUndefined();
		expect(escalationState(still)).toBe("open");
		expect(corrections()).toBe(0);
		expect(notices()).toBe(before);
		expect(
			run.service.troubles
				.all()
				.filter((one) => one.taskId === task.id && troubleOpen(one)),
		).toEqual([]);
		// Answered with something that records no approval: the state still
		// holds, and the leader is told of it once (level), not again and again.
		await run.service.answers.give(report.id, "直してほしい", "直してほしい");
		await tick();
		run.routerDone();
		run.later(61_000);
		await new Promise<void>((done) => setImmediate(done));
		expect(notices()).toBe(before + 1);
		run.routerDone();
		run.later(61_000);
		run.routerDone();
		run.later(61_000);
		expect(notices()).toBeLessThanOrEqual(before + 2);
	});

	it("the gate is on entering: staying is never gated (a new head included), leaving consumes the proceed", async () => {
		const { run, task, ask, moveHead, workflow } = approvalWorld();
		const report = await ask();
		await run.service.answers.give(report.id, "すすめてよい", "すすめてよい");
		moveHead("abc1234", "Publishing");
		expect(workflow()).toMatchObject({
			reading: { kind: "matched", state: { name: "publish" } },
		});
		expect(run.store.task(task.id)?.approvals?.["deliverable"]).toMatchObject({
			entered: true,
		});
		// A new head while there: it stays.
		moveHead("def5678", "Publishing");
		expect(workflow()).toMatchObject({
			reading: { kind: "matched", state: { name: "publish" } },
		});
		// Leaving every state of the step consumes it: back needs a new one.
		moveHead("def5678", "Blocked");
		expect(workflow()).toMatchObject({
			reading: { kind: "matched", state: { name: "blocked" } },
		});
		expect(run.store.task(task.id)?.approvals?.["deliverable"]).toBeUndefined();
		moveHead("def5678", "Publishing");
		expect(workflow()).toMatchObject({ reading: { kind: "unmatched" } });
	});

	it("直してほしい and words record nothing: the answer goes to the leader", async () => {
		for (const answer of ["redo", "words"] as const) {
			const { run, task, ask } = approvalWorld();
			const report = await ask();
			if (answer === "redo")
				await run.service.answers.give(
					report.id,
					"直してほしい",
					"直してほしい",
				);
			else
				await run.service.answers.give(report.id, "すすめてよい、ただし後で");
			expect({
				answer,
				approvals: run.store.task(task.id)?.approvals,
			}).toEqual({ answer, approvals: undefined });
			await tick();
			const given = run.sent.find((text) =>
				text.startsWith(`!${String(report.id)} `),
			);
			expect({ answer, given: given !== undefined }).toEqual({
				answer,
				given: true,
			});
			await expect(
				run.service.moves.enterWorkflow(task.id, "publish"),
			).rejects.toThrow(/のマスターの許しが要ります/u);
		}
	});

	it("an approval goes straight to the board, unscreened, whatever its body; with no gated state it names no step", async () => {
		const { run } = approvalWorld();
		const bare = await run.raiseInTurn({
			origin: "member",
			kind: "approval",
			step: "deliverable",
			taskId: taskId(1),
			title: "公開に進んでよいか",
			markdown: BODY,
			agentId: WORKER,
		});
		// A step's approval is the master's alone:
		// no screener, no leader's screening; a body with no evidence
		// refuses nothing.
		expect(run.service.escalations.byId(bare.id)).not.toHaveProperty(
			"screening",
		);
		expect(run.service.escalations.byId(bare.id)).toMatchObject({
			kind: "approval",
			step: "deliverable",
		});
		const plain = world({
			items: [issue({ state: "closed" })],
			workflows: {
				"acme/7": [
					{
						name: "done",
						done: "auto",
						when: [{ fact: "issue.state", equals: "closed" }],
					},
				],
			},
		});
		const other = plain.service.tasks.newTask({
			title: "Work",
			issue: ISSUE_URL,
		});
		plain.service.tasks.bindTask(other.id, WORKER);
		plain.service.observe();
		// A task with no steps refuses --step.
		expect(() =>
			plain.service.escalations.raise({
				origin: "member",
				kind: "approval",
				step: "deliverable",
				taskId: other.id,
				title: "公開に進んでよいか",
				markdown: REVIEW_BODY,
				agentId: WORKER,
			}),
		).toThrow(
			/工程 \(承認の段\) のないタスクなので、--step deliverable は付けられません/u,
		);
		// Without --step it stands: a proceed before what cannot be undone.
		const asked = plain.raiseDraft({
			origin: "member",
			kind: "question",
			taskId: other.id,
			title: "公開に進んでよいか",
			markdown: REVIEW_BODY,
			agentId: WORKER,
		});
		expect(plain.service.escalations.byId(asked.id)).not.toHaveProperty("step");
	});

	const workflows: OrchestratorConfig["github"]["workflows"] = {
		"acme/7": [
			{
				name: "done",
				done: "auto",
				when: [{ fact: "issue.state", equals: "closed" }],
			},
			{
				name: "work",
				work: "active",
				entry: { lane: "Workbench", assign_to_me: true },
				when: [
					{ fact: "issue.state", equals: "open" },
					{ fact: "issue.lane", equals: "Workbench" },
					{ fact: "issue.assigned_to_me", equals: true },
				],
			},
		],
	};
	const working = issue({
		assignees: ["alice"],
		boards: [{ ref: "acme/7", lane: "Workbench" }],
	});

	it("refreshes the controlling Issue when a bound member ends a turn, even without a workflow", async () => {
		const reads: string[] = [];
		const run = world({
			items: [working],
			readCard: async (url) => {
				reads.push(url);
			},
		});
		const task = run.service.tasks.newTask({ title: "A", issue: ISSUE_URL });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		expect(reads).toEqual([]);
		run.status(WORKER, "idle");
		await new Promise<void>((done) => setImmediate(done));
		expect(reads).toEqual([ISSUE_URL]);
	});

	it("projects a closure observed outside DevHub without requiring the earlier stages: the same evaluator and cleanup", async () => {
		const put: number[] = [];
		const run = world({
			workflows,
			items: [working],
			finishTaskWork: async (task) => {
				put.push(task.id);
				return ["片付けた"];
			},
		});
		const task = run.service.tasks.newTask({ title: "A", issue: ISSUE_URL });
		run.service.observe();
		expect(run.service.board.taskWire(task).workflow).toMatchObject({
			reading: {
				kind: "matched",
				state: {
					name: "work",
				},
			},
		});
		run.invariant.items = [
			{ ...working, state: "closed", assignedToMe: false },
		];
		run.service.githubPolled();
		await tick();
		expect(run.service.taskFinished(task.id)).toBe(true);
		// Workflow auto-close runs the same cleanup.
		expect(put).toEqual([task.id]);
	});

	it("applies only eligible entry adjustments and observes the resulting state", async () => {
		const run = world({
			workflows,
			items: [
				issue({
					assignedToMe: false,
					boards: [{ ref: "acme/7", lane: "Inbox" }],
				}),
			],
			changeWorkflowPlacement: async (url, project, change) => {
				expect([url, project, change]).toEqual([
					ISSUE_URL,
					"acme/7",
					{
						entry: { lane: "Workbench", assign_to_me: true },
						expected: { lane: "Inbox", assignees: [] },
						onProject: true,
					},
				]);
				run.invariant.items = [working];
			},
		});
		const task = run.service.tasks.newTask({ title: "A", issue: ISSUE_URL });
		run.service.observe();
		await expect(
			run.service.moves.enterWorkflow(task.id, "done"),
		).rejects.toThrow(/は当てはまる状態でも、入れる入口でもありません/u);
		await expect(
			run.service.moves.enterWorkflow(task.id, "work"),
		).resolves.toBe("work");
		expect(run.service.board.taskWire(task).workflow).toMatchObject({
			reading: {
				kind: "matched",
				state: {
					name: "work",
				},
			},
		});
	});

	it("puts every task its workflow does not match at the primary entry point at the start, saying each, and the ones it could not", async () => {
		const OTHER_URL = "https://github.com/acme/app/issues/124";
		const primary: OrchestratorConfig["github"]["workflows"] = {
			"acme/7": workflows["acme/7"]!.map((state) =>
				state.name === "work"
					? { ...state, primary_entry_point: true as const }
					: state,
			),
		};
		const inbox = issue({
			assignedToMe: false,
			boards: [{ ref: "acme/7", lane: "Inbox" }],
		});
		const bobs = issueAt(OTHER_URL, {
			title: "B",
			assignedToMe: false,
			assignees: ["bob"],
			boards: [{ ref: "acme/7", lane: "Inbox" }],
		});
		const entered: string[] = [];
		const store = TaskStore.inMemory();
		// Made before the launch: DevHub starts with them unmatched.
		const a = store.createTask({ title: "A", issue: ISSUE_URL }, 1);
		const b = store.createTask({ title: "B", issue: OTHER_URL }, 1);
		const done = store.createTask({ title: "C" }, 1);
		const run = world({
			store,
			workflows: primary,
			items: [inbox, bobs],
			changeWorkflowPlacement: async (url) => {
				// The write itself leaves another person's Issue alone
				// (`GitHubItemSource.changeWorkflowPlacement`): the entry is
				// offered by the workflow's conditions, and its failure said.
				if (url === OTHER_URL)
					throw new Error("The Issue is assigned to someone else.");
				entered.push(url);
				run.invariant.items = [working, bobs];
			},
		});
		run.service.observe();
		for (let i = 0; i < 5; i += 1)
			await new Promise<void>((settle) => setImmediate(settle));
		expect(entered).toEqual([ISSUE_URL]);
		expect(
			run.service.board.taskWire(run.store.task(a.id)!).workflow,
		).toMatchObject({ reading: { kind: "matched", state: { name: "work" } } });
		const said = run.logs.filter((one) =>
			one.startsWith("[devhub] workflow reset at start:"),
		);
		expect(said).toHaveLength(2);
		expect(said.join("\n")).toContain(
			`%${String(a.id)}「A」: 入口の工程「work」に入れました`,
		);
		expect(said.join("\n")).toMatch(
			new RegExp(
				`%${String(b.id)}「B」: 入口の工程「work」に入れられませんでした。工程を直すか task workflow enter で入れてください \\(.*assigned to someone else`,
				"u",
			),
		);
		expect(said.join("\n")).not.toContain(`%${String(done.id)}「C」`);
		// And the main leader is told the list.
		run.later(1_000);
		expect(run.sent.join("\n")).toMatch(
			/workflow_reset[\s\S]*入口の工程[\s\S]*%1「A」[\s\S]*%2「B」/u,
		);
		// Once per launch: a later reading does not do it again.
		entered.length = 0;
		run.invariant.items = [inbox, bobs];
		run.service.observe();
		await new Promise<void>((settle) => setImmediate(settle));
		expect(entered).toEqual([]);
	});

	it("an unmatched state at its turn's end is the leader's workflow_unmatched, once: the member is told nothing, nothing written back (one judgment per fact)", async () => {
		const changes: unknown[] = [];
		const reads: string[] = [];
		let remote = working;
		const run = world({
			workflows,
			items: [working],
			readCard: async (url) => {
				reads.push(url);
				run.invariant.items = [remote];
			},
			changeWorkflowPlacement: async (_url, _project, change) => {
				changes.push(change);
				remote = working;
			},
		});
		const task = run.service.tasks.newTask({ title: "A", issue: ISSUE_URL });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		remote = {
			...working,
			boards: [{ ref: "acme/7", lane: "Other" }],
		};
		// The member moved it in its turn; a poll read it.
		run.invariant.items = [remote];
		run.service.githubPolled();
		run.status(WORKER, "idle");
		await new Promise<void>((done) => setImmediate(done));
		// Its turn's end reads the Issue, once, as any bound member's does.
		expect(reads).toEqual([ISSUE_URL]);
		for (let round = 0; round < 3; round += 1) {
			run.later(61_000);
			await new Promise<void>((done) => setImmediate(done));
			run.routerDone();
		}
		expect(changes).toEqual([]);
		expect(
			run.to.filter(
				(one) =>
					one.agent === WORKER && /工程|workflow_unmatched/u.test(one.text),
			),
		).toEqual([]);
		expect(
			run.sent.filter((one) => one.includes("workflow_unmatched")),
		).toHaveLength(1);
		expect(run.store.rows()).toContainEqual(
			expect.objectContaining({
				kind: "workflow_unmatched",
				rungs: [expect.objectContaining({ to: "leader" })],
			}),
		);
		expect(run.to.map((one) => one.text).join("\n")).not.toMatch(/戻しました/u);
	});

	it("uses the lightweight model only to break a tie between matching states", async () => {
		const prompts: string[] = [];
		const open = { fact: "issue.state", equals: "open" } as const;
		const run = world({
			items: [working],
			workflows: {
				"acme/7": [
					{ name: "first", work: "active", when: [open] },
					{ name: "second", work: "active", when: [open] },
				],
			},
			purposes: { quick_text: ["quick"] },
			summarize: async (prompt) => {
				prompts.push(prompt);
				return "2";
			},
		});
		const task = run.service.tasks.newTask({ title: "A", issue: ISSUE_URL });
		run.service.observe();
		await new Promise<void>((done) => setImmediate(done));
		expect(run.service.board.taskWire(task).workflow).toMatchObject({
			reading: {
				kind: "matched",
				state: {
					name: "second",
				},
			},
		});
		expect(prompts).toHaveLength(1);
	});

	it("asks once per reading, answered or not; a restart, which loses the answer, asks once again", async () => {
		const prompts: string[] = [];
		const open = { fact: "issue.state", equals: "open" } as const;
		const options = {
			items: [working],
			workflows: {
				"acme/7": [
					{ name: "first", work: "active" as const, when: [open] },
					{ name: "second", work: "active" as const, when: [open] },
				],
			},
			purposes: { quick_text: ["quick"] },
			summarize: async (prompt: string) => {
				prompts.push(prompt);
				return "NONE";
			},
		};
		const settle = () => new Promise<void>((done) => setImmediate(done));
		const first = world(options);
		first.service.tasks.newTask({ title: "A", issue: ISSUE_URL });
		for (let pass = 0; pass < 3; pass += 1) {
			first.service.observe();
			await settle();
		}
		expect(prompts).toHaveLength(1);
		const run = world({
			...options,
			store: readBack(first),
			start: first.clock.now,
		});
		for (let pass = 0; pass < 3; pass += 1) {
			run.service.observe();
			await settle();
		}
		expect(prompts).toHaveLength(2);
	});
});

describe("a task's pull requests", () => {
	const PR = "https://github.com/acme/app/pull/42";

	const prItem = (url: string, related: readonly string[] = []): KnownItem =>
		knownItem(url, {
			assignedToMe: true,
			...(related.length === 0 ? {} : { related }),
		});

	it("are the ones on its record: what GitHub relates to its Issue is attached by DevHub, never an agent's branch's, and nothing is taken off for GitHub lacking the relation", () => {
		const run = world();
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: ISSUE_URL,
		});
		run.service.tasks.bindTask(task.id, WORKER);
		const rev = run.store.task(task.id)!.premiseRev;
		// An agent's branch has a pull request: not the Issue's, never attached.
		run.invariant.items = [issue(), prItem(PR)];
		run.invariant.pulls.set(
			"w",
			knownItem(PR, { pull: pullState({ awaiting: 0, checks: "pending" }) }),
		);
		run.service.githubPolled();
		expect(run.store.task(task.id)?.pulls).toEqual([]);
		expect(run.store.task(task.id)?.premiseRev).toBe(rev);
		expect(
			run.service.board.taskWire(run.store.task(task.id)!).pulls,
		).toBeUndefined();
		// The Issue names it (a closing reference): attached, its substance moved.
		run.invariant.items = [issue({ related: [PR] }), prItem(PR)];
		run.service.githubPolled();
		expect(run.store.task(task.id)?.pulls).toEqual([PR]);
		expect(run.store.task(task.id)?.premiseRev).toBe(rev + 1);
		expect(run.service.board.taskWire(run.store.task(task.id)!).pulls).toEqual(
			run.invariant.items?.filter((one) => one.kind === "pull"),
		);
	});
});

describe("a task's Issues, on rows of their own", () => {
	it("carries each linked Issue with what was read: title, state and why it closed, assignees, its lane", () => {
		const run = world({
			items: [
				issue({
					state: "closed",
					stateReason: "not_planned",
					assignees: ["me", "bob"],
					boards: [{ ref: "acme/7", lane: "ほぼ完了" }],
				}),
			],
		});
		const task = run.service.tasks.newTask({ title: "x", issue: ISSUE_URL });
		const other = run.service.tasks.newTask({
			title: "y",
			issue: "https://github.com/acme/app/issues/77",
		});
		expect(run.service.board.taskWire(run.store.task(other.id)!).issue).toEqual(
			// Not read yet: what its URL says.
			parseGitHubItemUrl("https://github.com/acme/app/issues/77"),
		);
		expect(run.service.board.taskWire(run.store.task(task.id)!).issue).toEqual(
			run.invariant.items?.[0],
		);
	});

	it("gives a gate's conditions in full beside the cut words", () => {
		const run = world();
		const task = run.service.tasks.newTask({ title: "x" });
		const what = "Bob が ".concat("ステージングで確認して ".repeat(6));
		const gate = run.service.gates.newGate({
			conditions: [{ kind: "external", what }],
			by: { kind: "party", name: "human: Bob" },
			before: [taskRef(task.id)],
		});
		const wire = run.service.board.gateWire(
			run.service.gates.all().find((one) => one.id === gate.id)!,
		);
		expect(wire.conditions[0]!.full).toBe(`「${what}」`);
		expect(wire.conditions[0]!.short.length).toBeLessThan(what.length);
	});
});

describe("the task's cards: one lane set for state, gates, nudges and the start", () => {
	const PR5 = "https://github.com/acme/app/pull/5";
	const FOREIGN = "https://github.com/other/lib/issues/3";
	const ISSUE_OTHER = "https://github.com/acme/app/issues/7";
	const card = (
		url: string,
		over: Partial<KnownItem> & { lane?: string } = {},
	): KnownItem => {
		const number = Number(/(\d+)$/u.exec(url)![1]);
		const { lane, ...rest } = over;
		return knownItem(url, {
			title: `#${String(number)}`,
			assignedToMe: true,
			boards: [{ ref: "acme/7", lane: lane ?? "Todo" }],
			...rest,
		});
	};
	const cards = (
		items: KnownItem[],
		extra: Parameters<typeof world>[0] = {},
	) => {
		const run = world({
			items,
			blockingLanes: ["Blocked"],
			quietLanes: ["ほぼ完了"],
			...extra,
		});
		return { run };
	};
	const external = (task: TaskId, expectMs?: number) => ({
		conditions: [{ kind: "external" as const, what: "Bob の返事" }],
		by: { kind: "party" as const, name: "upstream maintainer" },
		before: [taskRef(task)],
		...(expectMs === undefined ? {} : { expectMs }),
	});
	// What the task needs the leader for: its rule kinds, raised to it.
	/** Task `id`'s notices to the leader, as lines. */
	const lines = (run: ReturnType<typeof world>, id: TaskId) =>
		noticesOf(run, id)
			.map((one) => `${one.kind}: ${one.text}`)
			.join("\n");

	it("allows a gate on a blocked task and on one with no card, and refuses it on a workable one", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const blocked = run.service.tasks.newTask({ title: "B", issue: ISSUE_URL });
		run.service.observe();
		expect(run.service.gates.newGate(external(blocked.id)).id).toBe(1);
		const plain = run.service.tasks.newTask({ title: "plain" });
		expect(run.service.gates.newGate(external(plain.id)).id).toBe(2);
		run.invariant.items = [card(ISSUE_URL), card(ISSUE_OTHER)];
		const workable = run.service.tasks.newTask({
			title: "W",
			issue: ISSUE_OTHER,
		});
		run.service.observe();
		expect(() => run.service.gates.newGate(external(workable.id))).toThrow(
			/には進められるカード/u,
		);
	});

	it("takes changed: on any item: the task's own card (a wait for someone else's review of its pull request) as a foreign one", () => {
		const { run } = cards([
			card(ISSUE_URL, { lane: "Blocked", related: [PR5] }),
			card(PR5, { lane: "Blocked" }),
			card(FOREIGN, { assignedToMe: false, boards: [] }),
		]);
		const task = run.service.tasks.newTask({ title: "B", issue: ISSUE_URL });
		withPulls(run, run.store.task(task.id)!, [PR5]);
		run.service.observe();
		const changed = (item: string) => ({
			...external(task.id),
			conditions: [{ kind: "changed" as const, item }],
		});
		expect(run.service.gates.newGate(changed(PR5)).id).toBe(1);
		expect(run.service.gates.newGate(changed(FOREIGN)).id).toBe(2);
		// And both stand through the passes that keep gates consistent.
		run.later(1_000);
		expect(run.service.gates.all().map((one) => one.id)).toEqual([1, 2]);
	});

	it("refuses a satisfier whose own waits lead back to the task it holds, and keeps task edges free", () => {
		const run = world();
		const held = run.service.tasks.newTask({ title: "held" });
		const other = run.service.tasks.newTask({ title: "other" });
		// other waits on a gate only held can satisfy.
		run.service.gates.newGate({
			...external(other.id),
			by: { kind: "task", task: held.id },
		});
		expect(() =>
			run.service.gates.newGate({
				...external(held.id),
				by: { kind: "task", task: other.id },
			}),
		).toThrow(/自身が、ゲートが止める %1 を待っています/u);
		// An edge is free whatever the lanes.
		const third = run.service.tasks.newTask({ title: "third" });
		run.store.addEdges(
			[{ from: taskRef(third.id), to: taskRef(other.id) }],
			run.clock.now,
		);
		expect(run.service.tasks.plan().preds(taskRef(other.id))).toContain(
			taskRef(third.id),
		);
	});

	it("raises wait_unrecorded on a blocked task with no gate", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.tasks.newTask({ title: "B", issue: ISSUE_URL });
		run.later(61_000);
		const line = lines(run, task.id);
		expect(line).toContain("wait_unrecorded");
		expect(line).toContain("待つものが記録されていません");
		expect(run.service.board.taskWire(run.store.task(task.id)!).cardsHold).toBe(
			"ブロック中",
		);
	});

	it("a waiting state whose gate passed is not 待機: its events (gated or not) and the leader's words reach the member, and wait_unrecorded asks the leader (F20)", async () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.tasks.newTask({ title: "B", issue: ISSUE_URL });
		run.service.tasks.bindTask(task.id, WORKER);
		const gate = run.service.gates.newGate(external(task.id));
		run.later(61_000);
		await tick();
		expect(run.service.states.all().get(task.id)?.kind).toBe("waiting");
		// A comment for the member arrives while it waits behind the gate:
		// said by where it is (event_comment).
		commentOn(run, ISSUE_URL);
		const COMMENT = `${ISSUE_URL}#issuecomment-1`;
		run.later(61_000);
		await tick();
		const told = (words: string) =>
			run.to.filter((one) => one.agent === WORKER && one.text.includes(words));
		// A gate only stops the nagging: the event goes, saying first that the
		// task waits, and that whatever can be done may still be done.
		expect(told(COMMENT)).toHaveLength(1);
		expect(told(COMMENT)[0]!.text).toContain("(待機中: ");
		// The gate passes; the card is still in the waiting state.
		run.service.gates.passGate(gate.id, "carol が OK");
		run.later(1_000);
		await tick();
		expect(run.service.states.all().get(task.id)?.kind).not.toBe("waiting");
		// Said once, not again.
		expect(told(COMMENT)).toHaveLength(1);
		// Each delivery handed over holds the task 処理中 until its member is
		// seen at it, or HANDOVER_MS passes; once nothing runs for it, the
		// leader is told.
		for (let step = 0; step < 6; step += 1) {
			if (lines(run, task.id).includes("wait_unrecorded")) break;
			run.later(HANDOVER_MS);
			await tick();
		}
		expect(lines(run, task.id)).toContain("wait_unrecorded");
		// The leader's words go too.
		run.service.memberWords.instructMember(task.id, "Issue を進行中に移して");
		await tick();
		expect(told("Issue を進行中に移して")).toHaveLength(1);
	});

	it("does not say wait_unrecorded while a task before it is not done", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const before = run.service.tasks.newTask({ title: "A" });
		const task = run.service.tasks.newTask({ title: "B", issue: ISSUE_URL });
		run.store.addEdges(
			[{ from: taskRef(before.id), to: taskRef(task.id) }],
			run.clock.now,
		);
		run.later(61_000);
		expect(lines(run, task.id)).not.toContain("wait_unrecorded");
	});

	it("takes the gates off a task no longer blocked, logged", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.tasks.newTask({ title: "B", issue: ISSUE_URL });
		run.service.observe();
		run.service.gates.newGate(external(task.id));
		run.later(1_000);
		expect(run.service.gates.all()).toHaveLength(1);
		run.invariant.items = [card(ISSUE_URL, { lane: "In Progress" })];
		run.later(1_000);
		expect(run.service.gates.all()).toEqual([]);
		expect(run.logs).toContainEqual(
			expect.stringMatching(
				/を %1 から外しました \(カードがもうブロックされていない: %1 には進められるカード .*\)$/u,
			),
		);
	});

	const removals = (run: ReturnType<typeof world>) =>
		run.service.events
			.recent(100)
			.flatMap((one) =>
				one.event.type === "devhub.gate_removed" ? [one.event.text] : [],
			);

	it("removes a stored checks- gate as the file is read, and tells the orchestrator", () => {
		// Stored before the rule: written with no rule to refuse it.
		const older = TaskStore.inMemory();
		const task = older.createTask({ title: "B" }, 1);
		older.createGate(external(task.id), 1);
		const stored = JSON.parse(JSON.stringify(tasksJson(older.file))) as {
			gates: Record<string, unknown>[];
		};
		stored.gates[0]!["conditions"] = [{ kind: "checks-passed", item: PR5 }];
		const store = TaskStore.inMemory(readTasksFile(stored, 2).file);
		const { run } = cards([], { store });
		run.service.observe();
		expect(run.service.gates.all()).toEqual([]);
		expect(removals(run)).toContainEqual(
			expect.stringMatching(/%1 から外しました \(checks-passed: は廃止/u),
		);
		// Gone from the ledger once the router's turn on it is over.
		run.routerDone();
		expect(
			store.file.rows
				.filter((one) => one.kind === "gate_removed")
				.map((one) => one.text),
		).toEqual([]);
	});

	it("keeps a changed: gate when its item becomes the task's own card", () => {
		const { run } = cards([
			card(ISSUE_URL, { lane: "Blocked" }),
			card(PR5, { lane: "Blocked" }),
		]);
		const task = run.service.tasks.newTask({ title: "B", issue: ISSUE_URL });
		run.service.observe();
		run.service.gates.newGate({
			...external(task.id),
			conditions: [{ kind: "changed", item: PR5 }],
		});
		run.later(1_000);
		expect(run.service.gates.all()).toHaveLength(1);
		withPulls(run, run.store.task(task.id)!, [PR5]);
		run.later(1_000);
		expect(run.service.gates.all()).toHaveLength(1);
		expect(removals(run)).toEqual([]);
	});

	it("keeps a removed gate's notice until an orchestrator is assigned", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.tasks.newTask({ title: "B", issue: ISSUE_URL });
		run.service.observe();
		run.service.gates.newGate(external(task.id));
		run.service.leaderTurns.release();
		run.invariant.items = [card(ISSUE_URL, { lane: "In Progress" })];
		run.later(1_000);
		expect(run.service.gates.all()).toEqual([]);
		expect(removals(run)).toEqual([]);
		expect(
			run.store.file.rows
				.filter((one) => one.kind === "gate_removed")
				.map((one) => one.text),
		).toHaveLength(1);
		run.service.leaderTurns.assign(ORCH);
		// Said by the next pass, as any row of the ledger.
		run.later(1_000);
		expect(removals(run)).toContainEqual(
			expect.stringMatching(/カードがもうブロックされていない/u),
		);
		// Said once, and gone from the ledger once the router's turn on it
		// is over.
		run.later(1_000);
		run.routerDone();
		expect(removals(run)).toHaveLength(1);
		expect(
			run.store.file.rows
				.filter((one) => one.kind === "gate_removed")
				.map((one) => one.text),
		).toEqual([]);
	});

	it("keeps a script's emit with no orchestrator running, says so, and says it once when one is assigned", () => {
		const run = world();
		run.service.leaderTurns.release();
		const kept = run.service.lines.emit("custom.deploy", "staging OK");
		expect(kept).toMatchObject({ fate: "kept", reason: "no orchestrator" });
		run.later(1_000);
		expect(run.of("custom.deploy")).toEqual([]);
		run.service.leaderTurns.assign(ORCH);
		run.later(1_000);
		run.later(1_000);
		run.routerDone();
		expect(run.of("custom.deploy")).toHaveLength(1);
		expect(run.store.file.rows.filter((one) => one.kind === "emitted")).toEqual(
			[],
		);
	});

	it("keeps what DevHub changed of the links for the main leader, said once in one line when one is assigned", () => {
		const run = world();
		run.service.leaderTurns.release();
		run.service.ledger.addOneOff("links_changed", [
			"- %1「A」: リンクのラベルを外した (1 件)",
			"- %2「B」: acme/app#2 のまま",
		]);
		run.later(1_000);
		const said = () =>
			run.service.events
				.recent(100)
				.filter((one) => one.event.type === "devhub.links_changed");
		expect(said()).toEqual([]);
		run.service.leaderTurns.assign(ORCH);
		run.later(1_000);
		run.later(1_000);
		expect(said()).toHaveLength(1);
		expect(said()[0]!.event).toMatchObject({
			text: expect.stringContaining("リンクのラベルを外した"),
		});
		expect(said()[0]!.event).toMatchObject({
			text: expect.stringContaining("acme/app#2 のまま"),
		});
		run.routerDone();
		expect(said()).toHaveLength(1);
		expect(
			run.store.file.rows.filter((one) => one.kind === "links_changed"),
		).toEqual([]);
	});

	it("raises the line when every gate is met while the card is still blocked", () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.tasks.newTask({ title: "B", issue: ISSUE_URL });
		run.service.observe();
		const gate = run.service.gates.newGate(external(task.id));
		run.later(61_000);
		expect(lines(run, task.id)).not.toContain("wait_unrecorded");
		run.service.gates.passGate(gate.id, "来た");
		// The handed delivery holds the task 処理中 until its member is seen
		// at it, or HANDOVER_MS passes; then the leader is told.
		run.later(HANDOVER_MS + 61_000);
		expect(lines(run, task.id)).toContain("wait_unrecorded");
	});

	it("observes work on a blocked task without sending reminders while it is blocked", async () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })], {
			worker: { status: "working" },
		});
		const task = run.service.tasks.newTask({ title: "B", issue: ISSUE_URL });
		run.service.tasks.bindTask(task.id, WORKER);
		run.later(61_000);
		await tick();
		expect(run.service.states.all().get(task.id)).toEqual({
			kind: "processing",
		});
		run.status(WORKER, "idle");
		await tick();
		// Suppressed by its cards: never nagged. Its wait with no gate is the
		// notice `wait_unrecorded`, a leader turn about it.
		expect(lines(run, task.id)).toContain("wait_unrecorded");
		expect(run.sent.join("\n")).toContain("wait_unrecorded");
		expect(run.service.escalations.all()).toEqual([]);
		expect(
			run.to.filter(
				(one) => one.agent === WORKER && one.text.includes("が止まっています"),
			),
		).toEqual([]);
	});

	it("judges by the roots: a pull request under my Issue changes nothing, whether unassigned, someone else's, closed, blocked or on no board", () => {
		const prUnder = (over: Parameters<typeof card>[1]) => [
			card(ISSUE_URL, { related: [PR5] }),
			card(PR5, over),
		];
		for (const items of [
			prUnder({ assignedToMe: false, assignees: [] }),
			prUnder({ assignedToMe: false, assignees: ["carol"] }),
			prUnder({ state: "closed" }),
			prUnder({ lane: "Blocked" }),
			prUnder({ lane: "ほぼ完了" }),
			[
				card(ISSUE_URL, { related: [PR5] }),
				card(PR5, { assignedToMe: false, boards: [] }),
			],
		]) {
			const { run } = cards(items);
			const task = run.service.tasks.newTask({ title: "M", issue: ISSUE_URL });
			run.service.observe();
			const wire = run.service.board.taskWire(run.store.task(task.id)!);
			expect(wire.cardsHold).toBeUndefined();
			expect(wire.issue?.state).toBe("open");
		}
	});

	it("a pull request of mine under someone else's Issue does not make the task mine: the workflow reads the Issue's assignment, never a pull request's", () => {
		const { run } = cards(
			[
				card(ISSUE_URL, {
					assignedToMe: false,
					assignees: ["carol"],
					related: [PR5],
				}),
				card(PR5),
			],
			{ workflows: assignmentWorkflows },
		);
		const task = run.service.tasks.newTask({ title: "T", issue: ISSUE_URL });
		withPulls(run, run.store.task(task.id)!, [PR5]);
		run.service.observe();
		expect(run.service.board.taskWire(run.store.task(task.id)!).cardsHold).toBe(
			"担当が他の人",
		);
	});

	it("still says ci_failing of my pull request under my Issue", () => {
		const { run } = cards([
			card(ISSUE_URL, { related: [PR5] }),
			card(PR5, {
				boards: [],
				pull: pullState({ awaiting: 0, checks: "failing", head: "abc1234" }),
			}),
		]);
		const task = run.service.tasks.newTask({ title: "M", issue: ISSUE_URL });
		withPulls(run, run.store.task(task.id)!, [PR5]);
		run.later(61_000);
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing .*@abc1234$/u),
		]);
	});

	it("records conflict, mention and pr_closed for the member: once per mark, read off REST's signals and the pull request's state", () => {
		const pull = pullState({
			awaiting: 0,
			checks: "passing",
			head: "abc1234",
		});
		const { run } = cards([
			card(ISSUE_URL, { related: [PR5] }),
			card(PR5, { boards: [], pull, conflict: true }),
		]);
		const task = run.service.tasks.newTask({ title: "M", issue: ISSUE_URL });
		withPulls(run, run.store.task(task.id)!, [PR5]);
		run.later(61_000);
		const keys = () => memberKeys(run, task.id);
		expect(keys()).toEqual([expect.stringMatching(/^conflict /u)]);
		expect(forMemberOf(run, task.id)[0]!.text).toContain(
			"ベースと衝突しています",
		);
		// Mentioned on the Issue, and the pull request closed unmerged.
		run.invariant.items = [
			card(ISSUE_URL, {
				related: [PR5],
				asked: { reason: "mention", at: "2026-12-03T10:00:00Z" },
			}),
			// REST read it again: no longer in conflict (read false, not unread).
			card(PR5, {
				boards: [],
				state: "closed",
				pull,
				conflict: false,
			}),
		];
		run.later(61_000);
		expect(keys()).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/^mention .*@2026-12-03T10:00:00Z$/u),
				expect.stringMatching(/^pr_closed .* closed$/u),
			]),
		);
		// The conflict cleared: dropped.
		expect(keys().some((key) => key.startsWith("conflict "))).toBe(false);
		const said = forMemberOf(run, task.id)
			.map((one) => one.text)
			.join("\n");
		expect(said).toContain("メンションされました");
		expect(said).toContain("マージされずに閉じられました");
	});

	it("records cards_closed for the member once every card of an open task is read closed, and leaves the task open: closing it stays the completion's", () => {
		const pull = pullState({
			awaiting: 0,
			checks: "passing",
			head: "abc1234",
		});
		const { run } = cards([
			card(ISSUE_URL, { related: [PR5] }),
			card(PR5, { boards: [], pull }),
		]);
		const task = run.service.tasks.newTask({ title: "M", issue: ISSUE_URL });
		withPulls(run, run.store.task(task.id)!, [PR5]);
		run.later(61_000);
		const closedKeys = () =>
			memberKeys(run, task.id).filter((key) => key.startsWith("cards_closed "));
		expect(closedKeys()).toEqual([]);
		// The pull request merged, and its Issue closed with it.
		run.invariant.items = [
			card(ISSUE_URL, { related: [PR5], state: "closed" }),
			card(PR5, {
				boards: [],
				state: "merged",
				pull,
			}),
		];
		run.later(61_000);
		expect(closedKeys()).toHaveLength(1);
		expect(
			forMemberOf(run, task.id).find((one) => one.kind === "cards_closed")
				?.text,
		).toBe(
			`タスクのカードがすべて閉じました (Issue ${ISSUE_URL} (クローズ済み)、PR ${PR5} (マージ済み))。残作業は自分で判断して進め、なければ task done で完了を報告してください。`,
		);
		// Read again, the same: one row, and the task is not closed by it.
		run.later(61_000);
		expect(closedKeys()).toHaveLength(1);
		expect(run.store.task(task.id)?.done).toBeUndefined();
	});

	it("keeps the member's ci_failing and review_comments rows as they stand while the pull request's details are not read: unread is not passing, nothing said again, the member's report stays", async () => {
		const read = pullState({
			review: "changes_requested",
			unresolved: 2,
			awaiting: 2,
			checks: "failing",
			head: "abc1234",
		});
		const issue = card(ISSUE_URL, { related: [PR5] });
		const withDetails = card(PR5, { boards: [], pull: read });
		// Known, its details not read yet (a restart's first complete pass).
		const notRead = card(PR5, { boards: [] });
		const { run } = cards([issue, withDetails]);
		const task = run.service.tasks.newTask({ title: "C", issue: ISSUE_URL });
		withPulls(run, run.store.task(task.id)!, [PR5]);
		run.service.tasks.bindTask(task.id, WORKER);
		run.later(61_000);
		await tick();
		const told = () => run.to.filter((one) => one.agent === WORKER);
		const rows = () =>
			forMemberOf(run, task.id).map((one) => ({
				kind: one.kind,
				marks: one.marks,
				count: one.count,
				rungs: one.rungs?.length ?? 0,
			}));
		expect(rows().map((one) => one.kind)).toEqual(
			expect.arrayContaining(["ci_failing", "review_comments"]),
		);
		expect(told()).toHaveLength(1);
		// The member at work on it reports, and its turn ends: said once.
		run.status(WORKER, "working");
		await tick();
		// Raised in the member's turn: the task's draft, shown once it stops.
		run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "CI を直してよいか",
			markdown: BODY,
		});
		run.status(WORKER, "idle");
		await tick();
		const given = rows();
		// One event at a time: the CI told, the threads wait their turn.
		expect(given.map((one) => [one.kind, one.rungs])).toEqual(
			expect.arrayContaining([
				["ci_failing", 1],
				["review_comments", 0],
			]),
		);
		const open = () =>
			run.service.escalations
				.all()
				.filter(
					(one) => one.taskId === task.id && escalationState(one) === "open",
				);
		expect(open()).toHaveLength(1);
		// The details not read: the rows stand as they were, rungs and all; nothing goes to the member, the report is not withdrawn.
		run.invariant.items = [issue, notRead];
		run.later(61_000);
		await tick();
		run.later(61_000);
		await tick();
		expect(rows()).toEqual(given);
		expect(told()).toHaveLength(1);
		expect(open()).toHaveLength(1);
		// Read again, the same: still said once.
		run.invariant.items = [issue, withDetails];
		run.later(61_000);
		await tick();
		expect(rows()).toEqual(given);
		expect(told()).toHaveLength(1);
		expect(open()).toHaveLength(1);
		// Read and passing: the condition gone, the row with it.
		run.invariant.items = [
			issue,
			card(PR5, {
				boards: [],
				pull: { ...read, checks: checksOf("passing") },
			}),
		];
		run.later(61_000);
		await tick();
		// The checks moved: the task moved, its no_progress read afresh.
		// The review still asks for changes: that row stands too.
		expect(rows().map((one) => one.kind)).toEqual([
			"review_comments",
			"changes_requested",
			"no_progress",
		]);
		const progress = (list: readonly { kind: string; marks: string }[]) =>
			list.find((one) => one.kind === "no_progress")?.marks;
		expect(progress(given)).toBeDefined();
		expect(progress(rows())).not.toBe(progress(given));
	});

	it("with its cards not read yet, says nothing of its own to the member: news waits, the member's report stays; read, the news still waits for the report, and goes once it is answered", async () => {
		const issue = card(ISSUE_URL);
		const { run } = cards([issue]);
		// A restart: GitHub's first pass not in yet.
		run.invariant.items = undefined;
		const task = run.service.tasks.newTask({ title: "N", issue: ISSUE_URL });
		run.service.tasks.bindTask(task.id, WORKER);
		run.status(WORKER, "working");
		// Raised in the member's turn: the task's draft, shown once it stops.
		const report = run.raiseDraft({
			origin: "leader",
			kind: "question",
			recommendation: REC,
			taskId: task.id,
			title: "進めてよいか",
			markdown: BODY,
		});
		run.status(WORKER, "idle");
		run.later(61_000);
		run.later(61_000);
		await tick();
		const told = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("のコメントがあります"),
			);
		const open = () =>
			run.service.escalations
				.all()
				.filter(
					(one) => one.taskId === task.id && escalationState(one) === "open",
				);
		// The report on the board (回答待ち, ahead of 未読): not withdrawn.
		expect(told()).toEqual([]);
		expect(open()).toHaveLength(1);
		// Read, and a comment for the member: the report still open holds it
		// (the task waits for the person).
		run.invariant.items = [issue];
		run.later(61_000);
		commentOn(run, ISSUE_URL);
		run.later(61_000);
		await tick();
		expect(told()).toEqual([]);
		expect(open()).toHaveLength(1);
		// Answered, and the leader's turn on the answer over: it goes, once.
		await run.service.answers.give(report.id, "はい");
		run.routerDone();
		await tick();
		expect(told()).toHaveLength(1);
	});

	it("does not ask about a task its workflow holds in a paused state — a parked lane, someone else's Issue — (waiting, under the state's name), and does once it is in an active one", async () => {
		const { run } = cards(
			[
				card(ISSUE_URL, { lane: "ほぼ完了" }),
				card(ISSUE_OTHER, { assignedToMe: false, assignees: ["carol"] }),
			],
			{
				workflows: {
					"acme/7": [
						{
							name: "寝かせ中",
							work: "paused",
							when: [
								{ fact: "issue.assigned_to_me", equals: true },
								{ fact: "issue.lane", equals: "ほぼ完了" },
							],
						},
						THEIRS,
						{ name: "work", work: "active", when: [] },
					],
				},
			},
		);
		const parked = run.service.tasks.newTask({ title: "P", issue: ISSUE_URL });
		const theirs = run.service.tasks.newTask({
			title: "T",
			issue: ISSUE_OTHER,
		});
		const asked = (id: number) =>
			run.sent.some((one) => one.startsWith(`[task.notice] %${String(id)}`));
		run.later(61_000);
		await tick();
		expect(asked(parked.id)).toBe(false);
		expect(asked(theirs.id)).toBe(false);
		expect(
			run.service.board.taskWire(run.store.task(parked.id)!).cardsHold,
		).toBe("寝かせ中");
		expect(
			run.service.board.taskWire(run.store.task(theirs.id)!).cardsHold,
		).toBe("担当が他の人");
		run.invariant.items = [
			card(ISSUE_URL),
			card(ISSUE_OTHER, { assignedToMe: false }),
		];
		run.later(61_000);
		await tick();
		expect(asked(parked.id)).toBe(true);
	});

	it("still records ci_failing of a task its workflow holds as someone else's, and every card closed raises no rule kind: only the loop's asks are suppressed", () => {
		const failing = card(PR5, {
			boards: [],
			assignedToMe: false,
			assignees: ["carol"],
			pull: pullState({ awaiting: 0, checks: "failing", head: "abc1234" }),
		});
		const { run } = cards(
			[card(ISSUE_URL, { assignedToMe: false, related: [PR5] }), failing],
			{ workflows: assignmentWorkflows },
		);
		const task = withPulls(
			run,
			run.service.tasks.newTask({ title: "T", issue: ISSUE_URL }),
			[PR5],
		);
		run.later(61_000);
		// Recorded, and kept until the task is released.
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		expect(run.sent.some((one) => one.startsWith("[task.notice]"))).toBe(false);
		run.invariant.items = [
			card(ISSUE_URL, { assignedToMe: false, state: "closed" }),
			{
				...failing,
				state: "merged",
			},
		];
		run.later(61_000);
		run.later(61_000);
		// Every card closed is the completion evaluator's: not a leader line.
		expect(lines(run, task.id)).not.toContain("links_closed");
		expect(run.store.task(task.id)).toBeDefined();
	});

	it("says no ci_failing and no review_comments of a task while its workflow state mutes them (someone else's Issue), and says them once it is in a state that does not", () => {
		const failing = (mine: boolean) =>
			card(PR5, {
				boards: [],
				assignedToMe: mine,
				pull: pullState({
					unresolved: 2,
					awaiting: 2,
					checks: "failing",
					head: "abc1234",
				}),
			});
		const theirs = [
			card(ISSUE_URL, {
				assignedToMe: false,
				assignees: ["carol"],
				related: [PR5],
			}),
			failing(false),
		];
		const { run } = cards(theirs, {
			workflows: {
				"acme/7": [
					{ ...THEIRS, mute: ["ci_failing", "review_comments"] },
					{ name: "work", work: "active", when: [] },
				],
			},
		});
		const task = withPulls(
			run,
			run.service.tasks.newTask({ title: "T", issue: ISSUE_URL }),
			[PR5],
		);
		run.later(61_000);
		run.later(61_000);
		expect(memberKeys(run, task.id)).toEqual([]);
		expect(run.sent.join("\n")).not.toMatch(/CI が落ちて|未解決のレビュー/u);
		// Assigned to the person: the same facts, in a state that mutes
		// nothing, are its member's to hear.
		run.invariant.items = [card(ISSUE_URL, { related: [PR5] }), failing(true)];
		run.later(61_000);
		expect(memberKeys(run, task.id).map((one) => one.split(" ")[0])).toEqual(
			expect.arrayContaining(["ci_failing", "review_comments"]),
		);
		// And back: the rows go with the state that mutes them.
		run.invariant.items = theirs;
		run.later(61_000);
		expect(memberKeys(run, task.id)).toEqual([]);
	});

	it("still says gate_overdue of a task behind a gate", async () => {
		const { run } = cards([card(ISSUE_URL, { lane: "Blocked" })]);
		const task = run.service.tasks.newTask({ title: "B", issue: ISSUE_URL });
		run.service.observe();
		await tick();
		run.service.gates.newGate({
			...external(task.id, H),
			conditions: [{ kind: "time", at: run.clock.now + 30 * 24 * H }],
		});
		run.later(2 * H);
		await tick();
		run.later(61_000);
		await tick();
		expect(
			run.sent.filter(
				(one) =>
					one.includes("[devhub.gate_overdue]") &&
					one.includes(`止めているタスク: %${String(task.id)}`),
			),
		).toHaveLength(1);
	});
});

describe("before GitHub's first complete pass", () => {
	const blockedIssue = (overrides: Partial<KnownItem> = {}) =>
		issue({ boards: [{ ref: "acme/7", lane: "Blocked" }], ...overrides });

	it("reads a card on demand and makes the gate on it; makes nothing from cards until the pass lands", async () => {
		const reads: string[] = [];
		const run = world({
			blockingLanes: ["Blocked"],
			readCard: (url) => {
				reads.push(url);
				run.invariant.cards = [blockedIssue()];
				return Promise.resolve();
			},
		});
		expect(run.invariant.items).toBeUndefined();
		const task = run.service.tasks.newTask({
			title: "API整理",
			issue: ISSUE_URL,
		});
		await run.service.cardReads.readCards({
			operation: "task gate new",
			tasks: [task.id],
		});
		expect(reads).toEqual([ISSUE_URL]);
		const gate = run.service.gates.newGate({
			conditions: [{ kind: "external", what: "Bob" }],
			by: { kind: "party", name: "Bob" },
			before: [taskRef(task.id)],
		});
		expect(gate.id).toBe(1);
		// A workable card read on demand, an Issue nobody covers: nothing yet.
		const workable = run.service.tasks.newTask({
			title: "W",
			issue: "https://github.com/acme/app/issues/5",
		});
		run.invariant.cards = [
			blockedIssue(),
			issueAt("https://github.com/acme/app/issues/5"),
		];
		for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
		const wire = run.service.board.taskWire(run.store.task(workable.id)!);
		// Not read is its own state, never 待機: nothing known holds it.
		expect(wire.state.kind).toBe("unread");
		expect(wire.cardsHold).toBe("カード未読");
		expect(run.sent.join("\n")).not.toMatch(/start_member|wait_unrecorded/u);
		expect(run.service.gates.all().map((one) => one.id)).toEqual([1]);
		const before = run.store.tasks().length;
		// The pass lands, with an Issue of the person's no task covers.
		run.invariant.items = [
			blockedIssue(),
			issueAt("https://github.com/acme/app/issues/5"),
			issueAt("https://github.com/acme/app/issues/77", {
				title: "新しい",
			}),
		];
		run.later(61_000);
		expect(run.store.tasks().length).toBe(before);
		// The workflow is read from the pass that landed: one reading later,
		// it is the loop's like any task: the leader asked for its member,
		// its cards read again first.
		run.service.observe();
		await tick();
		run.service.observe();
		expect(run.sent.join("\n")).toContain(
			`[task.notice] %${String(workable.id)}`,
		);
	});

	it("makes no task for an Issue before the pass", () => {
		const run = world();
		run.invariant.cards = [issue()];
		for (let pass = 0; pass < 3; pass += 1) run.later(61_000);
		expect(run.store.tasks()).toEqual([]);
	});
});

describe("explicit Issue links", () => {
	it("refuses task new for an item an open task has, naming it", () => {
		const run = world({ items: [] });
		run.service.tasks.newTask({ title: "A", issue: ISSUE_URL });
		expect(() =>
			run.service.tasks.newTask({ title: "B", issue: ISSUE_URL }),
		).toThrow(/はもう %1 「A」 のものです。開いたタスクは Issue に 1 つです/u);
	});
});

describe("with no GitHub Project registered", () => {
	it("reads the cards the tasks link all the same: a pull request's failing checks reach its member, and its task's cards are not unknown; a Project registered later and taken off again says nothing twice", async () => {
		const issueUrl = githubUrl(123, "issues");
		const pr = githubUrl(9, "pull");
		const run = world({ managed: true });
		// GitHub's own source as the app wires it, with no Project: it reads
		// the open tasks' links, and what it reads is what the invariant is given.
		let pending: (() => void) | undefined;
		const settings = { projects: [] as string[], interval: "90s" };
		const source = sourceWith({
			settings: () => settings,
			linked: () => run.service.cardReads.taskItemLinks(),
			token: () => Promise.resolve({ token: "t" }),
			post: (body) =>
				Promise.resolve(
					answerFrom(
						{
							// The search (once a Project is registered) gives the Issue.
							assigned: [
								{
									kind: "Issue",
									id: "I123",
									number: 123,
									boards: [{ ref: "acme/7" }],
								},
							],
							byUrl: {
								[issueUrl]: {
									kind: "Issue",
									id: "I123",
									number: 123,
									boards: [{ ref: "acme/7" }],
								},
								[pr]: {
									kind: "PullRequest",
									id: "P9",
									number: 9,
									boards: [],
									closes: [123],
								},
							},
							details: { P9: { checks: "FAILURE" } },
						},
						body as { query: string; variables: Record<string, unknown> },
					),
				),
			setTimer: (_ms, next) => {
				pending = next;
				return { cancel: () => undefined };
			},
		});
		const read = () => {
			run.invariant.items = source.items() as KnownItem[] | undefined;
			run.invariant.due = source.due();
		};
		const task = run.service.tasks.newTask({ title: "M", issue: issueUrl });
		withPulls(run, run.store.task(task.id)!, [pr]);
		run.service.tasks.bindTask(task.id, WORKER);
		source.follow(true);
		expect(pending).toBeDefined();
		// Not read yet: its cards unknown.
		read();
		run.later(61_000);
		await tick();
		expect(run.service.board.taskWire(run.store.task(task.id)!).cardsHold).toBe(
			UNREAD_CARDS,
		);
		// Its pass (the linked cards by URL), then the pull request's details.
		await source.tick();
		await source.tick();
		read();
		expect(source.items()).toBeDefined();
		run.later(61_000);
		await tick();
		expect(
			run.service.board.taskWire(run.store.task(task.id)!).cardsHold,
		).not.toBe(UNREAD_CARDS);
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		const failing = () =>
			run.to.filter(
				(one) =>
					one.agent === WORKER && one.text.includes("CI が失敗しています"),
			);
		expect(failing()).toHaveLength(1);
		// Nothing raised for there being no Project.
		expect(
			escalationsShown(run.service).filter(
				(one) => one.subject?.startsWith("github_unread") === true,
			),
		).toEqual([]);
		// A first Project registered while running: the population unknown
		// (its cards 未読) until its search is in, then read again; the
		// member is not told again of what it already heard.
		settings.projects = ["acme/7"];
		read();
		run.later(61_000);
		await tick();
		expect(run.service.board.taskWire(run.store.task(task.id)!).cardsHold).toBe(
			UNREAD_CARDS,
		);
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		for (let tick = 0; tick < 3 && source.items() === undefined; tick += 1)
			await source.tick();
		read();
		expect(source.items()?.map((one) => one.number)).toEqual(
			expect.arrayContaining([123, 9]),
		);
		run.later(61_000);
		await tick();
		expect(
			run.service.board.taskWire(run.store.task(task.id)!).cardsHold,
		).not.toBe(UNREAD_CARDS);
		expect(memberKeys(run, task.id)).toEqual([
			expect.stringMatching(/^ci_failing /u),
		]);
		expect(failing()).toHaveLength(1);
		// And taken off again: the Issue the search gave is read by URL at
		// the next pass; nothing is said again.
		settings.projects = [];
		await source.tick();
		await source.tick();
		read();
		run.later(61_000);
		await tick();
		expect(
			run.service.board.taskWire(run.store.task(task.id)!).cardsHold,
		).not.toBe(UNREAD_CARDS);
		expect(failing()).toHaveLength(1);
	});
});
