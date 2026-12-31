import { describe, expect, it } from "vitest";
import { nextMoment } from "../../model/waiting.testKit.js";
import { entryId } from "../../model/conversation.js";
import { limitOver } from "../../model/conversationReadings.js";
import { LIMIT_WAIT } from "../../model/escalationKinds.js";
import { type AgentId, sessionId } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { TaskStore } from "./taskStore.js";
import {
	agentIn,
	aMemberRaise,
	aWorldAgent,
	closeIn,
	followed,
	H,
	MIN,
	observeAll,
	taskWithMember,
	toldTo,
	WORKER,
	world,
} from "./orchestratorWorld.testKit.js";

const SESSION = sessionId("s1");
/**
 * What the member goes by after each resume, and after it was closed and opened
 * again.
 */
const RESUMED = anAgentId("c0ffee01-0000-4000-8000-000000000000");
const AGAIN = anAgentId("c0ffee02-0000-4000-8000-000000000000");
const REOPENED = anAgentId("c0ffee03-0000-4000-8000-000000000000");
const GOING_ON = "上限のあとは続けて";
const RESET_IN = 3 * H;

describe("a member resumed twice, closed and opened again, with a gate, a question, a usage limit and the person's words standing", () => {
	const start = (store: TaskStore, at?: number) =>
		world({
			store,
			...(at === undefined ? {} : { start: at }),
			ports: { limitResumeWords: () => GOING_ON },
		});
	type Run = ReturnType<typeof start>;

	/** Its CLI's usage limit, which resets at `resetsAt`. */
	const atLimit = (run: Run, id: AgentId, resetsAt: number) => {
		const agent = agentIn(run, id);
		agent.kind = "codex";
		run.status(id, "error");
		agent.lastTurn = {
			outcome: "failed",
			stopped: {
				kind: "limit",
				entry: entryId("t1"),
				resetsAt,
				over: limitOver(resetsAt, run.clock.now()),
				detail: "You've hit your usage limit.",
			},
		};
		run.service.observe();
	};

	const stand = async (store: TaskStore) => {
		const run = start(store);
		agentIn(run, WORKER).sessionId = SESSION;
		const task = taskWithMember(run, { title: "移行" });
		observeAll(run, [followed(WORKER, { name: "Sora", sessionId: SESSION })]);
		const held = run.service.tasks.newTask({ title: "移行のあと" });
		const gate = run.service.gates.newGate({
			conditions: [{ kind: "time", at: run.clock.now() + 100 * H }],
			by: { kind: "agent", agentId: WORKER },
			before: [{ kind: "task", id: held.id }],
		});
		const question = await run.raiseShown(
			aMemberRaise(task.id, { options: ["起票する", "しない"] }),
		);
		const resetsAt = run.clock.now() + RESET_IN;
		atLimit(run, WORKER, resetsAt);
		return { run, task, gate, question, resetsAt };
	};

	/** A resume ends the one before it, a closed one is gone already. */
	const goesOnAs = (
		run: Run,
		taskId: Parameters<Run["service"]["tasks"]["succeedTaskAgent"]>[0],
		was: AgentId,
		now: AgentId,
	) => {
		run.agents.push(aWorldAgent(now, { name: "Sora", sessionId: SESSION }));
		run.service.tasks.succeedTaskAgent(taskId, was, now);
		if (run.agents.some((one) => one.id === was)) closeIn(run, was);
	};

	it("everything that stood on it is the Agent's it is now, over a restart of DevHub too, and reaches that one alone", async () => {
		const dir = makeTempDir("resumed-member-");
		const first = await stand(TaskStore.load(dir).store);
		const { task, gate, question, resetsAt } = first;
		goesOnAs(first.run, task.id, WORKER, RESUMED);
		atLimit(first.run, RESUMED, resetsAt);
		goesOnAs(first.run, task.id, RESUMED, AGAIN);
		atLimit(first.run, AGAIN, resetsAt);
		closeIn(first.run, AGAIN);
		first.run.service.memberWords.instruct(task.id, "先に README を直して");
		goesOnAs(first.run, task.id, AGAIN, REOPENED);
		atLimit(first.run, REOPENED, resetsAt);
		first.run.store.flush();

		const run = start(TaskStore.load(dir).store, first.run.clock.now());
		closeIn(run, WORKER);
		run.agents.push(
			aWorldAgent(REOPENED, { name: "Sora", sessionId: SESSION }),
		);
		atLimit(run, REOPENED, resetsAt);

		for (const { service, store } of [first.run, run]) {
			expect(store.task(task.id)?.agents).toMatchObject([
				{ agentId: REOPENED, ranAs: [WORKER, RESUMED, AGAIN] },
			]);
			for (const was of [WORKER, RESUMED, AGAIN])
				expect(service.tasks.agentNow(was)).toBe(REOPENED);
			expect(service.gates.all().find(({ id }) => id === gate.id)?.by).toEqual({
				kind: "agent",
				agentId: REOPENED,
			});
			expect(service.escalations.byId(question.id)).toMatchObject({
				agentId: REOPENED,
			});
			// One stop, one question and one wait for it, however often it was resumed.
			expect(
				service.escalations.all().filter(({ kind }) => kind === "usage_limit"),
			).toHaveLength(1);
			expect(service.ledger.limits(task.id)).toMatchObject([
				{ marks: { agentId: REOPENED }, until: resetsAt },
			]);
			expect(store.task(task.id)?.instruction).toMatchObject([
				{ text: "先に README を直して" },
			]);
		}

		const [limit] = run.service.escalations
			.all()
			.filter(({ kind }) => kind === "usage_limit");
		await run.service.answers.give(limit!.id, LIMIT_WAIT, LIMIT_WAIT);
		run.pass(RESET_IN + MIN);
		await nextMoment();
		// The stop is over and the member is not at work: its question stands again, and the answer goes to it.
		delete agentIn(run, REOPENED).lastTurn;
		run.status(REOPENED, "idle");
		run.later(1_000);
		run.store.release(
			question.id,
			{ kind: "devhub" },
			"マスターのもの",
			run.clock.now(),
		);
		await run.service.answers.give(question.id, "起票する", "起票する");
		await nextMoment();
		for (const words of [
			"先に README を直して",
			GOING_ON,
			"選択肢「起票する」",
		])
			expect(toldTo(run, REOPENED, words), words).toHaveLength(1);
		for (const was of [WORKER, RESUMED, AGAIN])
			expect(toldTo(run, was)).toEqual([]);
	});
});
